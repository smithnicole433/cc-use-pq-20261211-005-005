import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCatalog } from '../curriculum/catalog.js';
import { capacityChanges, resourceAudit } from '../allocation/budget.js';
import { alternative, manufacturing } from '../editions/demo.js';
import { rejects, setup } from './scenario.js';

function model(id, data) {
  return { id, ...data };
}

function budget(audit, type, id, term) {
  return audit.budgets.find(row => row.type === type && row.id === id && row.term === term);
}

test('shared lectures round combined enrollment, while specialist laboratories remain separate', () => {
  const first = model('A-01', manufacturing(16));
  const second = model('B-01', manufacturing(16));
  const audit = resourceAudit([first, second], buildCatalog());
  const math = audit.offerings.find(item => item.course === 'MATH-A');
  assert.equal(math.entries.length, 2);
  assert.deepEqual(math.entries, [{ program: 'A-01', entrants: 16 }, { program: 'B-01', entrants: 16 }]);
  assert.equal(math.entrants, 32);
  assert.equal(math.seats, 32);
  assert.equal(math.sections, 1);
  assert.equal(math.teachingHours, 6);
  const specialty = audit.offerings.filter(item => item.course === 'LAB-B');
  assert.equal(specialty.length, 2);
  assert.ok(specialty.every(item => item.entries.length === 1 && item.sections === 1));
  assert.equal(budget(audit, 'lab', 'advanced', 4).hours, 16);
  assert.equal(budget(audit, 'lab', 'advanced', 4).remaining, 4);
});

test('one more student crosses the section boundary while protected hours remain available to baseline', () => {
  const catalog = buildCatalog();
  const before = resourceAudit([model('A-01', manufacturing(32))], catalog);
  const after = resourceAudit([model('A-01', manufacturing(33))], catalog);
  assert.equal(before.passed, true);
  assert.equal(after.passed, false);
  const changed = capacityChanges(before, after);
  assert.ok(changed.some(item => item.id === 'math' && item.term === 1 && item.after > item.before));
  assert.ok(changed.some(item => item.id === 'advanced' && item.term === 4 && item.remainingAfter === -4));
  assert.deepEqual(budget(after, 'lab', 'advanced', 4), {
    type: 'lab', id: 'advanced', title: '综合实验室', limit: 30, protectedHours: 10, term: 4,
    hours: 24, available: 20, remaining: -4,
    uses: [{ course: 'LAB-B', sections: 3, hours: 24, members: ['A-01'] }]
  });
  assert.deepEqual(after.overbooked.find(item => item.pool === 'advanced'), {
    code: 'CAPACITY', type: 'lab', pool: 'advanced', term: 4, demand: 24, available: 20, excess: 4
  });
});

test('same course in different periods is not coalesced and resource pools stay disjoint', () => {
  const second = alternative(12);
  second.offerings = second.offerings.map(row => row.course === 'PHY-A' ? { ...row, term: 2 } : row);
  const audit = resourceAudit([model('A-01', manufacturing(12)), model('B-01', second)], buildCatalog());
  const physics = audit.offerings.filter(group => group.course === 'PHY-A');
  assert.deepEqual(physics.map(row => [row.term, row.entries.length, row.entrants]), [[1, 1, 12], [2, 1, 12]]);
  assert.equal(budget(audit, 'lab', 'basic', 1).hours, 6);
  assert.equal(budget(audit, 'lab', 'basic', 2).hours, 10);
  assert.equal(budget(audit, 'teacher', 'math', 1).hours, 13);
  assert.equal(budget(audit, 'teacher', 'math', 2).hours, 13);
  assert.equal(budget(audit, 'lab', 'compute', 2).hours, 0);
});

test('candidate revision replaces that program’s existing demand without reserving the proposed demand early', context => {
  const { store, create, approve, revise } = setup(context);
  create('PILOT-A');
  approve('PILOT-A');
  create('PILOT-B', alternative(12));
  const before = store.allocation('PILOT-B');
  revise('PILOT-A', manufacturing(32));
  assert.equal(store.plan('PILOT-A').entrants, 32);
  assert.equal(store.portfolio()[0].entrants, 20);
  assert.deepEqual(store.allocation('PILOT-B'), before);
  const replacement = store.allocation('PILOT-A');
  assert.equal(replacement.offerings.find(row => row.course === 'MATH-A').entrants, 32);
  assert.ok(replacement.offerings.every(row => row.entries.length === 1));
  approve('PILOT-A');
  const after = store.allocation('PILOT-B');
  assert.equal(after.offerings.find(row => row.course === 'MATH-A').entrants, 44);
  assert.deepEqual(after.compared, [{ program: 'PILOT-A', edition: 2, entrants: 32 }]);
});

test('passes academic checks and fails capacity independently on an otherwise coherent program', context => {
  const { store, create, sign, publish } = setup(context);
  create('OVER-01', manufacturing(35));
  const review = store.review('OVER-01');
  assert.equal(review.degree.passed, true);
  assert.equal(review.capacity.passed, false);
  sign('OVER-01', 'degree');
  rejects(() => sign('OVER-01', 'capacity'), 'AUDIT_FAILED', { key: 'capacity' });
  rejects(() => publish('OVER-01'), 'AUDIT_FAILED');
  assert.deepEqual(store.history('OVER-01'), []);
  assert.equal(store.overview('OVER-01').signatures.find(item => item.key === 'degree').valid, true);
});
