const sheet = document.querySelector('#sheet');
const body = document.querySelector('#sheet-body');
let busy = false;
export function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (className) el.className = className;
  return el;
}
export function notify(text) {
  const notice = document.querySelector('#notice');
  notice.textContent = text;
  notice.hidden = false;
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => { notice.hidden = true; }, 5200);
}
export function close() { if (!busy) sheet.close(); }
document.querySelector('#close').onclick = close;
sheet.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
sheet.addEventListener('close', () => { if (!sheet.open) body.replaceChildren(); });
export function open(title) {
  document.querySelector('#sheet-title').textContent = title;
  body.replaceChildren();
  if (!sheet.open) sheet.showModal();
  return body;
}
export function input(label, value = '', type = 'text') {
  const field = node('label', label);
  const control = document.createElement('input');
  control.type = type;
  if (type === 'checkbox') { field.className = 'check'; control.checked = value; field.prepend(control); }
  else { control.value = value ?? ''; field.append(control); }
  return {field, control};
}
export function choose(label, items, value) {
  const field = node('label', label), control = document.createElement('select');
  for (const [key, name] of items) control.add(new Option(name, key));
  control.value = value;
  field.append(control);
  return {field, control};
}
export function row(...children) {
  const el = node('div', null, 'row');
  el.append(...children.map(c => c.field ?? c));
  return el;
}
export function action(label, run, primary = false) {
  const button = node('button', label, primary ? 'primary' : 'secondary');
  button.type = 'button';
  button.onclick = async () => {
    if (busy) return;
    busy = true;
    const controls = Array.from(body.querySelectorAll('button')).filter(el => !el.disabled);
    controls.forEach(el => { el.disabled = true; });
    try {
      const done = await run();
      if (done === true) sheet.close();
    } catch (error) {
      let message = body.querySelector('.message');
      if (!message) { message = node('p', '', 'message'); message.setAttribute('role','alert'); body.append(message); }
      message.textContent = error.message;
    } finally {
      busy = false;
      controls.forEach(el => { el.disabled = false; });
    }
  };
  return button;
}
