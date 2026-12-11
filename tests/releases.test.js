import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { alternative, manufacturing } from '../editions/demo.js';
import { Store } from '../editions/store.js';
import { actor, clock, rejects, setup } from './scenario.js';

test('publication is transactional and retries replay the original freeze', context => {
  const { store, create, sign, publish, input } = setup(context);
  create('PLAN-01');
  const version = store.review('PLAN-01').version;
  rejects(() => publish('PLAN-01'), 'SIGNATURE_REQUIRED');
  sign('PLAN-01', 'degree');
  rejects(() => publish('PLAN-01'), 'SIGNATURE_REQUIRED');
  sign('PLAN-01', 'capacity');
  const cmd = input('PLAN-01', 'publish', { note: '首次生效' });
  const result = store.execute(cmd);
  assert.equal(result.published, 1);
  assert.equal(result.plan.version, version + 1);
  assert.equal(result.replayed, false);
  assert.deepEqual(store.execute(cmd), { ...result, replayed: true });
  rejects(() => store.execute({ ...cmd, data: { note: '换一个说明' } }), 'REQUEST_USED');
  const frozen = store.edition('PLAN-01', 1);
  assert.equal(frozen.note, '首次生效');
  assert.equal(frozen.plan.signatures.degree.fingerprint, frozen.audit.fingerprint);
  assert.equal(frozen.plan.signatures.capacity.fingerprint, frozen.audit.fingerprint);
  assert.equal(frozen.audit.capacity.overbooked.length, 0);
  assert.equal(frozen.audit.degree.foundationCredits, 14);
  assert.equal(store.history('PLAN-01').length, 1);
  assert.ok(store.review('PLAN-01').signatures.every(signature => !signature.valid));
});

test('another publication invalidates signoffs even while a candidate version stays the same', context => {
  const { store, create, sign, approve, publish } = setup(context);
  create('PLAN-A', manufacturing(15));
  create('PLAN-B', alternative(12));
  const proposal = store.review('PLAN-B');
  sign('PLAN-B', 'degree');
  approve('PLAN-A');
  const live = store.review('PLAN-B');
  assert.equal(live.version, proposal.version);
  assert.notEqual(live.fingerprint, proposal.fingerprint);
  assert.equal(live.signatures[0].recorded.fingerprint, proposal.fingerprint);
  assert.equal(live.signatures[0].valid, false);
  rejects(() => sign('PLAN-B', 'capacity', proposal.fingerprint), 'STALE_AUDIT');
  sign('PLAN-B', 'capacity');
  rejects(() => publish('PLAN-B'), 'SIGNATURE_REQUIRED');
  sign('PLAN-B', 'degree');
  publish('PLAN-B');
  const snapshot = store.edition('PLAN-B', 1);
  const group = snapshot.audit.capacity.offerings.find(row => row.course === 'MATH-A');
  assert.equal(group.entrants, 27);
  assert.deepEqual(group.entries.map(entry => entry.program), ['PLAN-A', 'PLAN-B']);
});

test('frozen comparison reads each past cohort and its historical supply basis', context => {
  const { store, create, revise, approve } = setup(context);
  create('PLAN-A', manufacturing(16));
  approve('PLAN-A');
  const original = store.edition('PLAN-A', 1);
  const staggered = alternative(7);
  staggered.offerings = staggered.offerings.map(row =>
    row.course === 'PHY-A' ? { ...row, term: 2 } : row.course === 'MATE-A' || row.course === 'SIGNAL-A'
      ? { ...row, term: 3 } : row);
  create('PLAN-B', staggered);
  approve('PLAN-B');
  revise('PLAN-A', manufacturing(25));
  approve('PLAN-A');
  const comparison = store.difference('PLAN-A', 1, 2);
  assert.deepEqual(comparison.entrants, { before: 16, after: 25 });
  assert.deepEqual(comparison.foundation, { before: 14, after: 14 });
  assert.deepEqual(comparison.offerings, []);
  assert.deepEqual(comparison.portfolios[0], []);
  assert.deepEqual(comparison.portfolios[1].map(row => [row.program, row.edition]),
    [['PLAN-A', 1], ['PLAN-B', 1]]);
  assert.ok(comparison.resources.some(row => row.id === 'advanced' && row.term === 4 && row.after === 16));
  revise('PLAN-A', alternative(11));
  assert.deepEqual(store.edition('PLAN-A', 1), original);
  assert.deepEqual(store.difference('PLAN-A', 1, 2), comparison);
  assert.deepEqual(store.history('PLAN-A').map(row => row.entrants), [25, 16]);
  rejects(() => store.edition('PLAN-A', 3), 'NOT_FOUND');
});

