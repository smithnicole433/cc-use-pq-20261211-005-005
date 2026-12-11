import { el, form, input, labeled, listing } from '../elements.js';

const labels = { degree: '培养审阅', capacity: '资源审阅' };

function signatureView(item) {
  if (item.valid) return '已签署 · ' + item.recorded.note;
  return item.recorded ? '签署依据已变化，需重新确认' : '待签署';
}

export async function render(context) {
  const data = await context.get('review');
  const pane = el('section', undefined, 'pane');
  pane.append(el('h3', '签署发布'));
  const trapped = (data.restricted ?? []).filter(item => item.beforeHours > 0 || item.grows);
  if (trapped.length) {
    pane.append(el('p', '本方案涉及生效中的减容/停用窗口（'
      + trapped.map(item => item.key + '：发布版 ' + item.beforeHours + 'h → 候选 ' + item.draftHours + 'h').join('；')
      + '）。若与其他已发布专业共陷同一赤字池，请使用顶部「减容通告」中的多专业疏解工作台，协同调整并原子签发新版。',
      'problem'));
  }
  for (const item of data.signatures) {
    const action = labels[item.key];
    const check = data[item.key];
    pane.append(el('h3', action), el('p', signatureView(item), item.valid ? 'muted' : undefined));
    if (!check.passed) {
      pane.append(el('p', '仍有 ' + check.evidence.length + ' 项未解决事项', 'problem'));
    } else if (!item.valid) {
      const note = input('note', 'text');
      note.maxLength = 160;
      pane.append(form('签署' + action, [labeled(action + '意见', note)], values =>
        context.submit('sign', { key: item.key, note: values.get('note'), fingerprint: data.fingerprint },
          data.version)));
    }
  }
  if (data.signatures.every(item => item.valid)) {
    const note = input('note', 'text');
    note.maxLength = 160;
    pane.append(form('发布版本', [labeled('发布说明', note)], values =>
      context.submit('publish', { note: values.get('note') }, data.version)));
  } else {
    pane.append(listing(['发布需要与当前候选和生效供给一致的两项签署。']));
  }
  return pane;
}
