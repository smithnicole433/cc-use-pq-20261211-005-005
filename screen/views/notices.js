import { button, chooser, el, form, input, labeled, listing } from '../elements.js';

const TERM_CHOICES = [1, 2, 3, 4, 5, 6].map(term => [term, '第 ' + term + ' 学期']);
const KIND_CHOICES = [['lab', '实验室'], ['teacher', '教学部']];
const DEFAULT_NOTE = '已核对先修次序、学期学分与替代容量';

function requestCode() {
  return 'WEB-' + crypto.randomUUID().replaceAll('-', '').slice(0, 20).toUpperCase();
}

function issueText(issue, names) {
  const course = names.get(issue.course) ?? issue.course;
  const prior = names.get(issue.prerequisite) ?? issue.prerequisite;
  switch (issue.code) {
    case 'PREREQUISITE_MISSING': return course + ' 缺少先修 ' + prior;
    case 'PREREQUISITE_ORDER':
      return course + ' 不能与先修 ' + prior + ' 同学期或倒置（先修第 ' + issue.prerequisiteTerm
        + ' 学期，本课程第 ' + issue.term + ' 学期）';
    case 'FOUNDATION_DEPTH': return '基础覆盖需至少 10 学分且涉及两个教学部门';
    case 'PRACTICE_DEPTH': return '实践覆盖不足 5 学分';
    case 'TERM_CREDITS': return '第 ' + issue.term + ' 学期 ' + issue.credits + ' 学分，超过上限 ' + issue.max;
    default: return issue.code;
  }
}

function cellLine(cell) {
  return '已占 ' + cell.committed + 'h · 减容上限 ' + cell.cap + 'h · 余量 ' + cell.remaining + 'h';
}

