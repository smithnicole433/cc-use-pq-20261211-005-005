import { PlanError, assertFact, label, number, select } from '../curriculum/input.js';
import { capacityCalendar, cellKey, resourceAudit } from './budget.js';

export const NOTICE_TYPES = ['lab', 'teacher'];

export function noticeKey(type, id, term) {
  return cellKey(type, id, term);
}

export function parseNoticeKey(key) {
  if (typeof key !== 'string') throw new PlanError('NOTICE_KEY', '通告位置编号有误', 422);
  const match = /^(lab|teacher)\/([a-z][a-z0-9-]*)\/([1-6])$/.exec(key);
  if (!match) throw new PlanError('NOTICE_KEY', '通告位置编号有误', 422);
  return { type: match[1], id: match[2], term: Number(match[3]), key };
}

export function poolCatalog() {
  const seen = new Map();
  for (const cell of capacityCalendar()) {
    const poolKey = cell.type + '/' + cell.id;
    if (!seen.has(poolKey)) seen.set(poolKey, { type: cell.type, id: cell.id, title: cell.title });
  }
  return [...seen.values()];
}

export function validateNoticeTarget(type, id, term, cap) {
  select(type, NOTICE_TYPES, '资源类别');
  const poolId = identifierPoolId(id);
  number(term, '通告学期', 1, 6);
  const cell = capacityCalendar().find(item =>
    item.type === type && item.id === poolId && item.term === term);
  assertFact(cell, 'NOTICE_TARGET', '该资源池或学期不在供给日历内');
  number(cap, '压减后上限', 0, 100000);
  const baselineAvailable = cell.limit - cell.protectedHours;
  assertFact(cap < baselineAvailable, 'NOTICE_CAP',
    '压减后上限须为 0（完全停用）或低于原可用量 ' + baselineAvailable + 'h 的正整数',
    { baselineAvailable });
  return { cell, baselineAvailable };
}

function identifierPoolId(id) {
  assertFact(typeof id === 'string' && /^[a-z][a-z0-9-]{1,23}$/.test(id),
    'NOTICE_TARGET', '资源池编号格式有误');
  return id;
}

export function normalizeReason(value) {
  return label(value, '原因说明', 160);
}

export function cellBudget(audit, type, id, term) {
  return audit.budgets.find(row => row.type === type && row.id === id && row.term === term);
}

export function programCellHours(program, catalog, notices, type, id, term) {
  const audit = resourceAudit([program], catalog, notices);
  return cellBudget(audit, type, id, term)?.hours ?? 0;
}

export function restrictedGroups(audit, notice) {
  return audit.offerings
    .filter(group => group.term === notice.term
      && (notice.type === 'lab' ? group.lab === notice.id : group.department === notice.id))
    .map(group => ({
      course: group.course,
      title: group.title,
      sections: group.sections,
      hours: notice.type === 'lab' ? group.labHours : group.teachingHours
    }));
}

/**
 * Published programs that currently place teaching hours in a noticed cell.
 * These are the trapped majors an interlock relief batch must move together.
 */
export function affectedPrograms(portfolio, catalog, notices, notice) {
  const live = resourceAudit(portfolio, catalog, notices);
  const cell = cellBudget(live, notice.type, notice.id, notice.term);
  if (!cell || cell.hours === 0) return [];
  return portfolio
    .filter(program => programCellHours(program, catalog, notices,
      notice.type, notice.id, notice.term) > 0)
    .map(program => {
      const audit = resourceAudit([program], catalog, notices);
      const budget = cellBudget(audit, notice.type, notice.id, notice.term);
      return {
        id: program.id,
        title: program.title,
        edition: program.edition,
        entrants: program.entrants,
        hours: budget.hours,
        groups: restrictedGroups(audit, notice)
      };
    })
    .sort((left, right) => left.id.localeCompare(right.id, 'en'));
}

/**
 * Red line 2a / red line 1: a candidate may never put more hours into any
 * active reduction/outage cell than the edition it currently released there
 * (first-time candidates have a zero baseline and are therefore barred).
 */
export function assertRestrictedGrowth(plan, releasedPlan, catalog, notices) {
  for (const notice of notices ?? []) {
    const before = releasedPlan
      ? programCellHours(releasedPlan, catalog, notices, notice.type, notice.id, notice.term)
      : 0;
    const after = programCellHours(plan, catalog, notices, notice.type, notice.id, notice.term);
    if (after > before) {
      throw new PlanError('RELIEF_RESTRICTED_GROWTH',
        notice.key + ' 减容窗口内不得扩大受限池占用（' + before + 'h → ' + after + 'h）',
        409, { key: notice.key, before, after });
    }
  }
}
