import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from '../editions/store.js';
import { seedRelief, RELIEF_NOTICE, manufacturing, alternative } from '../editions/demo.js';
import { rejects, setup } from './scenario.js';

function registerOutage(store, overrides = {}) {
  return store.noticeCommand({
    request: 'NOTICE-REG', action: 'register', ...RELIEF_NOTICE, ...overrides
  });
}

function moveCourse(store, id, course, term, prefix) {
  const plan = store.plan(id);
  const data = {
    title: plan.title, entrants: plan.entrants,
    offerings: plan.offerings.map(item => item.course === course ? { ...item, term } : item)
  };
  return store.execute({ id, action: 'revise', data, version: plan.version, request: prefix });
}

function revisePlan(store, id, mutate, prefix) {
  const plan = store.plan(id);
  const data = {
    title: plan.title, entrants: plan.entrants,
    offerings: plan.offerings.map(item => ({ ...item }))
  };
  mutate(data);
  return store.execute({ id, action: 'revise', data, version: plan.version, request: prefix });
}

function batchInput(store, request = 'BATCH-1') {
  const items = ['PILOT-01', 'PILOT-02'].map(id => {
    const plan = store.plan(id);
    return { id, version: plan.version, note: '已核对先修与替代容量' };
  });
  return { request, noticeKey: 'lab/advanced/4', items };
}

test('term notices replace the effective cap in portfolio reads and expose negative deficits', context => {
  const { store } = setup(context);
  seedRelief(store);
  const before = store.publishedPool(4, 'lab', 'advanced');
  assert.equal(before.budget.available, 20);
  assert.equal(before.budget.committed, 17);
  assert.equal(before.budget.remaining, 3);

  const outcome = registerOutage(store);
  assert.equal(outcome.replayed, false);
  assert.equal(outcome.notice.cap, 0);
  assert.equal(outcome.notice.cell.remaining, -17);
  assert.equal(outcome.notice.cell.deficit, 17);

  const term = store.publishedTerm(4, 'lab');
  const row = term.budgets.find(item => item.id === 'advanced');
  assert.equal(row.available, 0);
  assert.equal(row.remaining, -17);
  assert.equal(row.notice.cap, 0);
  assert.equal(row.baselineAvailable, 20);
  assert.equal(term.budgets.find(item => item.id === 'basic').available, 17);

  const pool = store.publishedPool(4, 'lab', 'advanced');
  assert.equal(pool.budget.remaining, -17);
  assert.deepEqual(pool.offerings.map(group => [group.course, group.hours]),
    [['LAB-B', 8], ['LAB-C', 9]]);

  const list = store.noticeList();
  assert.ok(list.pools.some(poolItem => poolItem.type === 'lab' && poolItem.id === 'advanced'
    && poolItem.title === '综合实验室'));
  assert.equal(list.notices[0].status, 'active');

  store.noticeCommand({ request: 'NOTICE-RELEASE', action: 'release', noticeKey: 'lab/advanced/4' });
  assert.equal(store.publishedPool(4, 'lab', 'advanced').budget.remaining, 3);
  rejects(() => store.reliefOverview('lab/advanced/4'), 'NOTICE_RELEASED');
  rejects(() => store.reliefOverview('lab/compute/4'), 'NOT_FOUND');
});

test('notice validation enforces target existence and a strictly reduced cap', context => {
  const { store } = setup(context);
  seedRelief(store);
  rejects(() => registerOutage(store, { cap: 20 }), 'NOTICE_CAP', { baselineAvailable: 20 });
  rejects(() => registerOutage(store, { cap: 21 }), 'NOTICE_CAP');
  rejects(() => registerOutage(store, { type: 'lab', id: 'nope', cap: 0 }), 'NOTICE_TARGET');
  rejects(() => registerOutage(store, { term: 9, cap: 0 }), 'NUMBER');
  rejects(() => registerOutage(store, { reason: '   ' }), 'TEXT');
  rejects(() => store.noticeCommand({ request: 'BAD-1', action: 'bogus' }), 'CHOICE');
  assert.equal(store.noticeList().notices.length, 0);
});

test('a live notice invalidates candidate sign-offs while frozen editions keep original supply', context => {
  const { store, create, approve, sign } = setup(context);
  create('PLAN-A', manufacturing(20));
  approve('PLAN-A');
  create('PLAN-B', alternative(12));
  const proposal = store.review('PLAN-B');
  sign('PLAN-B', 'degree', proposal.fingerprint);
  assert.equal(store.review('PLAN-B').signatures[0].valid, true);

  registerOutage(store, { reason: '大修停用' });
  const renewed = store.review('PLAN-B');
  assert.notEqual(renewed.fingerprint, proposal.fingerprint);
  assert.equal(renewed.signatures[0].valid, false);
  rejects(() => sign('PLAN-B', 'degree', proposal.fingerprint), 'STALE_AUDIT');

  const frozen = store.edition('PLAN-A', 1);
  const frozenAdvancedT4 = frozen.audit.capacity.budgets
    .find(row => row.type === 'lab' && row.id === 'advanced' && row.term === 4);
  assert.equal(frozenAdvancedT4.available, 20);
  assert.equal(frozenAdvancedT4.remaining, 4);
  assert.equal(frozen.audit.capacity.overbooked.length, 0);
});

