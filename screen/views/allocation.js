import { chooser, el, labeled, listing } from '../elements.js';

function capacityLine(row) {
  if (row.notice) {
    return row.title + ' · 减容上限 ' + row.notice.cap + 'h · 已占 ' + row.hours
      + 'h · 余量 ' + row.remaining + 'h';
  }
  return row.title + ' · 已占 ' + row.hours + 'h · 保留 ' + row.protectedHours
    + 'h · 剩余 ' + row.remaining + 'h';
}

export async function render(context) {
  const data = await context.get('allocation');
  const pane = el('section', undefined, 'pane');
  const period = chooser('period', [1, 2, 3, 4, 5, 6].map(term => [term, '第 ' + term + ' 学期']));
  const content = el('div', undefined, 'details');
  const usage = el('div');
  const groups = el('div');

  function refresh() {
    const term = Number(period.value);
    const budgets = data.budgets.filter(row => row.term === term);
    usage.replaceChildren(el('h3', '可用容量'), ...budgets.map(row => {
      const detail = el('details');
      detail.append(el('summary', capacityLine(row), row.remaining < 0 ? 'problem' : undefined));
      detail.append(row.uses.length ? listing(row.uses.map(use =>
        use.course + ' · ' + use.sections + ' 节 · ' + use.hours + 'h · ' + use.members.join('、')))
        : el('p', '本学期无占用', 'muted'));
      return detail;
    }));
    const offerings = data.offerings.filter(row => row.term === term);
    groups.replaceChildren(el('h3', '班组'), offerings.length ? listing(offerings.map(row =>
      row.title + ' · ' + row.entrants + '/' + row.seats + ' 人 · ' + row.sections + ' 个班 · '
      + row.entries.map(entry => entry.program + ' ' + entry.entrants + ' 人').join('、')))
      : el('p', '本学期无开课', 'muted'));
  }

  period.addEventListener('change', refresh);
  const changed = data.changes.map(row =>
    row.pool + ' · 学期 ' + row.term + ' · ' + row.before + 'h → ' + row.after + 'h');
  content.append(usage, groups);
  pane.append(el('h3', '资源占用'), el('p', data.passed ? '供给充足' : '存在资源超额',
    data.passed ? 'muted' : 'problem'), labeled('核对学期', period), content);
  if (changed.length) pane.append(el('h3', '相对生效方案的变动'), listing(changed));
  refresh();
  return pane;
}
