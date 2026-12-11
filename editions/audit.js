import { createHash } from 'node:crypto';
import { degreeAudit } from '../curriculum/program.js';
import { capacityChanges, resourceAudit } from '../allocation/budget.js';

export function supplyBasis(notices = []) {
  return notices.map(notice => [notice.type, notice.id, notice.term, notice.cap])
    .sort((left, right) => left[0].localeCompare(right[0], 'en')
      || left[1].localeCompare(right[1], 'en') || left[2] - right[2]);
}

export function inputFingerprint(plan, portfolio, notices = []) {
  return createHash('sha256').update(JSON.stringify({
    plan: [plan.id, plan.version],
    portfolio: portfolio.map(record => [record.id, record.edition]),
    notices: supplyBasis(notices)
  })).digest('hex');
}

export function auditCandidate(plan, portfolio, catalog, notices = []) {
  const unchanged = portfolio.filter(other => other.id !== plan.id);
  const degree = degreeAudit(plan, catalog);
  const baseline = resourceAudit(portfolio, catalog, notices);
  const capacity = resourceAudit([...unchanged, plan], catalog, notices);
  return {
    fingerprint: inputFingerprint(plan, portfolio, notices),
    degree,
    capacity,
    changes: capacityChanges(baseline, capacity),
    comparableEditions: portfolio.map(item => ({ program: item.id, edition: item.edition, entrants: item.entrants }))
  };
}

export function relevantSignatures(signatures, fingerprint) {
  return ['degree', 'capacity'].map(key => {
    const signature = signatures[key];
    return {
      key,
      recorded: signature ?? null,
      valid: Boolean(signature && signature.fingerprint === fingerprint)
    };
  });
}
