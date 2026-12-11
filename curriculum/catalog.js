import { assertFact, identifier, lookup } from './input.js';

export const terms = Object.freeze([1, 2, 3, 4, 5, 6]);
export const departmentNames = Object.freeze({
  math: '数理教学部',
  systems: '工程教学部',
  design: '交叉实践中心'
});

const definitions = [
  ['MATH-A', '线性代数', 'math', 'basis', 4, [], 32, 6, null, 0, true],
  ['MATH-B', '概率与统计', 'math', 'basis', 4, ['MATH-A'], 32, 6, null, 0, true],
  ['PHY-A', '实验物理', 'math', 'basis', 3, [], 24, 7, 'basic', 6, true],
  ['MATE-A', '材料与结构', 'systems', 'basis', 3, ['PHY-A'], 24, 8, 'basic', 4, true],
  ['CODE-A', '计算方法', 'systems', 'basis', 4, ['MATH-A'], 30, 7, 'compute', 4, true],
  ['SIGNAL-A', '信号与测量', 'systems', 'bridge', 3, ['MATH-B', 'PHY-A'], 24, 9, 'basic', 6, true],
  ['STAT-A', '应用统计实验', 'math', 'bridge', 3, ['MATH-B', 'CODE-A'], 24, 8, 'compute', 6, true],
  ['LAB-B', '智能制造实验', 'design', 'practice', 5, ['SIGNAL-A', 'MATE-A'], 16, 10, 'advanced', 8, false],
  ['LAB-C', '柔性器件实验', 'design', 'practice', 5, ['SIGNAL-A', 'MATE-A'], 16, 10, 'advanced', 9, false],
  ['LAB-D', '数据建模实训', 'design', 'practice', 5, ['STAT-A'], 18, 11, 'compute', 8, false],
  ['WORK-A', '形式化推理', 'math', 'bridge', 3, ['MATH-A'], 28, 7, null, 0, true],
  ['WORK-B', '算法实践', 'systems', 'practice', 5, ['WORK-A', 'CODE-A'], 20, 10, 'compute', 9, false],
  ['ETHICS', '工程与社会', 'design', 'bridge', 2, [], 24, 6, null, 0, true]
];

function definition(row) {
  const [id, title, department, kind, credits, requires, seats, teachingHours, lab, labHours, shareable] = row;
  return Object.freeze({
    id, title, department, kind, credits, requires: Object.freeze(requires), seats,
    teachingHours, lab, labHours, shareable
  });
}

export function syllabus() {
  return definitions.map(definition);
}

export function buildCatalog(courses = syllabus()) {
  const items = new Map();
  for (const course of courses) {
    identifier(course.id, '课程编号');
    assertFact(!items.has(course.id), 'CATALOG_DUPLICATE', '课程定义重复', { id: course.id });
    items.set(course.id, course);
  }

  const done = new Set();
  const active = new Set();
  const ordered = [];

  function visit(id) {
    if (done.has(id)) return;
    assertFact(!active.has(id), 'CATALOG_CYCLE', '先修课程存在循环', { chain: [...active, id] });
    const course = lookup(items.get(id), '课程 ' + id);
    active.add(id);
    for (const dependency of course.requires) visit(dependency);
    active.delete(id);
    done.add(id);
    ordered.push(course);
  }

  for (const id of items.keys()) visit(id);
  return {
    byId(id) { return lookup(items.get(id), '课程 ' + id); },
    inDependencyOrder() { return [...ordered]; }
  };
}
