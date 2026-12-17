// XuShuxi — local file history with independent browser caches.
import type { Result } from './training.ts';
import type { HistoryEntry, HistoryPointer, HistorySummary } from './historySummary.ts';
import type { historyBaseline } from './historyCoach.ts';
const KEY = 'cross-lab.attempts.v1';
const STORE = 'kv';
const FILE_URL = '/api/history';
const FILE_SYNC_KEY = KEY + '.file-sync';
let fileAvailable = false;
let knownFileIds = new Set<string>();
let syncedById = new Map<string, HistoryEntry>();
// Cached records we previously synced but could not confirm on disk at startup.
let unverifiedById = new Map<string, HistoryEntry>();
const compacted = new WeakMap<HistoryEntry, HistoryEntry>();

export type HistoryWriteError = 'quota' | 'permission' | 'unknown';
type HistoryWriteResult = ({ ok: true } | { ok: false; reason: HistoryWriteError }) & { fileBacked?: boolean };
type HistoryLoadResult = { records: HistoryEntry[] | null; fileBacked: boolean; shouldSeedFile: boolean };

const newestFirst = (a: HistoryEntry, b: HistoryEntry) => b.date - a.date;
const isDetail = (record: HistoryEntry): record is Result => 'moves' in record;
const poseCount = (record?: HistoryEntry) => record && isDetail(record) ? record.poseSamples?.length ?? 0 : 0;

function compactRecord(record: HistoryEntry): HistoryEntry {
  const cached = compacted.get(record);
  if (cached) return cached;
  const compact: HistoryEntry = isDetail(record) && record.poseSamples?.some(([at]) => !Number.isInteger(at)) ? {
    ...record, poseSamples: record.poseSamples.map(([at, ...sample]) => [Math.round(at), ...sample]),
  } : record;
  // Use the same comparison reference for snapshots and subsequent saves.
  compacted.set(record, compact);
  return compact;
}

export function loadHistory(): HistoryEntry[] {
  try {
    const items = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(items) ? items : [];
  } catch { return []; }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('cross-lab', 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('History database upgrade is blocked'));
    };
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

async function databaseRequest<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = run(transaction.objectStore(STORE));
      // A successful request can still roll back if the transaction fails to commit.
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? request.error);
    });
  } finally { db.close(); }
}

export function mergeHistory(preferred: HistoryEntry[], additional: HistoryEntry[]): HistoryEntry[] {
  const records = new Map(preferred.map(record => [record.id, record]));
  for (const record of additional) {
    const current = records.get(record.id);
    if (!current) records.set(record.id, record);
    else if (isDetail(current) && isDetail(record) && poseCount(record) > poseCount(current)) records.set(record.id, { ...current, poseSamples: record.poseSamples });
  }
  return [...records.values()].sort(newestFirst);
}

async function readBrowserValue(key: string): Promise<unknown> {
  try { return await databaseRequest('readonly', store => store.get(key)); }
  catch { return null; }
}