export async function render(context) {
  const pane = el('section', undefined, 'pane notices-pane');
  pane.append(
    el('h2', '减容通告'),
    el('p', '资源协调员可登记或解除实验室、教学部在指定学期的停用（上限 0）或部分减容窗口；通告生效后，/api/portfolio 立即按压减上限呈现赤字，旧签署依据同步失效。', 'muted'),
    el('h3', '登记减容 / 停用窗口')
  );
  const formHost = el('div');
  const listHost = el('div');
  const reliefHost = el('div');
  pane.append(formHost, listHost, reliefHost);

  let directory = { pools: [], notices: [] };
  let catalogNames = new Map();
  let overview = null;
  let noticeMessage = '';
  let noticeError = false;
  let moveMessage = '';
  let moveError = false;
  let commitMessage = '';
  let commitError = false;
  let committing = false;
  const noteValues = new Map();
  let kindSelect;
  let poolSelect;
  let termSelect;
  let poolHint;

  async function post(path, body) {
    return context.get(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  function poolTitle(type, id) {
    return directory.pools.find(pool => pool.type === type && pool.id === id)?.title ?? id;
  }

  function syncPools() {
    if (!kindSelect || !poolSelect) return;
    const pools = directory.pools.filter(item => item.type === kindSelect.value);
    const previous = poolSelect.value;
    poolSelect.replaceChildren(...pools.map(item => {
      const option = el('option', item.title);
      option.value = item.id;
      return option;
    }));
    poolSelect.value = pools.some(item => item.id === previous) ? previous : (pools[0]?.id ?? '');
    if (poolHint) {
      poolHint.textContent = '上限 0 即完全停用；正整数必须低于' + poolTitle(kindSelect.value, poolSelect.value)
        + '第 ' + (termSelect?.value ?? '4') + ' 学期的原可用量。';
    }
  }

  function renderRegisterForm() {
    kindSelect = chooser('kind', KIND_CHOICES, 'lab');
    poolSelect = chooser('pool', [], '');
    termSelect = chooser('term', TERM_CHOICES, 4);
    const cap = input('cap', 'number', '0');
    cap.min = '0';
    cap.max = '100000';
    const reason = input('reason', 'text');
    reason.maxLength = 160;
    poolHint = el('p', '上限 0 即完全停用；正整数必须低于该资源池指定学期的原可用量。', 'muted');
    kindSelect.addEventListener('change', syncPools);
    termSelect.addEventListener('change', syncPools);
    formHost.replaceChildren(form('登记通告', [
      labeled('资源类别', kindSelect),
      labeled('资源池', poolSelect),
      labeled('通告学期', termSelect),
      labeled('压减后上限（学时）', cap),
      labeled('原因说明', reason),
      poolHint
    ], async data => {
      await post('/api/notices', {
        request: requestCode(),
        action: 'register',
        type: data.get('kind'),
        id: data.get('pool'),
        term: Number(data.get('term')),
        cap: Number(data.get('cap')),
        reason: data.get('reason')
      });
      noticeError = false;
      noticeMessage = '通告已生效：' + poolTitle(data.get('kind'), data.get('pool'))
        + ' 第 ' + data.get('term') + ' 学期上限 ' + data.get('cap') + 'h，赤字与签署依据已刷新。';
      moveMessage = '';
      commitMessage = '';
      await reloadAll();
    }));
    syncPools();
  }

  function renderNotices() {
    const host = el('div');
    host.append(el('h3', '通告窗口'));
    if (noticeMessage) host.append(el('p', noticeMessage, noticeError ? 'problem' : 'good', ));
    const list = el('ul', undefined, 'records notice-records');
    if (!directory.notices.length) {
      list.append(el('li', '暂无通告，使用上方表单登记。', 'muted'));
    }
    for (const notice of directory.notices) {
      const card = el('li', undefined, 'notice-card');
      const head = el('div', undefined, 'notice-head');
      head.append(el('strong', notice.title + ' · 第 ' + notice.term + ' 学期'));
      head.append(el('span', notice.status === 'active'
        ? (notice.cap === 0 ? '完全停用 · 上限 0h' : '部分减容 · 上限 ' + notice.cap + 'h')
        : '已解除', notice.status === 'active' ? 'notice-badge' : 'muted'));
      card.append(head, el('p', notice.reason, 'muted'));
      if (notice.status === 'active' && notice.cell) {
        card.append(el('p', cellLine(notice.cell), notice.cell.remaining < 0 ? 'problem' : 'muted'));
        const release = button('解除通告', () => releaseNotice(notice));
        release.dataset.release = notice.key;
        card.append(release);
      }
      list.append(card);
    }
    host.append(list);
    listHost.replaceChildren(host);
  }

  async function releaseNotice(notice) {
    try {
      await post('/api/notices', { request: requestCode(), action: 'release', noticeKey: notice.key });
      noticeError = false;
      noticeMessage = notice.title + ' 第 ' + notice.term + ' 学期通告已解除，供给恢复原上限。';
      await reloadAll();
    } catch (error) {
      noticeError = true;
      noticeMessage = '解除失败：' + error.message;
      renderNotices();
    }
  }

  function renderCard(card) {
    const cardEl = el('div', undefined, 'relief-card');
    cardEl.dataset.plan = card.id;
    cardEl.append(el('h4', card.id + ' · ' + card.title
      + '（发布版 ' + card.edition + ' · 候选 v' + card.version + ' · ' + card.entrants + ' 人）'));
    cardEl.append(el('p', '发布版在受限池占用 ' + card.hours + 'h（当前赤字来源）：'
      + card.groups.map(group => group.title + ' ' + group.hours + 'h / ' + group.sections + ' 班').join('、'), 'muted'));
    if (card.degree.passed) {
      cardEl.append(el('p', '培养检查通过：先修次序与学期 12 学分上限均合规（基础 '
        + card.degree.foundationCredits + ' 学分 · 实践 ' + card.degree.practiceCredits + ' 学分）', 'good'));
    } else {
      cardEl.append(el('p', '培养检查未通过，调整方案不能签发：', 'problem'));
      const issues = listing(card.degree.evidence.map(issue => issueText(issue, catalogNames)));
      issues.classList.add('problem');
      cardEl.append(issues);
    }
    cardEl.append(el('p', '候选挪课（按当前候选排期，仅列仍在受限学期的核心课）：', 'muted'));
    for (const group of card.draftGroups ?? []) {
      const row = el('div', undefined, 'term-row move-row');
      row.dataset.plan = card.id;
      row.dataset.course = group.course;
      row.append(el('span', group.title + '（' + group.course + '）· 第 ' + overview.notice.term
        + ' 学期 · ' + group.hours + 'h'));
      const target = chooser('move-term', TERM_CHOICES, overview.notice.term);
      target.dataset.moveTerm = '1';
      target.setAttribute('aria-label', group.title + ' 调整到的学期');
      const apply = button('调整学期', () => applyMove(card, group.course, target, apply));
      row.append(labeled('移至学期', target), apply);
      cardEl.append(row);
    }
    if (!(card.draftGroups ?? []).length) {
      cardEl.append(el('p', '候选已把受限学期课程全部移出，请以协同试算确认替代容量。', 'good'));
    }
    const note = input('sign-note', 'text', noteValues.get(card.id) ?? DEFAULT_NOTE);
    note.maxLength = 160;
    note.dataset.signNote = card.id;
    note.addEventListener('input', () => noteValues.set(card.id, note.value));
    cardEl.append(labeled('签署与发布说明', note));
    return cardEl;
  }

  function renderProjection() {
    const box = el('div', undefined, 'relief-projection');
    box.append(el('h4', '协同试算（按各专业当前候选调整后的目标组合）'));
    if (overview.projection.passed) {
      box.append(el('p', '试算通过：两个专业签发新版后，减容池与所有替代学期资源池均不超上限。', 'good'));
    } else {
      box.append(el('p', '试算仍有超额，需继续调整：', 'problem'));
      const issues = listing(overview.projection.overbooked.map(item =>
        poolTitle(item.type, item.pool) + ' · 第 ' + item.term + ' 学期 · 需求 ' + item.demand
        + 'h · 上限 ' + item.available + 'h · 超额 ' + item.excess + 'h'
        + (item.restricted ? '（减容池残留，互锁尚未解开）' : '（替代池被挤爆）')));
      issues.classList.add('problem');
      box.append(issues);
    }
    return box;
  }

  function renderRelief() {
    reliefHost.replaceChildren();
    if (!overview) {
      reliefHost.append(el('p', '暂无生效通告；登记减容或停用窗口后，此处显示赤字与多专业疏解工作台。', 'muted'));
      return;
    }
    const panel = el('div', undefined, 'relief-panel');
    panel.append(el('h3', '多受困方案疏解工作台'));
    panel.append(el('p', overview.notice.title + ' · 第 ' + overview.notice.term + ' 学期 · ' + cellLine(overview.cell),
      overview.cell.remaining < 0 ? 'problem' : 'muted'));
    if (moveMessage) panel.append(el('p', moveMessage, moveError ? 'problem' : 'good', ));
    if (commitMessage) panel.append(el('p', commitMessage, commitError ? 'problem' : 'good', ));

    if (!overview.affected.length) {
      const done = el('p', '受影响专业均已签发新版：该减容池赤字已消解，历史快照与差异已冻结，可到「生效供给」核对结果。', 'good relief-done');
      done.dataset.reliefDone = '1';
      panel.append(done);
      reliefHost.append(panel);
      return;
    }

    const cards = el('div', undefined, 'relief-cards');
    for (const card of overview.affected) cards.append(renderCard(card));
    panel.append(cards, renderProjection());

    const ready = overview.affected.length > 0
      && overview.affected.every(card => card.degree.passed)
      && overview.projection.passed;
    const commitBox = el('div', undefined, 'relief-commit');
    const commitButton = button('签发疏解新版（' + overview.affected.length + ' 个专业）', commit);
    commitButton.dataset.commit = '1';
    commitButton.disabled = !ready;
    commitBox.append(commitButton);
    if (!ready) {
      commitBox.append(el('p', '须使每个受影响专业的挪课通过培养检查，且协同试算无任何超额后，才能原子签发。', 'muted'));
    }
    panel.append(commitBox);
    reliefHost.append(panel);
  }

  async function applyMove(card, course, targetSelect, applyButton) {
    const targetTerm = Number(targetSelect.value);
    applyButton.disabled = true;
    moveError = false;
    moveMessage = '正在保存 ' + card.id + ' 的挪课调整…';
    renderRelief();
    try {
      const draft = card.draft;
      const offerings = draft.offerings.map(item =>
        item.course === course ? { ...item, term: targetTerm } : item);
      await post('/api/actions', {
        request: requestCode(), action: 'revise', version: draft.version, id: card.id,
        data: { title: draft.title, entrants: draft.entrants, offerings }
      });
      moveMessage = card.id + ' · ' + course + ' 已调整到第 ' + targetTerm + ' 学期，已重新试算。';
      await reloadAll();
    } catch (error) {
      moveError = true;
      moveMessage = card.id + ' · ' + course + ' 调整失败：' + error.message;
      renderRelief();
    }
  }

  async function commit() {
    if (committing) return;
    committing = true;
    commitError = false;
    commitMessage = '正在在同一事务内签署并签发各专业疏解新版…';
    renderRelief();
    try {
      const items = overview.affected.map(card => {
        const noteNode = reliefHost.querySelector('[data-sign-note="' + card.id + '"]');
        return { id: card.id, version: card.version, note: noteNode?.value?.trim() || DEFAULT_NOTE };
      });
      const result = await post('/api/relief', { request: requestCode(), noticeKey: overview.key, items });
      commitMessage = '疏解发布完成：' + result.results.map(item => item.id + ' 已发布版本 ' + item.published).join('、');
      await reloadAll();
      await context.refreshDirectory?.();
    } catch (error) {
      commitError = true;
      commitMessage = '签发被拦截：' + error.message;
      renderRelief();
    } finally {
      committing = false;
    }
  }

  async function reloadAll() {
    directory = await context.get('/api/notices');
    syncPools();
    if (!catalogNames.size) {
      catalogNames = new Map((await context.get('/api/catalog')).map(course => [course.id, course.title]));
    }
    renderNotices();
    const active = directory.notices.find(notice => notice.status === 'active');
    overview = active ? await context.get('/api/relief?' + new URLSearchParams({ noticeKey: active.key })) : null;
    renderRelief();
  }

  renderRegisterForm();
  await reloadAll();
  return pane;
}
