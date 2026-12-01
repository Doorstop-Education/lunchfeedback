import { api, h, fmtDate } from './common.js';
import { faceSvg, RATING_LABELS } from './faces.js';

const slug = location.pathname.split('/').filter(Boolean)[0];
const app = document.getElementById('app');
const LABELS = RATING_LABELS;
const faceEl = (i, filled) => { const s = h('span', { class: 'ico', 'aria-hidden': 'true' }); s.innerHTML = faceSvg(i + 1, { filled }); return s; };

async function load(date) {
  let data;
  try { data = await api(`/api/public/${encodeURIComponent(slug)}` + (date ? `?date=${date}` : '')); }
  catch (e) { app.replaceChildren(h('h1', {}, 'Oops'), h('p', { role: 'alert' }, e.message)); return; }
  render(data);
}

function dayLabel(d, today) {
  if (d === today) return `Today (${fmtDate(d)})`;
  const y = new Date(today + 'T00:00:00Z'); y.setUTCDate(y.getUTCDate() - 1);
  if (d === y.toISOString().slice(0, 10)) return `Yesterday (${fmtDate(d)})`;
  return fmtDate(d, { weekday: 'long', month: 'short', day: 'numeric' });
}

function lastDays(today, n) {
  const out = [];
  for (let i = 0; i <= n; i++) { const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - i); out.push(d.toISOString().slice(0, 10)); }
  return out;
}

function render(data) {
  document.title = `${data.school.name} lunch feedback`;
  const hasMenu = new Set(data.days);
  const yesterday = lastDays(data.today, 1)[1];
  const select = h('select', { id: 'day', onchange: (e) => load(e.target.value) },
    lastDays(data.today, 14).filter((d) => hasMenu.has(d) || d === data.date || ![0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay())).map((d) => h('option', { value: d, selected: d === data.date }, dayLabel(d, data.today) + (hasMenu.has(d) ? '' : ' - no menu'))));
  const quick = h('div', { class: 'row' },
    h('button', { class: 'btn' + (data.date === data.today ? ' primary' : ''), type: 'button', onclick: () => load(data.today) }, 'Today'),
    h('button', { class: 'btn' + (data.date === yesterday ? ' primary' : ''), type: 'button', onclick: () => load(yesterday) }, 'Yesterday'));

  const body = [];
  if (!data.items.length) {
    const recent = data.days.find((d) => d !== data.date && d <= data.today);
    body.push(h('p', { class: 'notice' }, data.date === data.today ? 'No menu posted for today.' : `No menu posted for ${dayLabel(data.date, data.today)}.`));
    if (recent) body.push(h('button', { class: 'btn primary', type: 'button', onclick: () => load(recent) }, `Rate ${dayLabel(recent, data.today)} instead`));
    else body.push(h('p', { class: 'small' }, 'No menus have been posted in the last two weeks.'));
    body.push(generalBox(data));
  } else {
    let meal = null;
    for (const item of data.items) {
      if (item.meal !== meal && (data.items.some((i) => i.meal !== data.items[0].meal))) body.push(h('h2', {}, item.meal));
      meal = item.meal;
      body.push(card(item, data.mine[item.id] || {}, data.maxComment));
    }
  }
  app.replaceChildren(
    h('header', { class: 'survey-head' }, h('p', { class: 'kicker' }, data.school.name), h('h1', {}, 'How was lunch?')),
    h('p', { class: 'lead' }, 'Rate what you ate. No name or account needed.'),
    quick,
    h('label', { for: 'day' }, 'Pick another day'), select,
    h('section', { 'aria-label': 'Menu items' }, body),
    h('p', { class: 'small' }, 'Your answers are anonymous. ', h('a', { href: '/privacy' }, 'Privacy')));
}

