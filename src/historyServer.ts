// XuShuxi — one-time atomic JSON import; per-solve playback and summaries are separate SQLite columns.
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { mkdir, open as openFile, readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { historyBaseline, historyCoach, withoutReplay } from './historyCoach.ts';
import { rememberHistoryMetrics, summarizeHistoryEntry, type HistorySummary } from './historySummary.ts';
import type { Result } from './training.ts';

const decodeGzip = promisify(gunzip);
const encodeGzip = promisify(gzip);
const limit = 64 * 1024 * 1024;
type Patch = { upsert: Result[]; deleteIds: string[] };
type Column = { value: string };
const dateOf = (row: Result) => Number.isFinite(row.date) ? row.date : 0;
const poses = (row: Result | undefined) => Array.isArray(row?.poseSamples) ? row.poseSamples.length : 0;
const json = (value: unknown) => JSON.stringify(value);
const parse = (row: Column): Result => JSON.parse(row.value);

function isRecord(value: unknown): value is Result {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<Result>;
  return typeof row.id === 'string' && !!row.id.trim() && !!row.question && Array.isArray(row.moves);
}

function changeOf(value: unknown, method: string): Patch | null {
  if (method !== 'PATCH')
    return Array.isArray(value) && value.every(isRecord) ? { upsert: value, deleteIds: [] } : null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { upsert = [], deleteIds = [] } = value as Partial<Patch>;
  return Array.isArray(upsert) && upsert.every(isRecord) && Array.isArray(deleteIds) &&
    deleteIds.every(id => typeof id === 'string') ? { upsert, deleteIds } : null;
}

export function createHistoryApi(legacyFile: string, databasePath = legacyFile + '.sqlite') {
  let opening: ReturnType<typeof open> | undefined;

  async function open() {
    await mkdir(path.dirname(databasePath), { recursive: true, mode: 0o700 });
    await (await openFile(databasePath, 'a', 0o600)).close();
    const db = new DatabaseSync(databasePath);
    try {
      db.exec(`
        PRAGMA busy_timeout = 5000;
        CREATE TABLE IF NOT EXISTS history_state (id INTEGER PRIMARY KEY CHECK (id = 1), updated INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS solves (
          id TEXT PRIMARY KEY, date INTEGER NOT NULL, source TEXT NOT NULL, full INTEGER NOT NULL,
          summary TEXT NOT NULL, detail TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS replay_shares (
          token TEXT PRIMARY KEY,
          record_id TEXT NOT NULL UNIQUE REFERENCES solves(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS solves_date ON solves(date DESC);
        CREATE INDEX IF NOT EXISTS solves_baseline ON solves(source, full, date DESC);
      `);
      const updated = db.prepare('SELECT updated FROM history_state WHERE id = 1');
      const touch = db.prepare('INSERT INTO history_state VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET updated = excluded.updated');
      const detail = db.prepare('SELECT detail AS value FROM solves WHERE id = ?');
      const addShare = db.prepare(
        'INSERT INTO replay_shares (token, record_id) SELECT ?, id FROM solves WHERE id = ? ON CONFLICT(record_id) DO NOTHING');
      const shareToken = db.prepare('SELECT token FROM replay_shares WHERE record_id = ?');
      const shareDetail = db.prepare('SELECT detail AS value FROM replay_shares JOIN solves ON id = record_id WHERE token = ?');
      const remove = db.prepare('DELETE FROM solves WHERE id = ?');
      const upsert = db.prepare(`
        INSERT INTO solves VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET date=excluded.date, source=excluded.source, full=excluded.full,
        summary=excluded.summary, detail=excluded.detail
      `);
      const store = (row: Result) => upsert.run(row.id, dateOf(row), row.source,
        Number(row.achieved === 'Full' && row.question.mode === 'Full'), json(summarizeHistoryEntry(row)), json(row));
      const transaction = (write: () => void) => {
        db.exec('BEGIN IMMEDIATE');
        try { write(); db.exec('COMMIT'); }
        catch (error) { db.exec('ROLLBACK'); throw error; }
      };
      if (!updated.get()) {
        const legacy = await readFile(legacyFile, 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        if (legacy !== null) {
          const records: unknown = JSON.parse(legacy);
          if (!Array.isArray(records) || !records.every(isRecord) || new Set(records.map(row => row.id)).size !== records.length)
            throw new Error('Invalid or duplicate legacy history rows');
          const info = await stat(legacyFile);
          transaction(() => {
            if (updated.get()) return;
            for (const row of records) store(row);
            touch.run(Math.trunc(info.mtimeMs));
          });
        }
      }

      const summaries = db.prepare('SELECT summary AS value FROM solves ORDER BY date DESC');
      const all = db.prepare('SELECT detail AS value FROM solves ORDER BY date DESC');
      const coachRows = db.prepare('SELECT detail AS value, summary FROM solves ORDER BY date DESC');
      const recent = db.prepare("SELECT detail AS value FROM solves WHERE source = 'gan' AND full = 1 AND id <> ? ORDER BY date DESC LIMIT 250");
      const count = db.prepare('SELECT count(*) AS total FROM solves');
      let coachRecords: Result[] | undefined;
      return {
        updated, detail, shareDetail,
        share(id: string) {
          // Generating the link twice for the same record keeps already-sent links valid.
          addShare.run(randomBytes(24).toString('base64url'), id);
          return shareToken.get(id)?.token as string | undefined;
        },
        close: () => db.close(),
        list(summary: boolean) {
          return { exists: !!updated.get(), records: ((summary ? summaries : all).all() as Column[]).map(row => JSON.parse(row.value)) };
        },
        coach(query: URLSearchParams) {
          return historyCoach(coachRecords ??= (coachRows.all() as (Column & { summary: string })[]).map(row => {
            const record = parse(row);
            rememberHistoryMetrics(record, (JSON.parse(row.summary) as HistorySummary).metrics);
            return record;
          }), query);
        },
        baseline(excludeId: string) { return historyBaseline((recent.all(excludeId) as Column[]).map(parse)); },
        save({ upsert: rows, deleteIds }: Patch, replace: boolean) {
          transaction(() => {
            if (replace) db.exec('DELETE FROM solves');
            for (const id of deleteIds) remove.run(id);
            for (const row of rows) {
              const previous = detail.get(row.id) as Column | undefined;
              const original = previous && parse(previous);
              store(original && poses(original) > poses(row) ? { ...row, poseSamples: original.poseSamples } : row);
            }
            touch.run(Date.now());
          });
          coachRecords = undefined;
          return count.get()?.total;
        },
      };
    } catch (error) { db.close(); throw error; }
  }

  async function respond(req: IncomingMessage, res: ServerResponse, status: number, value: unknown, report = false) {
    const body = JSON.stringify(value, report ? withoutReplay : undefined);
    const gzipAccepted = (req.headers['accept-encoding'] ?? '').split(',').some(item => {
      const [encoding, weight = 'q=1'] = item.trim().toLowerCase().split(/\s*;\s*/);
      return encoding === 'gzip' && Number(/^q\s*=\s*([01](?:\.\d{0,3})?)$/.exec(weight)?.[1]) > 0;
    });
    const compressed = body.length >= 1024 && gzipAccepted ? await encodeGzip(body) : null;
    if (compressed) res.setHeader('Content-Encoding', 'gzip');
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' });
    res.end(compressed ?? body);
  }

  async function history(req: IncomingMessage, res: ServerResponse) {
    try {
      const query = new URLSearchParams(req.url?.split('?')[1]);
      const view = query.get('view');
      const store = await (opening ??= open().catch(error => { opening = undefined; throw error; }));
      if (req.method === 'GET') {
        const updated = store.updated.get()?.updated;
        if (typeof updated === 'number') res.setHeader('X-History-Modified-Ms', String(updated));
        if (view === 'detail') {
          const row = store.detail.get(query.get('id') ?? '') as Column | undefined;
          return await respond(req, res, row ? 200 : 404, { record: row ? parse(row) : null });
        }
        if (view === 'coach') return await respond(req, res, 200, { data: store.coach(query) }, true);
        if (view === 'baseline') return await respond(req, res, 200, { data: store.baseline(query.get('exclude') ?? '') });
        if (view === null || view === 'summary') return await respond(req, res, 200, store.list(view === 'summary'));
        return await respond(req, res, 400, { ok: false, error: '不支持的历史视图。' });
      }
      if (req.method !== 'PATCH' && req.method !== 'PUT' && req.method !== 'POST') {
        res.setHeader('Allow', 'GET, PATCH, PUT, POST');
        return await respond(req, res, 405, { ok: false, error: '不支持的请求方法。' });
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > limit) {
          req.resume();
          return await respond(req, res, 413, { ok: false, error: '历史记录超过 64 MB。' });
        }
        chunks.push(chunk);
      }
      let value: unknown;
      try {
        const bytes = Buffer.concat(chunks, size);
        const decoded = req.headers['content-encoding']?.trim().toLowerCase() === 'gzip'
          ? await decodeGzip(bytes, { maxOutputLength: limit }) : bytes;
        value = JSON.parse(decoded.toString('utf8'));
      } catch (error) {
        const tooLarge = (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE';
        return await respond(req, res, tooLarge ? 413 : 400,
          { ok: false, error: tooLarge ? '历史记录超过 64 MB。' : '请求体必须是有效的 JSON。' });
      }
      const change = changeOf(value, req.method);
      if (!change) return await respond(req, res, 400, { ok: false, error: '历史记录格式不正确。' });
      const count = store.save(change, req.method !== 'PATCH');
      return await respond(req, res, 200, { ok: true, count });
    } catch (error) {
      console.error('History request failed:', error instanceof Error ? error.message : error);
      if (!res.headersSent && !res.destroyed)
        await respond(req, res, 500, { ok: false, error: '无法读取或写入历史数据库。' });
    }
  }
  return Object.assign(history, {
    async createShare(id: string) {
      const store = await (opening ??= open().catch(error => { opening = undefined; throw error; }));
      return store.share(id);
    },
    async readShare(token: string, req: IncomingMessage, res: ServerResponse) {
      const store = await (opening ??= open().catch(error => { opening = undefined; throw error; }));
      const row = store.shareDetail.get(token) as Column | undefined;
      await respond(req, res, row ? 200 : 404, { record: row ? parse(row) : null });
    },
    async close() {
      const store = await opening;
      store?.close();
      opening = undefined;
    },
  });
}
