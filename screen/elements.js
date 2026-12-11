export function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function button(text, click) {
  const node = el('button', text);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

export function listing(data) {
  const list = el('ul', undefined, 'records');
  for (const item of data) list.append(el('li', item));
  return list;
}

export function chooser(name, choices, current) {
  const select = el('select');
  select.name = name;
  for (const [value, title] of choices) {
    const option = el('option', title);
    option.value = value;
    select.append(option);
  }
  if (current !== undefined) select.value = current;
  select.required = true;
  return select;
}

export function labeled(text, input) {
  const label = el('label', text);
  label.append(input);
  return label;
}

export function input(name, type, value = '') {
  const control = el('input');
  control.type = type;
  control.name = name;
  control.value = value;
  control.required = true;
  return control;
}

export async function get(path, options) {
  const response = await fetch(path, options);
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.message), value);
  return value;
}

export function form(title, controls, act) {
  const form = el('form');
  const submit = el('button', title);
  submit.type = 'submit';
  const status = el('output');
  form.append(...controls, submit, status);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    status.className = '';
    status.textContent = '正在提交';
    try {
      await act(new FormData(form));
      status.textContent = '已保存';
    } catch (error) {
      status.className = 'problem';
      status.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  });
  return form;
}
