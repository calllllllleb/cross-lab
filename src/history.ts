// XuShuxi — local file history with independent browser caches.
import type { Result } from './training.ts';
const KEY = 'cross-lab.attempts.v1';
const STORE = 'kv';
const FILE_URL = '/api/history';
const FILE_SYNC_KEY = KEY + '.file-sync';
let fileAvailable = false;
let knownFileIds = new Set<string>();

export type HistoryWriteError = 'quota' | 'permission' | 'unknown';
type HistoryWriteResult = ({ ok: true } | { ok: false; reason: HistoryWriteError }) & { fileBacked?: boolean };
type HistoryLoadResult = { records: Result[] | null; fileBacked: boolean; shouldSeedFile: boolean };

const newestFirst = (a: Result, b: Result) => b.date - a.date;
const poseCount = (record?: Result) => record?.poseSamples?.length ?? 0;

export function loadHistory(): Result[] {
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

export function mergeHistory(preferred: Result[], additional: Result[]): Result[] {
  const records = new Map(preferred.map(record => [record.id, record]));
  for (const record of additional) {
    const current = records.get(record.id);
    if (!current) records.set(record.id, record);
    else if (poseCount(record) > poseCount(current)) records.set(record.id, { ...current, poseSamples: record.poseSamples });
  }
  return [...records.values()].sort(newestFirst);
}

async function readBrowserValue(key: string): Promise<unknown> {
  try { return await databaseRequest('readonly', store => store.get(key)); }
  catch { return null; }
}

async function readFileHistory(): Promise<{ exists: boolean; records: Result[]; modifiedAt: number } | null> {
  try {
    const response = await fetch(FILE_URL, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
    if (!response.ok || !response.headers.get('Content-Type')?.includes('application/json')) return null;
    const data = await response.json();
    if (typeof data?.exists !== 'boolean' || !Array.isArray(data.records)) return null;
    const modified = Number(response.headers.get('X-History-Modified-Ms') ?? NaN);
    return { exists: data.exists, records: data.records, modifiedAt: Number.isFinite(modified) ? modified : Infinity };
  } catch { return null; }
}

function syncIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

export async function loadPersistedHistory(localFallback: Result[]): Promise<HistoryLoadResult> {
  const [file, stored] = await Promise.all([readFileHistory(), readBrowserValue(KEY)]);
  const persisted: Result[] = Array.isArray(stored) ? stored : [];
  fileAvailable = file !== null;
  if (file) {
    let localIds: unknown;
    try { localIds = JSON.parse(localStorage.getItem(FILE_SYNC_KEY) ?? 'null'); } catch {}
    knownFileIds = new Set([...syncIds(localIds), ...syncIds(await readBrowserValue(FILE_SYNC_KEY))]);
    const browserRecords = mergeHistory(persisted, localFallback);
    if (!file.exists) return { records: browserRecords, fileBacked: true, shouldSeedFile: true };

    for (const record of file.records) knownFileIds.add(record.id);
    // Previously synced IDs missing on disk are deletions, not unsynced additions.
    const additions = browserRecords.filter(record => {
      if (knownFileIds.has(record.id)) return false;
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
  return { records: richer ? mergeHistory(persisted, localFallback) : null, fileBacked: false, shouldSeedFile: false };
}

function errorReason(error: unknown): HistoryWriteError {
  const name = typeof error === 'object' && error !== null && 'name' in error ? error.name : undefined;
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') return 'quota';
  if (name === 'SecurityError' || name === 'NotAllowedError' || name === 'PermissionDeniedError') return 'permission';
  return 'unknown';
}

function writeLocalMirror(results: Result[]): HistoryWriteResult {
  try {
    localStorage.setItem(KEY, JSON.stringify(results));
    return { ok: true };
  } catch (error) {
    const reason = errorReason(error);
    if (reason !== 'quota') return { ok: false, reason };
  }

  let poses = 0;
  const rows = results.toSorted(newestFirst).map(record => {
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

async function writeFileHistory(records: Result[]): Promise<boolean> {
  try {
    const response = await fetch(FILE_URL, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(records),
      signal: AbortSignal.timeout(15000),
    });
    return response.ok && (await response.json())?.ok === true;
  } catch { return false; }
}

export async function persistHistory(results: Result[], seedOnly = false, writeFile = true): Promise<HistoryWriteResult> {
  const compact = results.map((record): Result => record.poseSamples?.some(([at]) => !Number.isInteger(at)) ? {
    ...record, poseSamples: record.poseSamples.map(([at, ...sample]) => [Math.round(at), ...sample]),
  } : record);
  const local = writeLocalMirror(compact);
  // Save snapshots in edit order across the file and IndexedDB.
  const write = pendingWrite.then(async (): Promise<HistoryWriteResult> => {
    const fileBacked = fileAvailable && writeFile ? await writeFileHistory(compact) : undefined;
    if (fileBacked) for (const record of compact) knownFileIds.add(record.id);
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
