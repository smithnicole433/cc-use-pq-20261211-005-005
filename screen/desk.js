import { button, el, get } from './elements.js';

const directory = document.querySelector('[data-plans]');
const directoryStatus = document.querySelector('[data-directory-status]');
const next = document.querySelector('[data-next]');
const first = document.querySelector('[data-first]');
const selection = document.querySelector('[data-selection]');
const view = document.querySelector('[data-view]');
let pageId = 0;
let requestId = 0;
let current;
let page;
let pending;

const panels = {
  curriculum: ['培养安排', () => import('./views/curriculum.js')],
  allocation: ['资源占用', () => import('./views/allocation.js')],
  review: ['签署发布', () => import('./views/review.js')],
  editions: ['发布历史', () => import('./views/history.js')]
};

function markSelection() {
  for (const item of directory.querySelectorAll('button')) {
    item.setAttribute('aria-current', String(item.dataset.plan === current?.id));
  }
}

async function loadDirectory(after = '') {
  const turn = ++pageId;
  next.disabled = true;
  try {
    const data = await get('/api/plans?' + new URLSearchParams({ after }));
    if (turn !== pageId) return;
    page = data;
    directoryStatus.textContent = data.plans.length
      ? '本页 ' + data.plans.length + ' 个方案' : '没有更多候选';
    directory.replaceChildren(...data.plans.map(plan => {
      const item = el('li');
      const link = button(plan.id, () => selectPlan(plan.id, true));
      link.dataset.plan = plan.id;
      link.append(el('small', plan.title + ' · ' + (plan.edition ? '发布版 ' + plan.edition : '候选')));
      item.append(link);
      return item;
    }));
    markSelection();
    next.hidden = !data.next;
    first.hidden = !after;
  } catch (error) {
    if (turn === pageId) directoryStatus.textContent = error.message;
  } finally {
    if (turn === pageId) next.disabled = false;
  }
}

function state(message, error = false) {
  view.replaceChildren(el('p', message, error ? 'problem' : 'muted'));
}

function renderOverview(plan) {
  const title = el('h2', plan.id + ' · ' + plan.title);
  title.tabIndex = -1;
  const notices = el('div', undefined, 'facts');
  notices.append(
    el('span', '当前候选 v' + plan.version + ' · ' + plan.entrants + ' 人', 'fact'),
    el('span', plan.degreePassed ? '培养条件满足' : '培养问题 ' + plan.degreeIssues + ' 项', 'fact'),
    el('span', plan.capacityPassed ? '资源条件满足' : '资源超额 ' + plan.capacityIssues + ' 项', 'fact'));
  const tabs = el('nav', undefined, 'tabs');
  tabs.setAttribute('aria-label', '方案详情');
  for (const key of Object.keys(panels)) {
    const tab = button(panels[key][0], () => openPanel(key, plan, tab, tabs));
    tab.setAttribute('aria-pressed', 'false');
    tabs.append(tab);
  }
  selection.replaceChildren(title, el('p', '基础 ' + plan.foundationCredits + ' 学分 · 实践 '
    + plan.practiceCredits + ' 学分', 'muted'), notices, tabs);
  return title;
}

async function selectPlan(id, focus = false) {
  const turn = ++requestId;
  current = undefined;
  selection.replaceChildren();
  state('正在读取 ' + id);
  try {
    const plan = await get('/api/plans/' + id);
    if (turn !== requestId) return;
    current = plan;
    const title = renderOverview(plan);
    view.replaceChildren();
    markSelection();
    if (focus) title.focus({ preventScroll: true });
  } catch (error) {
    if (turn === requestId) state(error.message, true);
  }
}

async function submit(turn, record) {
  const fingerprint = JSON.stringify(record);
  const code = pending?.fingerprint === fingerprint
    ? pending.code : 'WEB-' + crypto.randomUUID().replaceAll('-', '').slice(0, 20).toUpperCase();
  pending = { code, fingerprint };
  const result = await get('/api/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...record, request: code })
  });
  if (pending?.code === code) pending = undefined;
  if (turn === requestId) {
    await selectPlan(record.id);
    if (current?.id === record.id && requestId === turn + 1) state(result.published
      ? '已发布版本 ' + result.published : '已保存');
  }
  await loadDirectory();
}

async function openPanel(key, plan, selected, tabs) {
  const turn = ++requestId;
  for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab === selected));
  state('正在读取' + panels[key][0]);
  try {
    const panel = await panels[key][1]();
    if (turn !== requestId) return;
    const path = '/api/plans/' + plan.id + '/';
    const result = await panel.render({
      get: resource => get(path + resource),
      submit: (action, data, version) => submit(turn, { action, data, version, id: plan.id }),
      active: () => turn === requestId
    });
    if (turn === requestId) view.replaceChildren(result);
  } catch (error) {
    if (turn === requestId) state(error.message, true);
  }
}

document.querySelector('[data-new]').addEventListener('click', async () => {
  const turn = ++requestId;
  current = undefined;
  markSelection();
  selection.replaceChildren();
  state('正在打开新建');
  try {
    const panel = await import('./views/curriculum.js');
    if (turn !== requestId) return;
    const catalog = await get('/api/catalog');
    if (turn === requestId) view.replaceChildren(panel.registration(catalog, (id, data) =>
      submit(turn, { action: 'create', data, version: 0, id })));
  } catch (error) {
    if (turn === requestId) state(error.message, true);
  }
});
document.querySelector('[data-supply]').addEventListener('click', async () => {
  const turn = ++requestId;
  current = undefined;
  markSelection();
  selection.replaceChildren();
  state('正在读取生效供给');
  try {
    const panel = await import('./views/supply.js');
    if (turn !== requestId) return;
    const content = await panel.render({ get, active: () => turn === requestId });
    if (turn === requestId) view.replaceChildren(content);
  } catch (error) {
    if (turn === requestId) state(error.message, true);
  }
});
document.querySelector('[data-notices]').addEventListener('click', async () => {
  const turn = ++requestId;
  current = undefined;
  markSelection();
  selection.replaceChildren();
  state('正在读取减容通告');
  try {
    const panel = await import('./views/notices.js');
    if (turn !== requestId) return;
    const content = await panel.render({ get, active: () => turn === requestId, refreshDirectory: () => loadDirectory() });
    if (turn === requestId) view.replaceChildren(content);
  } catch (error) {
    if (turn === requestId) state(error.message, true);
  }
});
next.addEventListener('click', () => loadDirectory(page.next));
first.addEventListener('click', () => loadDirectory());

loadDirectory();