test('overlapping windows see precise stale version and do not rewrite history after restarting', () => {
  const directory = mkdtempSync(join(tmpdir(), 'plan-store-'));
  const path = join(directory, 'plan.sqlite');
  const stores = [];
  try {
    const first = new Store(path, clock);
    const second = new Store(path, clock);
    stores.push(first, second);
    const left = actor(first, 'LEFT');
    const right = actor(second, 'RIGHT');
    left.create('PLAN-LOCK');
    const later = right.input('PLAN-LOCK', 'revise', alternative());
    const changed = left.input('PLAN-LOCK', 'revise', manufacturing(17));
    const saved = first.execute(changed);
    rejects(() => second.execute(later), 'STALE_PLAN', { version: 2 });
    left.approve('PLAN-LOCK');
    const frozen = first.edition('PLAN-LOCK', 1);
    for (const store of stores.splice(0)) store.close();
    const restarted = new Store(path, clock);
    stores.push(restarted);
    assert.equal(restarted.plan('PLAN-LOCK').version, 3);
    assert.equal(restarted.plan('PLAN-LOCK').entrants, 17);
    assert.deepEqual(restarted.execute(changed), { ...saved, replayed: true });
    assert.deepEqual(restarted.edition('PLAN-LOCK', 1), frozen);
    rejects(() => restarted.execute(later), 'STALE_PLAN', { version: 3 });
  } finally {
    for (const store of stores) store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('published portfolio distinguishes protected hours and only includes effective editions', context => {
  const { store, create, revise, approve } = setup(context);
  create('PLAN-A', manufacturing(16));
  create('PLAN-B', alternative(15));
  assert.deepEqual(store.publishedTerm(1, 'all').portfolio, []);
  assert.equal(store.publishedPool(1, 'teacher', 'math').budget.committed, 0);
  approve('PLAN-A');
  revise('PLAN-A', manufacturing(31));
  const active = store.publishedTerm(1, 'teacher');
  assert.equal(active.term, 1);
  assert.deepEqual(active.portfolio.map(item => [item.id, item.edition, item.entrants]), [['PLAN-A', 1, 16]]);
  const math = active.budgets.find(row => row.id === 'math');
  assert.equal(math.reserved, 20);
  assert.equal(math.committed, 13);
  assert.equal(math.remaining, 11);
  approve('PLAN-B');
  const pooled = store.publishedPool(1, 'teacher', 'math');
  assert.equal(pooled.budget.programCount, 2);
  const group = pooled.offerings.find(item => item.course === 'MATH-A');
  assert.equal(group.sections, 1);
  assert.deepEqual(group.entries, [{ program: 'PLAN-A', entrants: 16 }, { program: 'PLAN-B', entrants: 15 }]);
  assert.equal(pooled.budget.committed, 20);
  assert.equal(pooled.budget.remaining, 4);
  assert.equal(store.publishedTerm(6, 'lab').portfolio.length, 0);
  rejects(() => store.publishedPool(1, 'lab', 'math'), 'NOT_FOUND');
});

test('candidate operation history uses a stable exclusive cursor', context => {
  const { store, create, revise, approve } = setup(context);
  create('PLAN-A');
  approve('PLAN-A');
  for (let run = 0; run < 11; run++) revise('PLAN-A', manufacturing(15 + run));
  const page = store.activity('PLAN-A');
  assert.equal(page.events.length, 12);
  assert.equal(page.events[0].version, 13);
  assert.equal(page.events[0].action, 'revise');
  assert.equal(page.before, page.events.at(-1).number);
  revise('PLAN-A', manufacturing(21));
  const earlier = store.activity('PLAN-A', page.before);
  assert.deepEqual(earlier.events.map(item => item.action), ['sign', 'sign', 'create']);
  assert.deepEqual(earlier.events.map(item => item.version), [1, 1, 1]);
  assert.equal(earlier.before, null);
  assert.equal(page.events.find(item => item.action === 'publish').publication, 1);
});
