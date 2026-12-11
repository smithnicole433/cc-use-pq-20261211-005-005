import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { buildCatalog } from '../curriculum/catalog.js';
import { assertFact, fields, identifier, label, lookup, number, select, conflict } from '../curriculum/input.js';
import { degreeAudit, normalizeProgram } from '../curriculum/program.js';
import { auditCandidate, relevantSignatures } from './audit.js';
import { compareEditions } from './compare.js';
import { portfolioPool, portfolioTerm } from '../allocation/portfolio.js';
import { resourceAudit } from '../allocation/budget.js';
import {
  affectedPrograms, assertRestrictedGrowth, normalizeReason, parseNoticeKey,
  poolCatalog, programCellHours, restrictedGroups, validateNoticeTarget
} from '../allocation/relief.js';

const schema = `
  PRAGMA foreign_keys=ON;
  PRAGMA busy_timeout=4000;
  PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS plans (
    id TEXT PRIMARY KEY, version INTEGER NOT NULL, release INTEGER NOT NULL, draft TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS editions (
    id TEXT NOT NULL REFERENCES plans(id), edition INTEGER NOT NULL, snapshot TEXT NOT NULL,
    PRIMARY KEY(id,edition)
  );
  CREATE TABLE IF NOT EXISTS actions (
    request TEXT PRIMARY KEY, digest TEXT NOT NULL, id TEXT NOT NULL REFERENCES plans(id),
    stamp TEXT NOT NULL, action TEXT NOT NULL, result TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS plan_actions ON actions(id, stamp);
  CREATE TABLE IF NOT EXISTS notices (
    key TEXT PRIMARY KEY, type TEXT NOT NULL, id TEXT NOT NULL, term INTEGER NOT NULL,
    cap INTEGER NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL, revision INTEGER NOT NULL,
    stamp TEXT NOT NULL, created TEXT NOT NULL, release_stamp TEXT
  );
  CREATE TABLE IF NOT EXISTS notice_requests (
    request TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL, stamp TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS relief_requests (
    request TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL, stamp TEXT NOT NULL
  );
`;

const actionNames = ['create', 'revise', 'sign', 'publish'];

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right, 'en'))
      .map(([key, data]) => [key, sortKeys(data)]));
  }
  return value;
}

function commandDigest(input) {
  return createHash('sha256').update(JSON.stringify(sortKeys(input))).digest('hex');
}

function brief({ id, version, edition, title, entrants, offerings, signatures }) {
  return { id, version, edition, title, entrants, courseCount: offerings.length, signed: Object.keys(signatures).length };
}

export class Store {
  constructor(path, clock = () => new Date()) {
    this.db = new DatabaseSync(path);
    this.db.exec(schema);
    this.clock = clock;
    this.catalog = buildCatalog();
  }

  close() {
    this.db.close();
  }

  raw(id) {
    const row = this.db.prepare('SELECT draft FROM plans WHERE id=?').get(id);
    return row ? JSON.parse(row.draft) : undefined;
  }

  plan(id) {
    return lookup(this.raw(identifier(id, '方案编号')), '培养方案');
  }

  portfolio() {
    return this.db.prepare(`
      SELECT e.snapshot FROM plans p JOIN editions e ON e.id=p.id AND e.edition=p.release
      ORDER BY p.id
    `).all().map(row => JSON.parse(row.snapshot).plan);
  }

  noticeFromRow(row) {
    return {
      key: row.key, type: row.type, id: row.id, term: row.term, cap: row.cap,
      reason: row.reason, status: row.status, revision: row.revision,
      stamp: row.stamp, created: row.created, releaseStamp: row.release_stamp ?? null
    };
  }

  poolTitleMap() {
    if (!this.poolTitles) {
      this.poolTitles = new Map(poolCatalog().map(pool => [pool.type + '/' + pool.id, pool.title]));
    }
    return this.poolTitles;
  }

  decorateNotice(notice) {
    return { ...notice, title: this.poolTitleMap().get(notice.type + '/' + notice.id) ?? notice.id };
  }

  activeNotices() {
    return this.db.prepare("SELECT * FROM notices WHERE status='active' ORDER BY key")
      .all().map(row => this.noticeFromRow(row));
  }

  noticeCellView(notice, audit = resourceAudit(this.portfolio(), this.catalog, this.activeNotices())) {
    const row = audit.budgets.find(b => b.type === notice.type && b.id === notice.id && b.term === notice.term);
    if (!row) return null;
    return {
      limit: row.limit, reserved: row.protectedHours, committed: row.hours,
      baselineAvailable: row.notice?.baselineAvailable ?? row.limit - row.protectedHours,
      cap: notice.cap, available: row.available, remaining: row.remaining,
      deficit: Math.max(0, -row.remaining)
    };
  }

