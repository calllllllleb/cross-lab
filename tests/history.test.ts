// XuShuxi — regression for migration, summary isolation, and indexed replay lookup.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHistoryApi } from '../src/historyServer.ts';
import { replayIdFromPath, replayUrl } from '../src/replayLink.ts';
import { buildTrendSolveSeries } from '../src/trendAnalytics.ts';
import type { Result } from '../src/training.ts';

const record: Result = {
  id: 'legacy-solve', date: 1700000000010, source: 'gan',
  question: { number: 1, mode: 'Full', target: 'auto', observation: 15, scramble: ['R', 'U'] },
  achieved: 'Full', observationMs: 1000, elapsedMs: 420, qtm: 2,
  moves: [{ move: "U'", at: 0, cubeAt: 100 }, { move: "R'", at: 420, cubeAt: 520 }],
  poseSamples: [[0, 0, 0, 0, 0, 1], [420, 0, 0, 0, 0, 1]],
};

test('SQLite migration keeps replay intact and list reads only precomputed values', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'gan-history-test-'));
  const legacy = path.join(dir, 'old.json');
  const original = JSON.stringify([record]);
  await writeFile(legacy, original);
  const history = createHistoryApi(legacy);
  const server = createServer((req, res) => {
    const shared = /^\/api\/replay\/([A-Za-z0-9_-]{32})$/.exec(req.url ?? '');
    if (shared) void history.readShare(shared[1], req, res);
    else void history(req, res);
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const api = 'http://127.0.0.1:' + address.port + '/api/history';
  const get = async (query: string) => (await fetch(api + '?' + query)).json();
  const patch = async (body: object) => {
    const response = await fetch(api, { method: 'PATCH', body: JSON.stringify(body) });
    assert.equal(response.status, 200);
    return response.json();
  };

  try {
    const { exists, records } = await get('view=summary');
    assert.equal(exists, true);
    assert.equal(records.length, 1);
    assert.equal(records[0].id, record.id);
    assert.equal('moves' in records[0], false);
    assert.equal('poseSamples' in records[0], false);
    const [expected] = buildTrendSolveSeries([record]);
    const [point] = buildTrendSolveSeries(records);
    assert.equal(point.elapsedMs, 420);
    assert.equal(point.htm, 2);
    assert.equal(point.replaySteps, 2);
    assert.equal(point.tps, expected.tps);
    assert.equal(point.crossMs, expected.crossMs);
    assert.deepEqual(await get('view=detail&id=' + record.id), { record });
    assert.equal(await history.createShare('absent'), undefined);
    const token = await history.createShare(record.id);
    assert.match(token ?? '', /^[A-Za-z0-9_-]{32}$/);
    assert.equal(await history.createShare(record.id), token);
    const share = api.replace('/history', '/replay/') + token;
    assert.deepEqual(await (await fetch(share)).json(), { record });


    // Concurrent writes preserve distinct IDs, and an abbreviated upsert retains the richer trajectory.
    const next = { ...record, id: 'new-solve', date: record.date + 1 };
    await Promise.all([patch({ upsert: [next] }), patch({ upsert: [{ ...record, poseSamples: undefined }] })]);
    assert.deepEqual((await get('view=summary')).records.map((row: Result) => row.id), [next.id, record.id]);
    assert.deepEqual((await get('view=detail&id=' + record.id)).record.poseSamples, record.poseSamples);
    assert.notEqual(await history.createShare(next.id), token);
    await patch({ deleteIds: [record.id] });
    assert.equal((await fetch(share)).status, 404);
    assert.deepEqual((await get('view=summary')).records.map((row: Result) => row.id), [next.id]);
    assert.equal((await fetch(api + '?view=detail&id=' + record.id)).status, 404);
    assert.equal(await readFile(legacy, 'utf8'), original);
  } finally {
    await new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); });
    await history.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('record IDs produce distinct replay URLs on either browser origin', () => {
  const origin = 'http://192.0.2.1:4174';
  assert.notEqual(replayUrl(origin, record.id), replayUrl(origin, 'another-solve'));
  assert.equal(replayIdFromPath(new URL(replayUrl(origin, record.id)).pathname), record.id);
  assert.equal(replayIdFromPath('/replay/'), null);
  assert.equal(replayIdFromPath('/replay/../settings'), null);
  assert.equal(replayIdFromPath('/replay/abc%2fdef'), null);
});
