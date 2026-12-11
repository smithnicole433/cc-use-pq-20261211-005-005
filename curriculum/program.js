import { assertFact, fields, identifier, label, number } from './input.js';
import { departmentNames, terms } from './catalog.js';

const policy = Object.freeze({ foundation: 10, maxCreditsPerTerm: 12, practiceCredits: 5 });

export function normalizeProgram(input, catalog) {
  fields(input, ['title', 'entrants', 'offerings'], '方案');
  assertFact(Array.isArray(input.offerings) && input.offerings.length >= 1 && input.offerings.length <= 40,
    'OFFERINGS', '方案须安排 1 至 40 门课程');
  const seen = new Set();
  const offerings = input.offerings.map(entry => {
    fields(entry, ['course', 'term'], '方案课程');
    const course = identifier(entry.course, '课程编号');
    assertFact(!seen.has(course), 'OFFERING_DUPLICATE', '同一方案内课程只能安排一次', { course });
    catalog.byId(course);
    seen.add(course);
    return { course, term: number(entry.term, '学期', 1, 6) };
  }).sort((a, b) => a.term - b.term || a.course.localeCompare(b.course, 'en'));
  return { title: label(input.title, '方案名称'), entrants: number(input.entrants, '招生人数', 1, 240), offerings };
}

function requirementIssues(course, term, placement) {
  const issues = [];
  for (const prerequisite of course.requires) {
    const before = placement.get(prerequisite);
    if (before === undefined) issues.push({
      code: 'PREREQUISITE_MISSING', course: course.id, prerequisite, term
    });
    else if (before >= term) issues.push({
      code: 'PREREQUISITE_ORDER', course: course.id, prerequisite, term, prerequisiteTerm: before
    });
  }
  return issues;
}

export function degreeAudit(program, catalog) {
  const placement = new Map(program.offerings.map(row => [row.course, row.term]));
  const semester = terms.map(term => ({ term, credits: 0, courses: [] }));
  const evidence = [];
  const foundationDepartments = new Set();
  let foundationCredits = 0;
  let practiceCredits = 0;

  for (const course of catalog.inDependencyOrder()) {
    if (!placement.has(course.id)) continue;
    const term = placement.get(course.id);
    const row = { ...course, term };
    semester[term - 1].credits += course.credits;
    semester[term - 1].courses.push(row);
    evidence.push(...requirementIssues(course, term, placement));
    if (course.kind === 'basis') {
      foundationCredits += course.credits;
      foundationDepartments.add(course.department);
    }
    if (course.kind === 'practice') practiceCredits += course.credits;
  }

  if (foundationCredits < policy.foundation || foundationDepartments.size < 2) evidence.push({
    code: 'FOUNDATION_DEPTH', foundationCredits, required: policy.foundation,
    departments: [...foundationDepartments], requiredDepartments: 2
  });
  if (practiceCredits < policy.practiceCredits) evidence.push({
    code: 'PRACTICE_DEPTH', practiceCredits, required: policy.practiceCredits
  });
  for (const term of semester) if (term.credits > policy.maxCreditsPerTerm) evidence.push({
    code: 'TERM_CREDITS', term: term.term, credits: term.credits, max: policy.maxCreditsPerTerm
  });

  return {
    semester,
    foundationCredits,
    practiceCredits,
    foundations: [...foundationDepartments].map(key => departmentNames[key]),
    evidence,
    passed: evidence.length === 0
  };
}