async function historyGet(query: Record<string, string>, timeout = 20000, signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(timeout);
  const response = await fetch(FILE_URL + '?' + new URLSearchParams(query), {
    cache: 'no-store', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  if (!response.ok || !response.headers.get('Content-Type')?.includes('application/json'))
    throw Object.assign(new Error('历史读取失败 (' + response.status + ')'), { status: response.status });
  return response;
}

export async function readHistoryDetail(record: Pick<HistoryPointer, 'id'>, signal?: AbortSignal): Promise<Result> {
  const response = await historyGet({ view: 'detail', id: record.id }, 20000, signal);
  const data = await response.json();
  if (data.record?.id !== record.id || !Array.isArray(data.record.moves)) throw new Error('这条记录暂无回放数据');
  return data.record;
}

export async function createReplayShare(id: string): Promise<string> {
  const response = await fetch(FILE_URL + '?' + new URLSearchParams({ view: 'share', id }), {
    method: 'POST', signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || typeof data?.url !== 'string')
    throw new Error(data?.error ?? '请在训练器内生成分享链接。');
  return data.url;
}

export async function readSharedReplay(token: string, signal: AbortSignal): Promise<Result> {
  const response = await fetch('/api/replay/' + encodeURIComponent(token), {
    cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  });
  if (!response.ok) throw Object.assign(new Error('无法读取分享回放。'), { status: response.status });
  const data = await response.json();
  if (!Array.isArray(data.record?.moves)) throw new Error('这条记录暂无回放数据。');
  return data.record;
}

export async function readHistoryCoach<T>(query: Record<string, string>, signal: AbortSignal): Promise<T> {
  const response = await historyGet({ view: 'coach', ...query }, 60000, signal);
  return (await response.json()).data;
}

export async function readHistoryBaseline(exclude: string, signal: AbortSignal): Promise<ReturnType<typeof historyBaseline>> {
  const response = await historyGet({ view: 'baseline', exclude }, 30000, signal);
  return (await response.json()).data;
}

async function readFileHistory(): Promise<{ exists: boolean; records: HistorySummary[]; modifiedAt: number } | null> {
  try {
    const response = await historyGet({ view: 'summary' });
    const data = await response.json();
    if (typeof data?.exists !== 'boolean' || !Array.isArray(data.records) ||
        !data.records.every((record: HistorySummary) => record && 'metrics' in record)) return null;
    const modified = Number(response.headers.get('X-History-Modified-Ms') ?? NaN);
    return { exists: data.exists, records: data.records, modifiedAt: Number.isFinite(modified) ? modified : Infinity };
  } catch { return null; }
}

function syncIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

export async function loadPersistedHistory(localFallback: HistoryEntry[]): Promise<HistoryLoadResult> {
  const [file, stored, storedFileIds] = await Promise.all([
    readFileHistory(), readBrowserValue(KEY), readBrowserValue(FILE_SYNC_KEY),
  ]);
  const persisted: HistoryEntry[] = Array.isArray(stored) ? stored : [];
  let localIds: unknown;
  try { localIds = JSON.parse(localStorage.getItem(FILE_SYNC_KEY) ?? 'null'); } catch {}
  knownFileIds = new Set([...syncIds(localIds), ...syncIds(storedFileIds)]);
  fileAvailable = file !== null;
  syncedById = new Map();
  unverifiedById = new Map();
  if (file) {
    const browserRecords = mergeHistory(persisted, localFallback);
    if (!file.exists) return { records: browserRecords, fileBacked: true, shouldSeedFile: true };

    for (const record of file.records) {
      knownFileIds.add(record.id);
      syncedById.set(record.id, compactRecord(record));
    }
    // Previously synced IDs missing on disk are deletions, not unsynced additions.
    const additions = browserRecords.filter(record => {
      if (!isDetail(record) || knownFileIds.has(record.id)) return false;
      // An explicitly cleared file also supersedes old caches from before this browser synced.
      if (file.records.length === 0 && record.date <= file.modifiedAt) {
        knownFileIds.add(record.id);
        return false;
      }
      return true;
    });
    return {
      records: additions.length ? mergeHistory(file.records, additions) : file.records,
      fileBacked: true,
      shouldSeedFile: additions.length > 0,
    };
  }

  const localById = new Map(localFallback.map(record => [record.id, record]));
  const richer = persisted.length > localFallback.length || persisted.some(record =>
    localById.has(record.id) && poseCount(record) > poseCount(localById.get(record.id)));
  const records = richer ? mergeHistory(persisted, localFallback) : null;
  // Leave previously synced cache rows alone until we have disk evidence.
  for (const record of records ?? localFallback) {
    if (knownFileIds.has(record.id)) unverifiedById.set(record.id, compactRecord(record));
  }
  return { records, fileBacked: false, shouldSeedFile: false };
}

function errorReason(error: unknown): HistoryWriteError {
  const name = typeof error === 'object' && error !== null && 'name' in error ? error.name : undefined;
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') return 'quota';
  if (name === 'SecurityError' || name === 'NotAllowedError' || name === 'PermissionDeniedError') return 'permission';
  return 'unknown';
}

function writeLocalMirror(results: HistoryEntry[]): HistoryWriteResult {
  try {
    localStorage.setItem(KEY, JSON.stringify(results));
    return { ok: true };
  } catch (error) {
    const reason = errorReason(error);
    if (reason !== 'quota') return { ok: false, reason };
  }

  let poses = 0;
  const rows = results.toSorted(newestFirst).map(record => {
    if (!isDetail(record)) return { full: JSON.stringify(record), rank: 0 };
    const { poseSamples, ...lean } = record;
    return { full: JSON.stringify(record), lean: poseSamples ? JSON.stringify(lean) : undefined, rank: poseSamples ? ++poses : 0 };
  });
  // Find the smallest trim that fits. Strip pose data oldest first, then drop the oldest rows.
  let low = 1;
  let high = poses + rows.length;
  while (low <= high) {
    const trim = Math.floor((low + high) / 2);
    const keptPoses = Math.max(0, poses - trim);
    const keptRows = rows.length - Math.max(0, trim - poses);
    const json = '[' + rows.slice(0, keptRows).map(({ full, lean, rank }) => rank > keptPoses ? lean ?? full : full).join(',') + ']';
    try {
      localStorage.setItem(KEY, json);
      high = trim - 1;
    } catch (error) {
      const reason = errorReason(error);
      if (reason !== 'quota') return { ok: false, reason };
      low = trim + 1;
    }
  }
  // A trimmed mirror alone did not save the whole history.
  return { ok: false, reason: 'quota' };
}

let pendingWrite: Promise<unknown> = Promise.resolve();

async function writeFileHistory(patch: { upsert: Result[]; deleteIds: string[] }): Promise<boolean> {
  let json: string;
  try { json = JSON.stringify(patch); } catch { return false; }
  const data = new Blob([json]);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  let body: BodyInit = json;
  if (data.size > 32 * 1024 && typeof CompressionStream === 'function') {
    try {
      body = await new Response(data.stream().pipeThrough(new CompressionStream('gzip'))).blob();
      headers['Content-Encoding'] = 'gzip';
    } catch { /* The original JSON remains available if compression fails. */ }
  }
  const timeout = data.size > 256 * 1024 ? 60000 : 20000;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(FILE_URL, { method: 'PATCH', headers, body, signal: AbortSignal.timeout(timeout) });
      if (response.ok) return (await response.json())?.ok === true;
      if (![408, 502, 503, 504].includes(response.status)) return false;
    } catch { /* A retry can recover a transient network failure or timeout. */ }
    if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 300));
  }
  return false;
}