  noticeList() {
    const notices = this.db.prepare('SELECT * FROM notices ORDER BY created, key').all()
      .map(row => this.noticeFromRow(row));
    const active = notices.filter(notice => notice.status === 'active');
    const audit = resourceAudit(this.portfolio(), this.catalog, active);
    return {
      pools: poolCatalog(),
      notices: notices.map(notice => ({
        ...this.decorateNotice(notice),
        cell: notice.status === 'active' ? this.noticeCellView(notice, audit) : null
      }))
    };
  }

  noticeCommand(input) {
    const request = identifier(input.request, '请求编号');
    const action = select(input.action, ['register', 'release'], '通告操作');
    const fingerprint = commandDigest(input);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous = this.db.prepare('SELECT digest,result FROM notice_requests WHERE request=?').get(request);
      if (previous) {
        conflict(previous.digest === fingerprint, 'REQUEST_USED', '请求编号已用于其他操作');
        this.db.exec('COMMIT');
        return { ...JSON.parse(previous.result), replayed: true };
      }
      const stamp = this.clock().toISOString();
      let notice;
      if (action === 'release') {
        const parsed = parseNoticeKey(input.noticeKey);
        const row = this.db.prepare('SELECT * FROM notices WHERE key=?').get(parsed.key);
        lookup(row, '减容通告');
        conflict(row.status === 'active', 'NOTICE_RELEASED', '该减容窗口已经解除');
        this.db.prepare("UPDATE notices SET status='released', release_stamp=? WHERE key=?")
          .run(stamp, parsed.key);
        notice = this.noticeFromRow(this.db.prepare('SELECT * FROM notices WHERE key=?').get(parsed.key));
      } else {
        const cap = input.cap;
        const { cell, baselineAvailable } = validateNoticeTarget(input.type, input.id, input.term, cap);
        const reason = normalizeReason(input.reason);
        const key = [input.type, input.id, input.term].join('/');
        const existing = this.db.prepare('SELECT * FROM notices WHERE key=?').get(key);
        if (existing) {
          const revision = existing.revision + 1;
          this.db.prepare(`
            UPDATE notices SET cap=?, reason=?, status='active', revision=?, stamp=?, release_stamp=NULL
            WHERE key=?
          `).run(cap, reason, revision, stamp, key);
        } else {
          this.db.prepare(`
            INSERT INTO notices(key,type,id,term,cap,reason,status,revision,stamp,created,release_stamp)
            VALUES(?,?,?,?,?,?,'active',1,?,?,NULL)
          `).run(key, input.type, cell.id, input.term, cap, reason, stamp, stamp);
        }
        notice = this.noticeFromRow(this.db.prepare('SELECT * FROM notices WHERE key=?').get(key));
        notice.baselineAvailable = baselineAvailable;
      }
      const result = { notice: this.noticeList().notices.find(item => item.key === notice.key) };
      this.db.prepare('INSERT INTO notice_requests(request,digest,result,stamp) VALUES(?,?,?,?)')
        .run(request, fingerprint, JSON.stringify(result), stamp);
      this.db.exec('COMMIT');
      return { ...result, replayed: false };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  reliefOverview(key) {
    const parsed = parseNoticeKey(key);
    const row = this.db.prepare('SELECT * FROM notices WHERE key=?').get(parsed.key);
    lookup(row, '减容通告');
    conflict(row.status === 'active', 'NOTICE_RELEASED', '该减容窗口已解除，无需疏解');
    const notice = this.decorateNotice(this.noticeFromRow(row));
    const notices = this.activeNotices();
    const portfolio = this.portfolio();
    const live = resourceAudit(portfolio, this.catalog, notices);
    const cellRow = live.budgets.find(b => b.type === notice.type && b.id === notice.id && b.term === notice.term);
    const cell = cellRow ? {
      limit: cellRow.limit, reserved: cellRow.protectedHours, committed: cellRow.hours,
      baselineAvailable: cellRow.notice?.baselineAvailable ?? cellRow.limit - cellRow.protectedHours,
      cap: notice.cap, available: cellRow.available, remaining: cellRow.remaining,
      deficit: Math.max(0, -cellRow.remaining)
    } : null;
    const affected = affectedPrograms(portfolio, this.catalog, notices, notice).map(item => {
      const draft = this.raw(item.id);
      const degree = degreeAudit(draft, this.catalog);
      const draftAudit = resourceAudit([draft], this.catalog, notices);
      return {
        ...item,
        version: draft.version,
        draft: { version: draft.version, title: draft.title, entrants: draft.entrants, offerings: draft.offerings },
        draftGroups: restrictedGroups(draftAudit, notice),
        degree: {
          passed: degree.passed, evidence: degree.evidence,
          foundationCredits: degree.foundationCredits, practiceCredits: degree.practiceCredits
        }
      };
    });
    const affectedIds = new Set(affected.map(item => item.id));
    const targetPrograms = portfolio.map(program => affectedIds.has(program.id) ? this.raw(program.id) : program);
    const projection = resourceAudit(targetPrograms, this.catalog, notices);
    return {
      key: notice.key,
      notice,
      cell,
      affected,
      projection: { passed: projection.passed, overbooked: projection.overbooked }
    };
  }

  reliefCommit(input) {
    fields(input, ['request', 'noticeKey', 'items'], '疏解发布');
    const request = identifier(input.request, '请求编号');
    const parsed = parseNoticeKey(input.noticeKey);
    assertFact(Array.isArray(input.items) && input.items.length >= 1 && input.items.length <= 8,
      'RELIEF_ITEMS', '疏解专业须为 1 至 8 个');
    const fingerprint = commandDigest(input);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous = this.db.prepare('SELECT digest,result FROM relief_requests WHERE request=?').get(request);
      if (previous) {
        conflict(previous.digest === fingerprint, 'REQUEST_USED', '请求编号已用于其他操作');
        this.db.exec('COMMIT');
        return { ...JSON.parse(previous.result), replayed: true };
      }
      const noticeRow = this.db.prepare('SELECT * FROM notices WHERE key=?').get(parsed.key);
      lookup(noticeRow, '减容通告');
      conflict(noticeRow.status === 'active', 'NOTICE_RELEASED', '该减容窗口已解除');
      const notice = this.noticeFromRow(noticeRow);
      const notices = this.activeNotices();
      const portfolio = this.portfolio();
      const releasedById = new Map(portfolio.map(program => [program.id, program]));

      const items = input.items.map(raw => {
        fields(raw, ['id', 'version', 'note'], '疏解项');
        const id = identifier(raw.id, '方案编号');
        number(raw.version, '候选版次', 0, Number.MAX_SAFE_INTEGER);
        const note = label(raw.note, '签署与发布说明', 160);
        const plan = this.raw(id);
        lookup(plan, '培养方案');
        conflict(plan.version === raw.version, 'STALE_PLAN', '候选版本已变更，请刷新疏解试算后再签发',
          { id, version: plan.version });
        conflict(releasedById.has(id), 'NOT_PUBLISHED', '疏解发布仅适用于已发布专业', { id });
        const degree = degreeAudit(plan, this.catalog);
        conflict(degree.passed, 'DEGREE_FAILED', '挪课后先修次序或学期学分未通过',
          { id, evidence: degree.evidence });
        assertRestrictedGrowth(plan, releasedById.get(id), this.catalog, notices);
        return { id, plan, note };
      });

      const targetPrograms = portfolio.map(program => {
        const item = items.find(candidate => candidate.id === program.id);
        return item ? { ...item.plan, id: program.id, edition: program.edition + 1 } : program;
      });
      const targetAudit = resourceAudit(targetPrograms, this.catalog, notices);
      conflict(targetAudit.passed, 'RELIEF_CAPACITY', '协同疏解目标组合仍有资源超额，需继续调整排期',
        { overbooked: targetAudit.overbooked });

      const stamp = this.clock().toISOString();
      const results = [];
      for (const item of items) {
        const { id, plan, note } = item;
        const audit = auditCandidate(plan, targetPrograms, this.catalog, notices);
        const signature = key => ({ key, note, stamp, fingerprint: audit.fingerprint });
        const signatures = { degree: signature('degree'), capacity: signature('capacity') };
        const current = { ...plan, version: plan.version + 1, edition: plan.edition + 1, signatures: {} };
        const published = {
          plan: { ...current, signatures }, audit, note, stamp,
          relief: { noticeKey: notice.key }
        };
        this.save(current);
        this.db.prepare('INSERT INTO editions(id,edition,snapshot) VALUES(?,?,?)')
          .run(id, current.edition, JSON.stringify(published));
        const briefResult = brief(current);
        this.db.prepare(`
          INSERT INTO actions(request,digest,id,stamp,action,result) VALUES(?,?,?,?,?,?)
        `).run(request + '#' + id, fingerprint, id, stamp, 'relief',
          JSON.stringify({ plan: briefResult, published: current.edition, stamp }));
        results.push({ id, version: current.version, published: current.edition });
      }
      const result = { request, noticeKey: notice.key, results };
      this.db.prepare('INSERT INTO relief_requests(request,digest,result,stamp) VALUES(?,?,?,?)')
        .run(request, fingerprint, JSON.stringify(result), stamp);
      this.db.exec('COMMIT');
      return { ...result, replayed: false };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  publishedTerm(term, type) {
    return portfolioTerm(this.portfolio(), this.catalog, term, type, this.activeNotices());
  }

  publishedPool(term, type, rawId) {
    const id = select(rawId, ['math', 'systems', 'design', 'basic', 'advanced', 'compute'], '资源编号');
    return lookup(portfolioPool(this.portfolio(), this.catalog, term, type, id, this.activeNotices()), '该资源池');
  }

  save(plan) {
    this.db.prepare(`
      INSERT INTO plans(id,version,release,draft) VALUES (?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET version=excluded.version,release=excluded.release,draft=excluded.draft
    `).run(plan.id, plan.version, plan.edition, JSON.stringify(plan));
  }

  candidates({ after = '', limit = 10 } = {}) {
    if (after) identifier(after, '页码位置');
    number(limit, '每页数量', 1, 24);
    const rows = this.db.prepare('SELECT draft FROM plans WHERE id>? ORDER BY id LIMIT ?').all(after, limit + 1);
    const plans = rows.slice(0, limit).map(row => brief(JSON.parse(row.draft)));
    return { plans, next: rows.length > limit ? plans.at(-1).id : null };
  }

  overview(id) {
    const plan = this.plan(id);
    const audit = auditCandidate(plan, this.portfolio(), this.catalog, this.activeNotices());
    return {
      ...brief(plan),
      degreePassed: audit.degree.passed,
      capacityPassed: audit.capacity.passed,
      foundationCredits: audit.degree.foundationCredits,
      practiceCredits: audit.degree.practiceCredits,
      degreeIssues: audit.degree.evidence.length,
      capacityIssues: audit.capacity.overbooked.length,
      signatures: relevantSignatures(plan.signatures, audit.fingerprint)
    };
  }

  curriculum(id) {
    const plan = this.plan(id);
    const degree = degreeAudit(plan, this.catalog);
    return {
      version: plan.version, plan: { title: plan.title, entrants: plan.entrants, offerings: plan.offerings },
      catalog: this.catalog.inDependencyOrder().map(course => ({ id: course.id, title: course.title })),
      ...degree
    };
  }

  allocation(id) {
    const plan = this.plan(id);
    const audit = auditCandidate(plan, this.portfolio(), this.catalog, this.activeNotices());
    return { version: plan.version, ...audit.capacity, changes: audit.changes,
      compared: audit.comparableEditions };
  }

  history(id) {
    this.plan(id);
    return this.db.prepare('SELECT edition,snapshot FROM editions WHERE id=? ORDER BY edition DESC').all(id)
      .map(row => {
        const { plan, stamp, audit } = JSON.parse(row.snapshot);
        return { edition: row.edition, title: plan.title, entrants: plan.entrants, stamp,
          foundationCredits: audit.degree.foundationCredits, practiceCredits: audit.degree.practiceCredits };
      });
  }

  edition(id, edition) {
    this.plan(id);
    number(edition, '发布版号', 1, Number.MAX_SAFE_INTEGER);
    const row = this.db.prepare('SELECT snapshot FROM editions WHERE id=? AND edition=?').get(id, edition);
    return JSON.parse(lookup(row, '发布版').snapshot);
  }

  activity(id, before = Number.MAX_SAFE_INTEGER) {
    this.plan(id);
    number(before, '操作记录截点', 1, Number.MAX_SAFE_INTEGER);
    const rows = this.db.prepare(`
      SELECT rowid AS sequence,action,stamp,result FROM actions WHERE id=? AND rowid<?
      ORDER BY rowid DESC LIMIT 13
    `).all(id, before);
    const events = rows.slice(0, 12).map(row => {
      const result = JSON.parse(row.result);
      return { number: row.sequence, action: row.action, stamp: row.stamp,
        version: result.plan.version, publication: result.published };
    });
    return { events, before: rows.length > 12 ? events.at(-1).number : null };
  }

  difference(id, before, after) {
    return compareEditions(this.edition(id, before), this.edition(id, after));
  }

  execute(input) {
    fields(input, ['id', 'request', 'version', 'action', 'data'], '操作');
    const id = identifier(input.id, '方案编号');
    const request = identifier(input.request, '请求编号');
    number(input.version, '候选版次', 0, Number.MAX_SAFE_INTEGER);
    select(input.action, actionNames, '操作类型');
    const fingerprint = commandDigest(input);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous = this.db.prepare('SELECT digest,result FROM actions WHERE request=?').get(request);
      if (previous) {
        conflict(previous.digest === fingerprint, 'REQUEST_USED', '请求编号已用于其他操作');
        this.db.exec('COMMIT');
        return { ...JSON.parse(previous.result), replayed: true };
      }
      const plan = this.raw(id);
      if (input.action === 'create') {
        conflict(!plan && input.version === 0, 'DUPLICATE_PLAN', '同名方案已经存在或初始版次有误');
      } else {
        lookup(plan, '培养方案');
        conflict(plan.version === input.version, 'STALE_PLAN', '候选版本已变更，请读取最新版',
          { version: plan.version });
      }

      const stamp = this.clock().toISOString();
      const { current, published } = this.apply(plan, input, stamp);
      this.save(current);
      if (published) {
        this.db.prepare('INSERT INTO editions(id,edition,snapshot) VALUES(?,?,?)')
          .run(id, published.plan.edition, JSON.stringify(published));
      }
      const result = { plan: brief(current), published: published?.plan.edition ?? null, stamp };
      this.db.prepare('INSERT INTO actions(request,digest,id,stamp,action,result) VALUES(?,?,?,?,?,?)')
        .run(request, fingerprint, id, stamp, input.action, JSON.stringify(result));
      this.db.exec('COMMIT');
      return { ...result, replayed: false };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  apply(plan, input, stamp) {
    const notices = this.activeNotices();
    if (input.action === 'create' || input.action === 'revise') {
      return { current: { ...normalizeProgram(input.data, this.catalog), id: input.id,
        version: (plan?.version ?? 0) + 1, edition: plan?.edition ?? 0, signatures: {} } };
    }
    const portfolio = this.portfolio();
    const audit = auditCandidate(plan, portfolio, this.catalog, notices);
    if (input.action === 'sign') {
      fields(input.data, ['key', 'note', 'fingerprint'], '签署');
      const key = select(input.data.key, ['degree', 'capacity'], '论证岗位');
      const note = label(input.data.note, '审阅意见', 160);
      conflict(audit[key].passed, 'AUDIT_FAILED', '论证有未解决事项', { key });
      conflict(input.data.fingerprint === audit.fingerprint, 'STALE_AUDIT', '论证依据已变更，请重新阅读');
      if (key === 'capacity') {
        assertRestrictedGrowth(plan, portfolio.find(item => item.id === plan.id), this.catalog, notices);
      }
      return { current: { ...plan, signatures: { ...plan.signatures,
        [key]: { key, note, stamp, fingerprint: audit.fingerprint } } } };
    }

    fields(input.data, ['note'], '发布');
    const note = label(input.data.note, '发布说明', 160);
    conflict(audit.degree.passed && audit.capacity.passed, 'AUDIT_FAILED', '先修与资源检查须全部通过',
      { degree: audit.degree.evidence, capacity: audit.capacity.overbooked });
    conflict(relevantSignatures(plan.signatures, audit.fingerprint).every(item => item.valid),
      'SIGNATURE_REQUIRED', '需要当前候选与有效供给下的两项签署');
    assertRestrictedGrowth(plan, portfolio.find(item => item.id === plan.id), this.catalog, notices);
    const current = { ...plan, version: plan.version + 1, edition: plan.edition + 1, signatures: {} };
    const published = { plan: { ...current, signatures: plan.signatures }, audit, note, stamp };
    return { current, published };
  }

  review(id) {
    const plan = this.plan(id);
    const notices = this.activeNotices();
    const { fingerprint, degree, capacity } = auditCandidate(plan, this.portfolio(), this.catalog, notices);
    const portfolio = this.portfolio();
    const released = portfolio.find(item => item.id === plan.id);
    const restricted = notices.map(notice => {
      const before = released ? programCellHours(released, this.catalog, notices,
        notice.type, notice.id, notice.term) : 0;
      const after = programCellHours(plan, this.catalog, notices,
        notice.type, notice.id, notice.term);
      return { key: notice.key, cap: notice.cap, beforeHours: before, draftHours: after, grows: after > before };
    });
    return {
      version: plan.version, fingerprint,
      degree: { passed: degree.passed, evidence: degree.evidence },
      capacity: { passed: capacity.passed, evidence: capacity.overbooked },
      signatures: relevantSignatures(plan.signatures, fingerprint),
      restricted
    };
  }
}
