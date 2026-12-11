import { capacityChanges } from '../allocation/budget.js';

function placementMap(snapshot) {
  return new Map(snapshot.plan.offerings.map(item => [item.course, item.term]));
}

export function compareEditions(before, after) {
  const earlier = placementMap(before);
  const later = placementMap(after);
  const courses = [...new Set([...earlier.keys(), ...later.keys()])].sort();
  return {
    from: before.plan.edition, to: after.plan.edition,
    entrants: { before: before.plan.entrants, after: after.plan.entrants },
    foundation: { before: before.audit.degree.foundationCredits, after: after.audit.degree.foundationCredits },
    offerings: courses.flatMap(course => {
      const previous = earlier.get(course) ?? null;
      const next = later.get(course) ?? null;
      return previous === next ? [] : [{ course, before: previous, after: next }];
    }),
    resources: capacityChanges(before.audit.capacity, after.audit.capacity),
    portfolios: [before.audit.comparableEditions, after.audit.comparableEditions]
  };
}