test('coordinated relief publishes both trapped majors atomically and clears the deficit', context => {
  const { store } = setup(context);
  seedRelief(store);
  registerOutage(store);

  const overview0 = store.reliefOverview('lab/advanced/4');
  assert.deepEqual(overview0.affected.map(item => item.id), ['PILOT-01', 'PILOT-02']);
  assert.equal(overview0.projection.passed, false);
  assert.ok(overview0.projection.overbooked.some(item => item.restricted && item.excess === 17));

  moveCourse(store, 'PILOT-01', 'LAB-B', 5, 'MOVE-P1');
  moveCourse(store, 'PILOT-02', 'LAB-C', 6, 'MOVE-P2');
  const overview1 = store.reliefOverview('lab/advanced/4');
  assert.equal(overview1.projection.passed, true);
  assert.ok(overview1.affected.every(item => item.degree.passed));

  const batch = batchInput(store);
  const result = store.reliefCommit(batch);
  assert.deepEqual(result.results.map(item => [item.id, item.published]),
    [['PILOT-01', 2], ['PILOT-02', 2]]);
  assert.equal(result.replayed, false);
  assert.deepEqual(store.reliefCommit(batch), { ...result, replayed: true });

  assert.equal(store.publishedTerm(4, 'lab').budgets.find(b => b.id === 'advanced').remaining, 0);
  const t5 = store.publishedTerm(5, 'lab').budgets.find(b => b.id === 'advanced');
  assert.equal(t5.committed, 17);
  assert.equal(t5.remaining, 3);
  const t6 = store.publishedTerm(6, 'lab').budgets.find(b => b.id === 'advanced');
  assert.equal(t6.committed, 9);
  assert.equal(t6.remaining, 11);

  assert.deepEqual(store.difference('PILOT-01', 1, 2).offerings,
    [{ course: 'LAB-B', before: 4, after: 5 }]);
  assert.deepEqual(store.difference('PILOT-02', 1, 2).offerings,
    [{ course: 'LAB-C', before: 4, after: 6 }]);

  for (const id of ['PILOT-01', 'PILOT-02']) {
    const snapshot = store.edition(id, 2);
    assert.equal(snapshot.plan.signatures.degree.fingerprint, snapshot.audit.fingerprint);
    assert.equal(snapshot.plan.signatures.capacity.fingerprint, snapshot.audit.fingerprint);
    assert.equal(snapshot.relief.noticeKey, 'lab/advanced/4');
    assert.equal(snapshot.audit.capacity.passed, true);
    assert.equal(store.history(id).length, 2);
  }
  // The original frozen editions still carry the pre-notice supply basis.
  assert.equal(store.edition('PILOT-01', 1).audit.capacity.budgets
    .find(b => b.id === 'advanced' && b.term === 4).available, 20);
  assert.equal(store.edition('PILOT-02', 1).audit.capacity.budgets
    .find(b => b.id === 'advanced' && b.term === 4).available, 20);
});

test('a positive partial cap drives the same coordinated clearance and keeps the cap in snapshots', context => {
  const { store } = setup(context);
  seedRelief(store);
  registerOutage(store, { cap: 12, reason: '大修期间第4学期仅开放 12h' });
  const deficit = store.publishedPool(4, 'lab', 'advanced').budget;
  assert.equal(deficit.available, 12);
  assert.equal(deficit.committed, 17);
  assert.equal(deficit.remaining, -5);

  moveCourse(store, 'PILOT-01', 'LAB-B', 5, 'MOVE-P1');
  moveCourse(store, 'PILOT-02', 'LAB-C', 6, 'MOVE-P2');
  const batch = batchInput(store);
  const result = store.reliefCommit(batch);
  assert.equal(result.replayed, false);
  const finalCell = store.publishedPool(4, 'lab', 'advanced').budget;
  assert.equal(finalCell.available, 12);
  assert.equal(finalCell.committed, 0);
  assert.equal(finalCell.remaining, 12);
  const snapshot = store.edition('PILOT-01', 2);
  const frozenCell = snapshot.audit.capacity.budgets
    .find(row => row.type === 'lab' && row.id === 'advanced' && row.term === 4);
  assert.equal(frozenCell.available, 12);
  assert.equal(frozenCell.notice.cap, 12);
});

test('two trapped majors crowding the same replacement term are rejected', context => {
  const { store } = setup(context);
  seedRelief(store);
  registerOutage(store);
  moveCourse(store, 'PILOT-01', 'LAB-B', 5, 'MOVE-P1');
  moveCourse(store, 'PILOT-02', 'LAB-C', 5, 'MOVE-P2');
  const overview = store.reliefOverview('lab/advanced/4');
  assert.equal(overview.projection.passed, false);
  const collision = overview.projection.overbooked.find(item => item.pool === 'advanced' && item.term === 5);
  assert.ok(collision);
  assert.equal(collision.demand, 26);
  assert.equal(collision.available, 20);
  assert.equal(collision.excess, 6);

  rejects(() => store.reliefCommit(batchInput(store)), 'RELIEF_CAPACITY');
  assert.equal(store.history('PILOT-01').length, 1);
  assert.equal(store.history('PILOT-02').length, 1);
  assert.equal(store.reliefOverview('lab/advanced/4').affected.length, 2);
});

