import { number, select } from '../curriculum/input.js';
import { departmentNames } from '../curriculum/catalog.js';
import { resourceAudit } from './budget.js';

const modes = ['all', 'teacher', 'lab'];

function termDemand(audit, term, type) {
  return audit.budgets.filter(row => row.term === term
    && (type === 'all' || row.type === type)).map(row => ({
    id: row.id,
    title: row.title,
    type: row.type,
    limit: row.limit,
    available: row.available,
    reserved: row.protectedHours,
    baselineAvailable: row.notice?.baselineAvailable ?? row.limit - row.protectedHours,
    notice: row.notice ?? null,
    committed: row.hours,
    remaining: row.remaining,
    programCount: new Set(row.uses.flatMap(use => use.members)).size
  }));
}

function roster(programs, courses, term) {
  const departmentFor = new Map(courses.map(course => [course.id, course.department]));
  return programs.flatMap(program => {
    const scheduled = program.offerings.filter(offering => offering.term === term);
    if (!scheduled.length) return [];
    return [{
      id: program.id, title: program.title, edition: program.edition, entrants: program.entrants,
      departments: [...new Set(scheduled.map(item => departmentFor.get(item.course)))].map(id => departmentNames[id])
    }];
  });
}

export function portfolioTerm(programs, catalog, term = 1, type = 'all', notices = []) {
  number(term, '供给学期', 1, 6);
  select(type, modes, '资源类别');
  const audit = resourceAudit(programs, catalog, notices);
  const budgets = termDemand(audit, term, type);
  return {
    term,
    type,
    budgets,
    portfolio: roster(programs, catalog.inDependencyOrder(), term)
  };
}

export function portfolioPool(programs, catalog, term, type, id, notices = []) {
  const summary = portfolioTerm(programs, catalog, term, type, notices);
  const budget = summary.budgets.find(item => item.id === id);
  if (!budget) return undefined;
  const audit = resourceAudit(programs, catalog, notices);
  const key = budget.type === 'teacher' ? 'department' : 'lab';
  const rows = audit.offerings.filter(group => group.term === term && group[key] === id).map(group => ({
    course: group.course, title: group.title, entries: group.entries, sections: group.sections,
    seats: group.seats, hours: key === 'lab' ? group.labHours : group.teachingHours
  }));
  return { term, budget, offerings: rows };
}