// No menu for the day: students can still tell the kitchen anything (one comment per device per day).
function generalBox(data) {
  const text = h('textarea', { id: 'general', maxlength: data.maxComment, rows: 4, placeholder: 'What should the kitchen know? (no names or phone numbers)' });
  text.value = data.general?.comment || '';
  const count = h('span', { class: 'small' });
  const upd = () => { count.textContent = `${text.value.length}/${data.maxComment}`; };
  text.addEventListener('input', upd); upd();
  const status = h('p', { class: 'status', role: 'status', 'aria-live': 'polite' });
  const send = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
    if (!text.value.trim()) { status.textContent = 'Write a comment first.'; return; }
    send.disabled = true; status.textContent = 'Sending...';
    try {
      const r = await api(`/api/public/${encodeURIComponent(slug)}/general`, { method: 'POST', json: { date: data.date, comment: text.value } });
      text.value = r.mine.comment; upd();
      status.textContent = r.mine.filtered ? 'Sent. (Personal info or strong language was removed.)' : 'Sent. Thanks!';
    } catch (e) { status.textContent = e.message; }
    send.disabled = false;
  } }, data.general ? 'Update comment' : 'Send to the kitchen');
  return h('section', { class: 'general', 'aria-labelledby': 'general-h' },
    h('h2', { id: 'general-h' }, 'Tell the kitchen anything'),
    h('label', { for: 'general', class: 'sr' }, 'Your comment for the kitchen'), text, count,
    h('div', { class: 'row' }, send), status);
}

function card(item, mine, maxComment) {
  const state = { rating: mine.rating ?? null, skipped: !!mine.didnt_eat };
  const status = h('p', { class: 'status', role: 'status', 'aria-live': 'polite' });
  const buttons = LABELS.map((label, i) => h('button', {
    type: 'button', class: 'face', 'aria-pressed': String(state.rating === i + 1), 'aria-label': `${i + 1} of 5: ${label}`, disabled: state.skipped,
    onclick: () => { state.rating = i + 1; state.skipped = false; skip.checked = false; sync(); save(); },
  }, faceEl(i, state.rating === i + 1), h('span', { class: 'lbl' }, label)));
  const skip = h('input', { type: 'checkbox', id: `skip-${item.id}`, checked: state.skipped,
    onchange: () => { state.skipped = skip.checked; if (state.skipped) state.rating = null; sync(); if (state.skipped) save(); } });
  const text = h('textarea', { id: `c-${item.id}`, maxlength: maxComment, rows: 3, placeholder: 'What did you think? (no names or phone numbers)' });
  text.value = mine.comment || '';
  const count = h('span', { class: 'small' });
  const updCount = () => { count.textContent = `${text.value.length}/${maxComment}`; };
  text.addEventListener('input', updCount); updCount();
  function sync() {
    buttons.forEach((b, i) => { b.setAttribute('aria-pressed', String(state.rating === i + 1)); b.disabled = state.skipped; b.querySelector('.ico').innerHTML = faceSvg(i + 1, { filled: state.rating === i + 1 }); });
  }
  async function save() {
    if (state.rating === null && !state.skipped && !text.value.trim()) { status.textContent = 'Pick a rating or write a comment first.'; return; }
    status.textContent = 'Saving...';
    try {
      const r = await api(`/api/public/${encodeURIComponent(slug)}/feedback`, { method: 'POST', json: { item_id: item.id, rating: state.rating, didnt_eat: state.skipped, comment: text.value } });
      text.value = r.mine.comment; updCount();
      status.textContent = r.mine.filtered ? 'Saved. (Personal info or strong language was removed.)' : 'Saved. Thanks!';
    } catch (e) { status.textContent = e.message; }
  }
  return h('article', { class: 'card' },
    h('h3', {}, item.name, item.notes ? h('span', { class: 'note' }, ` (${item.notes})`) : null),
    h('div', { class: 'faces', role: 'group', 'aria-label': `Rate ${item.name}` }, buttons),
    h('div', { class: 'check' }, skip, h('label', { for: `skip-${item.id}` }, "I didn't eat it")),
    h('details', { open: !!mine.comment },
      h('summary', {}, 'Add a comment'),
      h('label', { for: `c-${item.id}`, class: 'sr' }, `Comment about ${item.name}`), text, count,
      h('button', { class: 'btn', type: 'button', onclick: save }, 'Send comment')),
    status);
}

load();
