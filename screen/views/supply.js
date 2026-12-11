import { button, chooser, el, labeled, listing } from '../elements.js';

function budgetLine(row) {
  if (row.notice) {
    return ' · 减容上限 ' + row.notice.cap + 'h · 已用 ' + row.committed + 'h · 余量 ' + row.remaining + 'h';
  }
  return ' · 已用 ' + row.committed + 'h · 保留 ' + row.reserved + 'h · 余量 ' + row.remaining + 'h';
}

export async function render(context) {
  const pane = el('section', undefined, 'pane');
  const header = el('h2', '生效供给');
  const term = chooser('term', [1, 2, 3, 4, 5, 6].map(item => [item, '第 ' + item + ' 学期']), 1);
  const type = chooser('type', [['all', '全部资源'], ['teacher', '教学'], ['lab', '实验']], 'all');
  const notice = el('p', '', 'muted');
  notice.setAttribute('role', 'status');
  const budgets = el('ul', undefined, 'records');
  const programs = el('div');
  const details = el('div', undefined, 'details');
  let version = 0;
  let selection = 0;

  async function pool(row) {
    const turn = version;
    const chosen = ++selection;
    details.replaceChildren(el('p', '正在加载资源来源', 'muted'));
    const query = new URLSearchParams({ term: term.value, type: row.type, id: row.id });
    try {
      const data = await context.get('/api/portfolio/pool?' + query);
      if (turn !== version || chosen !== selection || !context.active()) return;
      const detailChildren = [el('h3', data.budget.title)];
      if (data.budget.notice) {
        detailChildren.push(el('p', '生效通告：压减后上限 ' + data.budget.notice.cap + 'h（原可用 '
          + data.budget.notice.baselineAvailable + 'h）· 原因：' + data.budget.notice.reason,
          data.budget.remaining < 0 ? 'problem' : 'muted'));
      }
      detailChildren.push(data.offerings.length ? listing(data.offerings.map(group => group.title + ' · ' + group.sections
        + ' 个班 · ' + group.hours + 'h · ' + group.entries.map(item => item.program + ' ' + item.entrants + ' 人').join('、')))
        : el('p', '此资源暂无已生效的开课占用', 'muted'));
      details.replaceChildren(...detailChildren);
    } catch (error) {
      if (turn === version && chosen === selection && context.active()) {
        details.replaceChildren(el('p', error.message, 'problem'));
      }
    }
  }

  async function read() {
    const turn = ++version;
    notice.textContent = '正在读取供给';
    details.replaceChildren();
    budgets.replaceChildren();
    programs.replaceChildren();
    try {
      const query = new URLSearchParams({ term: term.value, type: type.value });
      const data = await context.get('/api/portfolio?' + query);
      if (turn !== version || !context.active()) return;
      for (const row of data.budgets) {
        const item = el('li');
        item.append(button(row.title, () => pool(row)),
          el('span', budgetLine(row), row.remaining < 0 ? 'problem' : undefined));
        budgets.append(item);
      }
      programs.append(el('h3', '本学期生效方案'),
        data.portfolio.length ? listing(data.portfolio.map(plan => plan.id + ' · 版本 ' + plan.edition
          + ' · ' + plan.entrants + ' 人 · ' + plan.departments.join('、')))
          : el('p', '本学期暂无生效方案', 'muted'));
      notice.textContent = '第 ' + data.term + ' 学期';
    } catch (error) {
      if (turn === version && context.active()) notice.textContent = error.message;
    }
  }

  term.addEventListener('change', read);
  type.addEventListener('change', read);
  const controls = el('div', undefined, 'actions');
  controls.append(labeled('学期', term), labeled('资源类别', type), button('刷新供给', read));
  pane.append(header, controls, notice, budgets, details, programs);
  await read();
  return pane;
}
