import { button, chooser, el, labeled, listing } from '../elements.js';

function renderEdition(snapshot) {
  const { plan, note, stamp, audit } = snapshot;
  const pane = el('div');
  pane.append(el('h3', '版本 ' + plan.edition + ' · ' + plan.title),
    el('p', note + ' · ' + stamp, 'muted'),
    listing([
      '招生 ' + plan.entrants + ' 人',
      '基础 ' + audit.degree.foundationCredits + ' 学分',
      ...Object.values(plan.signatures).map(signature => signature.note),
      ...plan.offerings.map(row => row.course + ' · 第 ' + row.term + ' 学期')
    ]));
  return pane;
}

function renderCompare(delta) {
  const panel = el('div');
  panel.append(el('h3', '比较版本 ' + delta.from + ' → ' + delta.to),
    listing([
      '招生 ' + delta.entrants.before + ' → ' + delta.entrants.after + ' 人',
      '基础学分 ' + delta.foundation.before + ' → ' + delta.foundation.after,
      ...delta.offerings.map(row => row.course + ' · ' + (row.before ?? '未安排') + ' → ' + (row.after ?? '未安排'))
    ]));
  if (delta.resources.length) {
    panel.append(el('h3', '资源使用差异'), listing(delta.resources.map(row =>
      row.pool + ' · 第 ' + row.term + ' 学期 · ' + row.before + 'h → ' + row.after + 'h')));
  }
  return panel;
}

function activityView(context) {
  const activities = el('section', undefined, 'details');
  const activityList = el('div');
  const notice = el('p', '', 'muted');
  let cursor;
  const labels = { create: '登记候选', revise: '更新候选', sign: '签署审阅', publish: '发布', relief: '协同疏解发布' };
  const more = button('读取候选操作', async () => {
    more.disabled = true;
    notice.textContent = '正在读取';
    try {
      const query = cursor ? '?before=' + cursor : '';
      const data = await context.get('activity' + query);
      if (!context.active()) return;
      activityList.append(listing(data.events.map(item => '#' + item.number + ' · '
        + labels[item.action] + ' · 候选 v' + item.version + ' · ' + item.stamp
        + (item.publication ? ' · 发布版 ' + item.publication : ''))));
      cursor = data.before;
      more.hidden = !cursor;
      more.textContent = '加载更早操作';
      notice.textContent = data.events.length ? '' : '暂无操作';
    } catch (error) {
      if (context.active()) notice.textContent = error.message;
    } finally {
      more.disabled = false;
    }
  });
  activities.append(el('h3', '候选操作记录'), activityList, notice, more);
  return activities;
}

export async function render(context) {
  const versions = await context.get('editions');
  const pane = el('section', undefined, 'pane');
  pane.append(el('h3', '发布历史'));
  if (!versions.length) {
    pane.append(el('p', '尚无已发布版本', 'muted'), activityView(context));
    return pane;
  }

  const target = el('div');
  let sequence = 0;
  async function show(endpoint, display) {
    const turn = ++sequence;
    target.replaceChildren(el('p', '正在读取', 'muted'));
    try {
      const data = await context.get(endpoint);
      if (turn === sequence && context.active()) target.replaceChildren(display(data));
    } catch (error) {
      if (turn === sequence && context.active()) target.replaceChildren(el('p', error.message, 'problem'));
    }
  }

  const versionsList = el('ol', undefined, 'records');
  for (const version of versions) {
    const row = el('li');
    row.append(button('版本 ' + version.edition, () => show('editions/' + version.edition, renderEdition)),
      el('span', ' ' + version.title + ' · ' + version.entrants + ' 人'));
    versionsList.append(row);
  }
  pane.append(versionsList);

  if (versions.length >= 2) {
    const choices = versions.map(item => [item.edition, '版本 ' + item.edition]);
    const before = chooser('before', choices, versions[1].edition);
    const after = chooser('after', choices, versions[0].edition);
    const controls = el('div', undefined, 'actions');
    controls.append(labeled('基准版', before), labeled('对照版', after),
      button('比较版本', () => show('compare?' + new URLSearchParams({
        before: before.value, after: after.value
      }), renderCompare)));
    pane.append(controls);
  }
  pane.append(target, activityView(context));
  return pane;
}
