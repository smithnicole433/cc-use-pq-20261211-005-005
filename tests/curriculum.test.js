import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCatalog, syllabus } from '../curriculum/catalog.js';
import { degreeAudit, normalizeProgram } from '../curriculum/program.js';
import { alternative, manufacturing } from '../editions/demo.js';
import { rejects, setup } from './scenario.js';

test('catalog exposes a deterministic prerequisite order across teaching departments', () => {
  const catalog = buildCatalog([...syllabus()].reverse());
  const courses = catalog.inDependencyOrder();
  const order = new Map(courses.map((item, index) => [item.id, index]));
  assert.equal(order.size, 13);
  for (const course of courses) {
    for (const required of course.requires) {
      assert.ok(order.get(required) < order.get(course.id));
    }
  }
  assert.deepEqual(catalog.byId('LAB-C').requires, ['SIGNAL-A', 'MATE-A']);
  assert.equal(catalog.byId('MATH-B').department, 'math');
  assert.equal(catalog.byId('MATE-A').department, 'systems');
  assert.equal(catalog.byId('LAB-B').seats, 16);
});

test('cyclic, undefined or duplicate catalog prerequisites fail before review', () => {
  const entries = syllabus();
  const loop = entries.map(course => course.id === 'MATH-A' ? { ...course, requires: ['MATH-B'] } : course);
  rejects(() => buildCatalog(loop), 'CATALOG_CYCLE', { chain: ['MATH-A', 'MATH-B', 'MATH-A'] });
  rejects(() => buildCatalog(entries.filter(course => course.id !== 'PHY-A')), 'NOT_FOUND');
  rejects(() => buildCatalog([...entries, entries[0]]), 'CATALOG_DUPLICATE', { id: 'MATH-A' });
  assert.equal(buildCatalog(entries).byId('MATH-A').requires.length, 0);
});

test('accepted offerings are normalized without changing the supplied candidate', () => {
  const catalog = buildCatalog();
  const source = manufacturing(17);
  source.offerings.reverse();
  source.title = '  试点计划  ';
  const input = structuredClone(source);
  const proposed = normalizeProgram(source, catalog);
  assert.deepEqual(source, input);
  assert.equal(proposed.title, '试点计划');
  assert.equal(proposed.entrants, 17);
  assert.deepEqual(proposed.offerings.map(row => row.course),
    ['MATH-A', 'PHY-A', 'MATE-A', 'MATH-B', 'SIGNAL-A', 'LAB-B']);
  proposed.offerings.pop();
  assert.equal(source.offerings.length, 6);
});

test('malformed candidates cannot alter prior working versions or cached views', context => {
  const { store, create, revise } = setup(context);
  create('OPT-01');
  const prior = store.overview('OPT-01');
  const data = manufacturing();
  rejects(() => revise('OPT-01', { ...data, entrants: 0 }), 'NUMBER', { minimum: 1, maximum: 240 });
  rejects(() => revise('OPT-01', { ...data, entrants: '20' }), 'NUMBER');
  rejects(() => revise('OPT-01', { ...data, draft: true }), 'FIELDS');
  rejects(() => revise('OPT-01', { ...data, title: '   ' }), 'TEXT');
  rejects(() => revise('OPT-01', { ...data, offerings: [] }), 'OFFERINGS');
  rejects(() => revise('OPT-01', { ...data, offerings: [{ course: 'PHY-A', term: 7 }] }), 'NUMBER');
  rejects(() => revise('OPT-01', { ...data, offerings: [{ course: 'UNKNOWN', term: 2 }] }), 'NOT_FOUND');
  rejects(() => revise('OPT-01', { ...data, offerings: [...data.offerings, data.offerings[0]] }),
    'OFFERING_DUPLICATE', { course: 'MATH-A' });
  assert.deepEqual(store.overview('OPT-01'), prior);
  assert.deepEqual(store.history('OPT-01'), []);
});

test('missing and same-semester prerequisites retain distinct evidence', () => {
  const plan = manufacturing();
  plan.offerings = plan.offerings.filter(item => item.course !== 'MATE-A')
    .map(item => item.course === 'SIGNAL-A' ? { ...item, term: 4 } : item);
  const result = degreeAudit(plan, buildCatalog());
  assert.equal(result.passed, false);
  assert.deepEqual(result.evidence.filter(item => item.course === 'LAB-B'), [
    { code: 'PREREQUISITE_ORDER', course: 'LAB-B', prerequisite: 'SIGNAL-A', term: 4, prerequisiteTerm: 4 },
    { code: 'PREREQUISITE_MISSING', course: 'LAB-B', prerequisite: 'MATE-A', term: 4 }
  ]);
  assert.equal(result.foundationCredits, 11);
  assert.equal(result.practiceCredits, 5);
  assert.equal(result.semester[3].credits, 8);
});

test('a high credit total from one department does not satisfy foundations', () => {
  const plan = manufacturing();
  plan.offerings = plan.offerings.filter(item => item.course !== 'MATE-A' && item.course !== 'LAB-B');
  plan.offerings.push({ course: 'ETHICS', term: 1 });
  const result = degreeAudit(plan, buildCatalog());
  assert.equal(result.passed, false);
  assert.equal(result.foundationCredits, 11);
  assert.equal(result.practiceCredits, 0);
  assert.deepEqual(result.evidence.map(issue => issue.code), ['FOUNDATION_DEPTH', 'PRACTICE_DEPTH']);
  assert.deepEqual(result.evidence[0].departments, ['math']);
  assert.equal(result.evidence[0].requiredDepartments, 2);
});

test('term credit cap is independent of overall academic and practical credit totals', () => {
  const plan = alternative();
  plan.offerings = plan.offerings.map(item => item.course === 'LAB-C' ? { ...item, term: 4 } : item);
  plan.offerings.push({ course: 'CODE-A', term: 2 }, { course: 'WORK-A', term: 2 });
  const result = degreeAudit(plan, buildCatalog());
  assert.deepEqual(result.evidence, [{ code: 'TERM_CREDITS', term: 2, credits: 14, max: 12 }]);
  assert.equal(result.foundationCredits, 18);
  assert.equal(result.practiceCredits, 5);
  assert.equal(result.semester[1].courses.length, 4);
});

test('curriculum endpoint contract ties findings to the version and retains legitimate ordering', context => {
  const { store, create, revise } = setup(context);
  create('PLAN-A');
  const original = store.curriculum('PLAN-A');
  assert.equal(original.passed, true);
  assert.equal(original.foundationCredits, 14);
  assert.equal(original.version, 1);
  assert.equal(original.plan.entrants, 20);
  assert.equal(original.semester[3].courses[0].id, 'LAB-B');
  const proposal = alternative(29);
  revise('PLAN-A', proposal);
  const latest = store.curriculum('PLAN-A');
  assert.equal(latest.version, 2);
  assert.equal(latest.plan.entrants, 29);
  assert.equal(latest.semester[3].courses.length, 0);
  assert.equal(latest.semester[4].courses[0].id, 'LAB-C');
  assert.deepEqual(latest.evidence, []);
});