test('prerequisite inversion or same-semester placement blocks coordinated release', context => {
  const { store } = setup(context);
  seedRelief(store);
  registerOutage(store);
  // LAB-B moved to term 3 where SIGNAL-A (a prerequisite) is also scheduled.
  moveCourse(store, 'PILOT-01', 'LAB-B', 3, 'MOVE-BAD-P1');
  moveCourse(store, 'PILOT-02', 'LAB-C', 6, 'MOVE-P2');
  rejects(() => store.reliefCommit(batchInput(store)), 'DEGREE_FAILED');
  assert.equal(store.history('PILOT-01').length, 1);

  const curriculum = store.curriculum('PILOT-01');
  assert.ok(curriculum.evidence.some(issue => issue.code === 'PREREQUISITE_ORDER'
    && issue.course === 'LAB-B' && issue.prerequisite === 'SIGNAL-A'));
});

test('moving a practice course into an over-credit target term is rejected', context => {
  const { store } = setup(context);
  seedRelief(store);
  registerOutage(store);
  revisePlan(store, 'PILOT-02', data => {
    data.offerings = data.offerings.map(item => item.course === 'LAB-C' ? { ...item, term: 6 } : item);
    data.offerings.push({ course: 'CODE-A', term: 6 }, { course: 'WORK-A', term: 6 },
      { course: 'ETHICS', term: 6 });
  }, 'MOVE-CREDIT');
  const curriculum = store.curriculum('PILOT-02');
  assert.ok(curriculum.evidence.some(issue => issue.code === 'TERM_CREDITS' && issue.term === 6
    && issue.credits === 14 && issue.max === 12));
  moveCourse(store, 'PILOT-01', 'LAB-B', 5, 'MOVE-P1');
  rejects(() => store.reliefCommit(batchInput(store)), 'DEGREE_FAILED');
});

test('an unrelated candidate cannot add occupancy and a trapped major cannot expand the restricted cell', context => {
  const { store, create } = setup(context);
  seedRelief(store);
  registerOutage(store);
  // A brand-new candidate whose core lab sits in the stopped term.
  create('INTRUDER', manufacturing(8));
  const review = store.review('INTRUDER');
  assert.equal(review.capacity.passed, false);
  assert.ok(review.capacity.evidence.some(item => item.pool === 'advanced' && item.term === 4 && item.restricted));
  rejects(() => store.execute({
    id: 'INTRUDER', action: 'sign', version: review.version, request: 'INTRUDE-SIGN',
    data: { key: 'capacity', note: 'x', fingerprint: review.fingerprint }
  }), 'AUDIT_FAILED', { key: 'capacity' });

  // P1 moves out cleanly; P2 keeps LAB-C in term 4 but doubles cohort sections.
  moveCourse(store, 'PILOT-01', 'LAB-B', 5, 'MOVE-P1');
  revisePlan(store, 'PILOT-02', data => { data.entrants = 32; }, 'EXPAND-P2');
  rejects(() => store.reliefCommit(batchInput(store)), 'RELIEF_RESTRICTED_GROWTH',
    { key: 'lab/advanced/4', before: 9, after: 18 });
  assert.equal(store.history('PILOT-02').length, 1);
});

test('notice and relief commands survive a store restart with replay restored', () => {
  const directory = mkdtempSync(join(tmpdir(), 'relief-store-'));
  const path = join(directory, 'plan.sqlite');
  try {
    const first = new Store(path, () => new Date('2026-12-11T00:00:00Z'));
    seedRelief(first);
    const command = { request: 'N-PERSIST', action: 'register', ...RELIEF_NOTICE };
    const created = first.noticeCommand(command);
    assert.equal(first.noticeCommand(command).replayed, true);
    moveCourse(first, 'PILOT-01', 'LAB-B', 5, 'P-M1');
    moveCourse(first, 'PILOT-02', 'LAB-C', 6, 'P-M2');
    const batch = {
      request: 'B-PERSIST', noticeKey: 'lab/advanced/4',
      items: ['PILOT-01', 'PILOT-02'].map(id => ({
        id, version: first.plan(id).version, note: '持久化疏解'
      }))
    };
    const committed = first.reliefCommit(batch);
    assert.equal(first.reliefCommit(batch).replayed, true);
    first.close();

    const restarted = new Store(path, () => new Date('2026-12-11T00:00:00Z'));
    assert.equal(restarted.noticeList().notices.find(n => n.key === 'lab/advanced/4').status, 'active');
    assert.equal(restarted.history('PILOT-01').length, 2);
    assert.equal(restarted.publishedTerm(4, 'lab').budgets.find(b => b.id === 'advanced').remaining, 0);
    assert.deepEqual(restarted.reliefCommit(batch), { ...committed, replayed: true });
    restarted.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
