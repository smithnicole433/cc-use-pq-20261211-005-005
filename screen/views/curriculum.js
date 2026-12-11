import { button, chooser, el, form, input, labeled, listing } from '../elements.js';

function editor(catalog, current, submit, create = false) {
  const id = input('id', 'text');
  id.pattern = '[A-Z][A-Z0-9-]{1,23}';
  const title = input('title', 'text', current.title);
  title.maxLength = 80;
  const entrants = input('entrants', 'number', current.entrants);
  entrants.min = 1;
  entrants.max = 240;
  const rows = el('div');
  const options = catalog.map(course => [course.id, course.id + ' · ' + course.title]);

  function add(item = { course: catalog[0].id, term: 1 }) {
    const row = el('div', undefined, 'term-row');
    const course = chooser('course', options, item.course);
    const term = input('term', 'number', item.term);
    term.min = 1;
    term.max = 6;
    const drop = button('移除', () => {
      if (rows.children.length > 1) row.remove();
    });
    row.append(labeled('课程', course), labeled('学期', term), drop);
    rows.append(row);
  }

  for (const item of current.offerings) add(item);
  if (!rows.children.length) add();
  const controls = create ? [labeled('方案编号', id)] : [];
  controls.push(labeled('方案名称', title), labeled('招生人数', entrants), rows,
    button('添加课程', () => {
      if (rows.children.length < 40) add();
    }));
  return form(create ? '登记候选' : '保存候选', controls, data => {
    const terms = data.getAll('term').map(Number);
    const offerings = data.getAll('course').map((course, index) => ({ course, term: terms[index] }));
    return submit(data.get('id'), { title: data.get('title'), entrants: Number(data.get('entrants')), offerings });
  });
}

export function registration(catalog, submit) {
  const pane = el('section', undefined, 'pane');
  pane.append(el('h2', '登记候选'), editor(catalog, { title: '', entrants: '', offerings: [] }, submit, true));
  return pane;
}

function issueText(issue, names) {
  const course = names.get(issue.course);
  const prior = names.get(issue.prerequisite);
  switch (issue.code) {
    case 'PREREQUISITE_MISSING': return course + ' 缺少先修 ' + prior;
    case 'PREREQUISITE_ORDER': return course + ' 需在 ' + prior + ' 之后开设';
    case 'FOUNDATION_DEPTH': return '基础覆盖需至少 10 学分且涉及两个教学部门';
    case 'PRACTICE_DEPTH': return '实践覆盖不足 5 学分';
    case 'TERM_CREDITS': return '学期 ' + issue.term + ' 有 ' + issue.credits + ' 学分，限额 ' + issue.max;
  }
}

export async function render(context) {
  const data = await context.get('curriculum');
  const names = new Map(data.catalog.map(course => [course.id, course.title]));
  const pane = el('section', undefined, 'pane');
  pane.append(el('h3', '培养安排'), el('p', '基础覆盖 ' + data.foundationCredits + ' 学分 · ' + data.foundations.join('、')));
  if (data.evidence.length) {
    const issues = listing(data.evidence.map(issue => issueText(issue, names)));
    issues.classList.add('problem');
    pane.append(issues);
  }
  for (const term of data.semester.filter(item => item.courses.length)) {
    pane.append(el('h3', '第 ' + term.term + ' 学期 · ' + term.credits + ' 学分'),
      listing(term.courses.map(course => course.title + ' · ' + course.credits + ' 学分'
        + (course.requires.length ? ' · 先修 ' + course.requires.map(id => names.get(id)).join('、') : ''))));
  }
  const edit = el('details');
  edit.append(el('summary', '修改候选方案'), editor(data.catalog, data.plan, (_, value) =>
    context.submit('revise', value, data.version)));
  pane.append(edit);
  return pane;
}