export async function persistHistory(results: HistoryEntry[], seedOnly = false, writeFile = true): Promise<HistoryWriteResult> {
  const compact = results.map(compactRecord);
  const local = writeLocalMirror(compact);
  // Save snapshots in edit order across the file and IndexedDB.
  const write = pendingWrite.then(async (): Promise<HistoryWriteResult> => {
    let fileBacked: boolean | undefined;
    if (writeFile && (fileAvailable || !seedOnly)) {
      const upsert = compact.filter(isDetail).filter(record => (syncedById.get(record.id) ?? unverifiedById.get(record.id)) !== record);
      const currentIds = new Set(compact.map(record => record.id));
      const deleteIds = fileAvailable ? [...syncedById.keys()].filter(id => !currentIds.has(id)) : [];
      if (upsert.length || deleteIds.length) {
        fileBacked = await writeFileHistory({ upsert, deleteIds });
        if (fileBacked) {
          fileAvailable = true;
          for (const record of upsert) {
            syncedById.set(record.id, record);
            unverifiedById.delete(record.id);
            knownFileIds.add(record.id);
          }
          for (const id of deleteIds) syncedById.delete(id);
        }
      } else if (fileAvailable) fileBacked = true;
    }
    const fileIds = fileAvailable ? [...knownFileIds] : undefined;
    if (fileIds) {
      try { localStorage.setItem(FILE_SYNC_KEY, JSON.stringify(fileIds)); } catch {}
    }
    try {
      await databaseRequest('readwrite', store => {
        if (fileIds) store.put(fileIds, FILE_SYNC_KEY);
        return seedOnly ? store.add(compact, KEY) : store.put(compact, KEY);
      });
      return { ok: true, fileBacked };
    } catch (error) {
      if (fileBacked || local.ok) return { ok: true, fileBacked };
      const reason = errorReason(error);
      return { ok: false, reason: local.reason === 'quota' || reason === 'unknown' ? local.reason : reason, fileBacked };
    }
  });
  pendingWrite = write.catch(() => {});
  return write;
}
