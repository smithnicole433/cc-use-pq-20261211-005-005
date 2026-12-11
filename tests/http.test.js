import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { manufacturing, seed } from '../editions/demo.js';
import { Store } from '../editions/store.js';
import { application } from '../server/http.js';
import { actor, clock } from './scenario.js';

async function service(context) {
  const dist = await mkdtemp(join(tmpdir(), 'curriculum-http-'));
  const store = new Store(':memory:', clock);
  const server = application(store, dist);
  context.after(async () => {
    if (server.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
    store.close();
    await rm(dist, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = (path, options) => fetch(origin + path, options);
  return { store, dist, request, ...actor(store) };
}

async function json(request, path, status = 200, options) {
  const response = await request(path, options);
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(response.headers.get('content-type'), /^application\/json/);
  return response.json();
}

function post(value, type = 'application/json') {
  return {
    method: 'POST',
    headers: { 'Content-Type': type },
    body: typeof value === 'string' ? value : JSON.stringify(value)
  };
}

test('directory stays small while panel-specific read endpoints expose separate details', async context => {
  const { request, store } = await service(context);
  seed(store, 30);
  const first = await json(request, '/api/plans?limit=2');
  assert.deepEqual(first.plans.map(row => row.id), ['PILOT-01', 'TRACK-01']);
  assert.equal(first.next, 'TRACK-01');
  assert.ok(first.plans.every(row => !('offerings' in row) && !('evidence' in row)));
  const continued = await json(request, '/api/plans?limit=2&after=' + first.next);
  assert.deepEqual(continued.plans.map(row => row.id), ['TRACK-02', 'TRACK-03']);
  const overview = await json(request, '/api/plans/PILOT-01');
  assert.equal(overview.foundationCredits, 14);
  assert.equal(overview.degreePassed, true);
  assert.equal(overview.capacityPassed, true);
  assert.equal(overview.semester, undefined);
  assert.equal(overview.budgets, undefined);
  const curriculum = await json(request, '/api/plans/PILOT-01/curriculum');
  assert.equal(curriculum.semester.length, 6);
  assert.equal(curriculum.semester[3].courses[0].id, 'LAB-B');
  const allocation = await json(request, '/api/plans/PILOT-01/allocation');
  assert.equal(allocation.budgets.length, 36);
  assert.equal(allocation.offerings.length, 6);
  const catalog = await json(request, '/api/catalog');
  assert.equal(catalog.length, 13);
  assert.deepEqual(Object.keys(catalog[0]), ['id', 'title']);
  assert.equal((await json(request, '/api/plans?limit=0', 422)).code, 'NUMBER');
  assert.equal((await json(request, '/api/plans?limit=other', 400)).code, 'NUMBER');
  assert.equal((await json(request, '/api/plans/UNKNOWN', 404)).code, 'NOT_FOUND');
});

test('HTTP exposes replay but rolls back rejected commands and preserves the old publication', async context => {
  const { request, input, approve, store } = await service(context);
  const command = input('V-01', 'create', manufacturing(16));
  assert.equal((await json(request, '/api/actions', 415, post(command, 'text/plain'))).code, 'CONTENT_TYPE');
  assert.equal((await json(request, '/api/actions', 400, post('{'))).code, 'JSON');
  assert.equal((await json(request, '/api/actions', 413, post(' '.repeat(16500)))).code, 'PAYLOAD');
  const created = await json(request, '/api/actions', 201, post(command));
  assert.equal(created.plan.version, 1);
  assert.equal(created.replayed, false);
  const reordered = { ...command, data: { offerings: command.data.offerings, entrants: 16, title: command.data.title } };
  assert.deepEqual(await json(request, '/api/actions', 200, post(reordered)), { ...created, replayed: true });
  const revise = input('V-01', 'revise', manufacturing(19));
  approve('V-01');
  const stale = await json(request, '/api/actions', 409, post(revise));
  assert.equal(stale.code, 'STALE_PLAN');
  assert.equal(stale.details.version, 2);
  const versions = await json(request, '/api/plans/V-01/editions');
  assert.equal(versions[0].entrants, 16);
  const snapshot = await json(request, '/api/plans/V-01/editions/1');
  assert.equal(snapshot.plan.version, 2);
  assert.equal(snapshot.audit.degree.passed, true);
  assert.equal(snapshot.audit.capacity.passed, true);
  assert.equal(store.plan('V-01').entrants, 16);
});

test('supply aggregation and course attribution are separately addressable', async context => {
  const { request, store } = await service(context);
  seed(store);
  const report = await json(request, '/api/portfolio?term=1&type=teacher');
  assert.equal(report.portfolio.length, 1);
  assert.deepEqual(report.portfolio.map(row => [row.id, row.edition]), [['PILOT-01', 1]]);
  assert.equal(report.budgets.length, 3);
  const row = report.budgets.find(entry => entry.id === 'math');
  assert.equal(row.available, 24);
  assert.equal(row.committed, 13);
  assert.equal(row.offerings, undefined);
  const detail = await json(request, '/api/portfolio/pool?term=1&type=teacher&id=math');
  assert.deepEqual(detail.budget, row);
  assert.deepEqual(detail.offerings.map(entry => [entry.course, entry.hours]), [['MATH-A', 6], ['PHY-A', 7]]);
  assert.equal((await json(request, '/api/portfolio?term=9', 422)).code, 'NUMBER');
  assert.equal((await json(request, '/api/portfolio?term=2&type=other', 422)).code, 'CHOICE');
  assert.equal((await json(request, '/api/portfolio/pool?term=1&type=lab&id=math', 404)).code, 'NOT_FOUND');
});

test('only built assets are served and fingerprinted split chunks have a separate cache policy', async context => {
  const { request, dist } = await service(context);
  for (const mode of ['split', 'single']) {
    const output = join(dist, mode);
    await mkdir(output);
    await writeFile(join(output, 'index.html'), '<title>' + mode + '</title>');
    await writeFile(join(output, 'desk.js'), 'export const mode = ' + JSON.stringify(mode));
    await writeFile(join(output, 'history-a1234567.js'), 'export const name = "history"');
    await writeFile(join(output, 'private.txt'), 'private');
  }
  const index = await request('/');
  assert.equal(index.status, 200);
  assert.equal(await index.text(), '<title>split</title>');
  const reference = await request('/single/');
  assert.equal(reference.status, 200);
  assert.equal(await reference.text(), '<title>single</title>');
  const main = await request('/split/desk.js');
  assert.equal(main.headers.get('cache-control'), 'no-cache');
  const chunk = await request('/split/history-a1234567.js');
  assert.match(chunk.headers.get('cache-control'), /immutable/);
  assert.equal(chunk.headers.get('x-content-type-options'), 'nosniff');
  assert.match(chunk.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal((await json(request, '/split/missing.js', 404)).code, 'NOT_FOUND');
  assert.equal((await json(request, '/split/private.txt', 404)).code, 'NOT_FOUND');
});
