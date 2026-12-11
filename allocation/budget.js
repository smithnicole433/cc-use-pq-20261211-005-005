import { terms, departmentNames } from '../curriculum/catalog.js';

const teachers = [
  ['math', 44, 20],
  ['systems', 50, 22],
  ['design', 43, 13]
];

const laboratories = [
  ['basic', 31, 14, '基础实验室'],
  ['advanced', 30, 10, '综合实验室'],
  ['compute', 35, 12, '计算实验室']
];

export function capacityCalendar() {
  return terms.flatMap(term => [
    ...teachers.map(([id, limit, protectedHours]) => ({
      type: 'teacher', id, title: departmentNames[id], limit, protectedHours, term
    })),
    ...laboratories.map(([id, limit, protectedHours, title]) => ({
      type: 'lab', id, title, limit, protectedHours, term
    }))
  ]);
}

function groupedOfferings(programs, catalog) {
  const groups = new Map();
  for (const program of programs) {
    for (const { course: id, term } of program.offerings) {
      const course = catalog.byId(id);
      const key = [term, id, course.shareable ? 'shared' : program.id].join('/');
      if (!groups.has(key)) {
        groups.set(key, { course, term, entries: [] });
      }
      groups.get(key).entries.push({ program: program.id, entrants: program.entrants });
    }
  }
  return [...groups.values()].map(({ course, term, entries }) => {
    entries.sort((left, right) => left.program.localeCompare(right.program, 'en'));
    const entrants = entries.reduce((total, member) => total + member.entrants, 0);
    const sections = Math.ceil(entrants / course.seats);
    return {
      course: course.id,
      title: course.title,
      term,
      department: course.department,
      lab: course.lab,
      entrants,
      sections,
      seats: sections * course.seats,
      teachingHours: sections * course.teachingHours,
      labHours: sections * course.labHours,
      entries
    };
  }).sort((left, right) => left.term - right.term || left.course.localeCompare(right.course, 'en')
     || left.entries[0].program.localeCompare(right.entries[0].program, 'en'));
}

export function cellKey(type, id, term) {
  return [type, id, term].join('/');
}

export function recordUsage(rows, group, type, id, hours) {
  const budget = rows.get(cellKey(type, id, group.term));
  budget.hours += hours;
  budget.uses.push({
    course: group.course, sections: group.sections, hours,
    members: group.entries.map(entry => entry.program)
  });
}

function noticeIndex(notices) {
  const index = new Map();
  for (const notice of notices ?? []) {
    if (notice && notice.status !== 'released') index.set(cellKey(notice.type, notice.id, notice.term), notice);
  }
  return index;
}

export function resourceAudit(programs, catalog, notices = []) {
  const rooms = new Map(capacityCalendar().map(entry => [
    cellKey(entry.type, entry.id, entry.term), { ...entry, hours: 0, uses: [] }
  ]));
  const activeNotices = noticeIndex(notices);
  const offerings = groupedOfferings(programs, catalog);
  for (const group of offerings) {
    recordUsage(rooms, group, 'teacher', group.department, group.teachingHours);
    if (group.lab) recordUsage(rooms, group, 'lab', group.lab, group.labHours);
  }
  const budgets = [...rooms.values()].map(row => {
    const notice = activeNotices.get(cellKey(row.type, row.id, row.term));
    const baselineAvailable = row.limit - row.protectedHours;
    const available = notice ? notice.cap : baselineAvailable;
    const budget = {
      ...row,
      available,
      remaining: available - row.hours
    };
    if (notice) {
      budget.notice = {
        key: cellKey(row.type, row.id, row.term),
        cap: notice.cap,
        reason: notice.reason,
        revision: notice.revision ?? 1,
        baselineAvailable
      };
    }
    return budget;
  });
  const overbooked = budgets.filter(row => row.remaining < 0).map(row => {
    const issue = {
      code: 'CAPACITY', type: row.type, pool: row.id, term: row.term,
      demand: row.hours, available: row.available, excess: -row.remaining
    };
    if (row.notice) issue.restricted = true;
    return issue;
  });
  return { offerings, budgets, overbooked, passed: overbooked.length === 0 };
}

function demandKey(row) {
  return [row.type, row.id, row.term].join('/');
}

export function capacityChanges(before, after) {
  const previous = new Map(before.budgets.map(row => [demandKey(row), row]));
  return after.budgets.flatMap(row => {
    const prior = previous.get(demandKey(row));
    if (row.hours === prior.hours) return [];
    return [{
      pool: row.title, type: row.type, term: row.term, id: row.id,
      before: prior.hours, after: row.hours, available: row.available,
      remainingBefore: prior.remaining, remainingAfter: row.remaining
    }];
  });
}
