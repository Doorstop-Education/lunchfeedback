import { api, h, fmtDate } from './common.js';
import { guideVisible, refreshGuide, go } from './onboarding.js';

const longDate = (d) => fmtDate(d, { weekday: 'long', month: 'short', day: 'numeric' });
const shortDate = (d, today) => fmtDate(d, { month: 'short', day: 'numeric', ...(today && d.slice(0, 4) !== today.slice(0, 4) ? { year: 'numeric' } : {}) });
const fmtRange = (a, b, today) => `${shortDate(a, today)} – ${shortDate(b, today)}`;
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekStart = (s) => addDays(s, -((new Date(s + 'T00:00:00Z').getUTCDay() + 6) % 7));
const isWeekend = (s) => [0, 6].includes(new Date(s + 'T00:00:00Z').getUTCDay());
const bytes = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const REDUCED = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const UPLOAD_ICON = '<svg viewBox="0 0 48 48" width="44" height="44" aria-hidden="true" focusable="false"><path d="M14 30v6a3 3 0 003 3h14a3 3 0 003-3v-6M24 32V10m0 0l-8 8m8-8l8 8" fill="none" stroke="#1d5fd6" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** Weeks (Mon-Fri) as a grid; each cell shows the date and the first 3 items. On phones the weeks stack as a day list. */
function calendar({ weeks, itemsOn, selected, onSelect, cellClass, tagFor, today, label }) {
  const cells = new Map();
  const fill = (btn, date) => {
    const items = itemsOn(date);
    btn.replaceChildren(
      h('span', { class: 'dc-date' }, fmtDate(date, { weekday: 'short', month: 'short', day: 'numeric' })),
      h('span', { class: 'dc-body' },
        items.length ? [...items.slice(0, 3).map((i) => h('span', { class: 'dc-item' }, i.name || '(new item)')), items.length > 3 ? h('span', { class: 'dc-more' }, `+${items.length - 3} more`) : null]
          : h('span', { class: 'dc-empty' }, 'No menu'),
        tagFor ? tagFor(date) : null));
    btn.className = ['dcell', items.length ? 'has' : '', date === today ? 'today' : '', date === selected() ? 'sel' : '', cellClass ? cellClass(date, items) : ''].filter(Boolean).join(' ');
    btn.setAttribute('aria-pressed', String(date === selected()));
    btn.setAttribute('aria-label', `${longDate(date)}: ${items.length ? items.map((i) => i.name).join(', ') : 'no menu'}`);
  };
  const root = h('div', { class: 'weeks', role: 'group', 'aria-label': label || 'Menu calendar' },
    h('div', { class: 'week-head', 'aria-hidden': 'true' }, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((d) => h('span', {}, d))),
    weeks.map((days) => h('div', { class: 'week' }, days.map((date) => {
      const btn = h('button', { type: 'button', onclick: () => onSelect(date) });
      cells.set(date, btn); fill(btn, date); return btn;
    }))));
  return { el: root, refresh: (date) => cells.has(date) && fill(cells.get(date), date), refreshAll: () => cells.forEach((b, d) => fill(b, d)) };
}

/** Week rows covering the given dates: weekdays of each week, plus weekend dates that hold items. */
function weekRows(dates, extraWeekends = new Set()) {
  const starts = [...new Set(dates.map(weekStart))].sort();
  return starts.map((w) => {
    const days = [0, 1, 2, 3, 4].map((i) => addDays(w, i));
    for (const i of [5, 6]) { const d = addDays(w, i); if (extraWeekends.has(d)) days.push(d); }
    return days;
  });
}

/** Rows for editing one day's items (meal / item / notes / remove). Calls onInput while typing and onStructure after add/remove. */
function rowsEditor(list, { onInput, onStructure, date }) {
  const wrap = h('div', { class: 'dayrows' });
  const draw = () => {
    wrap.replaceChildren(
      ...list.map((it, i) => h('div', { class: 'dr' },
        h('input', { type: 'text', value: it.meal, maxlength: 40, 'aria-label': `Meal or station for ${it.name || 'new item'}`, class: 'dr-meal', oninput: (e) => { it.meal = e.target.value; onInput(); } }),
        h('input', { type: 'text', value: it.name, maxlength: 120, 'aria-label': `Item ${i + 1} name`, class: 'dr-name', oninput: (e) => { it.name = e.target.value; onInput(); } }),
        h('input', { type: 'text', value: it.notes, maxlength: 200, placeholder: 'Notes', 'aria-label': `Notes for ${it.name || 'new item'}`, class: 'dr-notes', oninput: (e) => { it.notes = e.target.value; onInput(); } }),
        h('button', { class: 'btn small danger', type: 'button', 'aria-label': `Remove ${it.name || 'item'}`, onclick: () => { list.splice(i, 1); onStructure(); draw(); } }, 'Remove'))),
      h('button', { class: 'btn small', type: 'button', onclick: () => { list.push({ date, meal: 'Lunch', name: '', notes: '' }); onStructure(); draw(); const ins = wrap.querySelectorAll('.dr-name'); ins[ins.length - 1]?.focus(); } }, 'Add item'));
  };
  draw();
  return wrap;
}

export async function menuView(me) {
  const [{ draft }, pub, cov0] = await Promise.all([api('/api/menu/draft'), api('/api/menu'), api('/api/menu/coverage')]);
  const published = pub.items;
  let cov = cov0;
  const today = cov.today;
  const root = h('div');
  const err = h('p', { class: 'error', role: 'alert' });
  let state = null, analysis = {}, decisions = {}, sig = '';
  const loadState = (d) => {
    state = { items: d.items, warnings: d.warnings, source: d.sourceName, isDraft: true, view: 'calendar', selected: null, range: { from: d.coverage?.from || '', to: d.coverage?.to || '' }, rangeSource: d.coverage?.source, span: d.coverage?.span };
    analysis = d.analysis || {}; decisions = {}; sig = '';
  };
  if (draft) loadState(draft);

  // ---------- upload: drop zone, paste disclosure, reading state ----------
  const file = h('input', { id: 'file', type: 'file', class: 'sr', accept: '.pdf,.png,.jpg,.jpeg,.webp,.gif,.docx,.xlsx,.csv,.tsv,.txt,image/*,application/pdf' });
  const text = h('textarea', { id: 'paste', rows: 5, maxlength: 100000, placeholder: 'e.g.\nMon 12/1: Cheese pizza, Salad, Fruit cup' });
  const chipBox = h('div');
  const drop = h('label', { class: 'drop', for: 'file' });
  drop.innerHTML = UPLOAD_ICON;
  drop.append(h('span', { class: 'drop-title' }, 'Drop your menu here or ', h('u', {}, 'choose a file')),
    h('span', { class: 'small' }, 'PDF, photo, Word, Excel, CSV or text. Up to 10 MB.'));
  const showChip = () => {
    const f = file.files[0];
    chipBox.replaceChildren(f ? h('div', { class: 'chip' }, h('span', { class: 'chip-name' }, f.name), h('span', { class: 'small' }, bytes(f.size)),
      h('button', { type: 'button', class: 'chip-x', 'aria-label': `Remove ${f.name}`, onclick: () => { file.value = ''; showChip(); } }, '×')) : '');
    drop.classList.toggle('filled', !!f);
  };
  file.addEventListener('change', showChip);
  for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); });
  for (const ev of ['dragleave', 'dragend']) drop.addEventListener(ev, () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault(); drop.classList.remove('over');
    const f = e.dataTransfer?.files?.[0];
    if (f) { try { const dt = new DataTransfer(); dt.items.add(f); file.files = dt.files; } catch { err.textContent = 'Could not take that file. Use Choose a file instead.'; } showChip(); }
  });
  const submit = h('button', { class: 'btn primary', type: 'submit' }, 'Read the menu');
  const reading = h('div', { class: 'reading', hidden: true, role: 'status', 'aria-live': 'polite' });
  const STEPS = ['Opening the file', 'Finding dates', 'Listing items', 'Checking the result'];
  let timer = null;
  const startReading = () => {
    let i = 0;
    const sub = h('span', { class: 'reading-sub' }, STEPS[0]);
    reading.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('div', {}, h('strong', {}, 'Reading your menu…'), h('br'), sub, h('p', { class: 'small' }, 'This can take up to a minute. You can leave this page open.')));
    reading.hidden = false;
    timer = setInterval(() => { i = Math.min(i + 1, STEPS.length - 1); sub.textContent = STEPS[i] + (REDUCED() ? '' : '…'); }, 2600);
  };
  const stopReading = () => { clearInterval(timer); reading.hidden = true; reading.replaceChildren(); };
  const upload = h('form', {
    id: 'upload', 'aria-labelledby': 'upload-h',
    onsubmit: async (e) => {
      e.preventDefault(); if (submit.disabled) return; err.textContent = '';
      if (!file.files[0] && !text.value.trim()) { err.textContent = 'Choose a file or paste the menu text.'; return; }
      const fd = new FormData();
      if (file.files[0]) fd.append('file', file.files[0]);
      if (text.value.trim()) fd.append('text', text.value);
      submit.disabled = true; upload.setAttribute('aria-busy', 'true'); startReading();
      try {
        const r = await api('/api/menu/parse', { method: 'POST', form: fd });
        loadState(r.draft);
        file.value = ''; showChip(); text.value = '';
        draw(); editor.scrollIntoView({ behavior: REDUCED() ? 'auto' : 'smooth' });
        refreshGuide();
      } catch (ex) { err.textContent = ex.message; }
      stopReading(); submit.disabled = false; upload.removeAttribute('aria-busy');
    },
  },
    h('h2', { id: 'upload-h' }, 'Upload next menu'),
    drop, file, chipBox,
    h('details', { class: 'pastebox' }, h('summary', {}, 'Or paste text'), h('label', { for: 'paste', class: 'sr' }, 'Menu text'), text),
    h('p', { class: 'small' }, `New dates are added. Dates that already have a menu are shown for you to replace or keep.${me.parser === 'mock' ? ' (Demo mode: files are not read; pasted text and CSV work.)' : ''}`),
    reading, h('div', { class: 'row' }, submit), err);

  const covBox = h('div');
  const editor = h('div');

  // ---------- published menu calendar with coverage ----------
  let pubSel = null, pubDay = null;
  const pubPanel = h('div');
  function coverageView() {
    const dates = [];
    const startWeek = weekStart(cov.today);
    const endWeek = weekStart(cov.lastDate && cov.lastDate > addDays(startWeek, 27) ? cov.lastDate : addDays(startWeek, 27));
    for (let w = startWeek; w <= endWeek; w = addDays(w, 7)) dates.push(w);
    const gaps = new Set(cov.gaps);
    const byDate = new Map();
    for (const it of published) { if (!byDate.has(it.date)) byDate.set(it.date, []); byDate.get(it.date).push(it); }
    const weeks = dates.slice(0, 10).map((w) => [0, 1, 2, 3, 4].map((i) => addDays(w, i)));
    const extra = [...byDate.keys()].filter(isWeekend);
    void extra;
    const status = cov.lastDate ? `Menu runs out on ${longDate(cov.lastDate)}.` : 'No upcoming menu is published.';
    const gapNote = cov.gaps.length ? ` ${cov.gaps.length} school day${cov.gaps.length === 1 ? '' : 's'} before then ${cov.gaps.length === 1 ? 'has' : 'have'} no menu.` : '';
    const cal = calendar({ weeks, itemsOn: (d) => byDate.get(d) || [], selected: () => pubSel, today: cov.today, label: 'Published menu, next weeks',
      cellClass: (d, items) => (gaps.has(d) && !items.length ? 'gap' : d < cov.today ? 'past' : ''),
      onSelect: (d) => { pubSel = pubSel === d ? null : d; if (pubSel) { pubDay = { date: d, items: (byDate.get(d) || []).map(({ meal, name, notes }) => ({ date: d, meal, name, notes })) }; if (!pubDay.items.length) pubDay.items.push({ date: d, meal: 'Lunch', name: '', notes: '' }); } else pubDay = null; cal.refreshAll(); drawPubPanel(); } });
    drawPubPanel();
    return h('section', { 'aria-labelledby': 'cov-h' },
      h('div', { class: 'cov-head' },
        h('div', {}, h('h2', { id: 'cov-h', class: 'flush' }, 'Menu coverage'), h('p', { class: 'cov-status' }, status + gapNote)),
        h('button', { class: 'btn primary', type: 'button', onclick: () => { upload.scrollIntoView({ behavior: REDUCED() ? 'auto' : 'smooth' }); setTimeout(() => file.focus(), 250); } }, 'Upload next menu')),
      cal.el, h('p', { class: 'small cal-key' }, 'Select a day to edit it. Dashed days are gaps before the menu ends.'), pubPanel);
  }
  function drawPubPanel() {
    if (!pubDay) { pubPanel.replaceChildren(); return; }
    const msg = h('p', { role: 'status', class: 'small' });
    pubPanel.replaceChildren(h('section', { class: 'dayedit' },
      h('h3', {}, longDate(pubDay.date)),
      rowsEditor(pubDay.items, { date: pubDay.date, onInput() {}, onStructure() {} }),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary small', type: 'button', onclick: async () => {
          const items = pubDay.items.filter((i) => i.name.trim());
          if (!items.length) { msg.className = 'error'; msg.textContent = 'A day needs at least one item.'; return; }
          try {
            await api('/api/menu/publish', { method: 'POST', json: { items, decisions: { [pubDay.date]: 'replace' } } });
            const fresh = (await api('/api/menu')).items; published.splice(0, published.length, ...fresh);
            pubSel = null; pubDay = null; await reloadCoverage();
          } catch (ex) { msg.className = 'error'; msg.textContent = ex.message; }
        } }, 'Save day'),
        h('button', { class: 'btn small', type: 'button', onclick: () => { pubSel = null; pubDay = null; covBox.replaceChildren(coverageView()); } }, 'Cancel')), msg));
  }
  async function reloadCoverage() { cov = await api('/api/menu/coverage'); covBox.replaceChildren(coverageView()); }

  // ---------- review ----------
  const dateSig = () => [...new Set(state.items.map((i) => i.date))].sort().join(',');
  async function reanalyze() {
    if (!state || !state.isDraft) return;
    const s = dateSig();
    if (s === sig) return;
    sig = s;
    try { analysis = (await api('/api/menu/analyze', { method: 'POST', json: { items: state.items } })).analysis; if (state) editor.replaceChildren(editorView()); } catch { /* hints only */ }
  }
  function draw() {
    editor.replaceChildren(state ? editorView() : '');
    reanalyze();
  }
  const decisionOf = (d) => decisions[d] || analysis[d]?.defaultDecision || 'replace';
  const inRange = (d) => (!state.range.from || d >= state.range.from) && (!state.range.to || d <= state.range.to);

  function dayNotes(date) {
    const a = analysis[date];
    if (!a) return [];
    const out = [];
    if (a.past) out.push('This date is in the past.');
    if (a.far) out.push('This date is more than 60 days ahead. Check the month.');
    if (a.weekend) out.push('This date is a weekend.');
    if (!inRange(date)) out.push('This date is outside the range you confirmed, so it will not be published.');
    return out.map((t) => h('p', { class: 'warn' }, t));
  }
  function mergeChoice(date) {
    const a = analysis[date];
    if (!a || a.status !== 'replace') return h('span', { class: 'tag' }, 'New day');
    const name = `merge-${date}`;
    const opt = (value, label) => h('label', { class: 'opt' }, h('input', { type: 'radio', name, value, checked: decisionOf(date) === value, onchange: () => { decisions[date] = value; } }), label);
    return h('fieldset', { class: 'merge' },
      h('legend', {}, h('span', { class: 'tag replace' }, 'Will replace'), ` ${a.existing} published item${a.existing === 1 ? '' : 's'} on this date`),
      opt('replace', 'Replace existing menu'), opt('keep', 'Keep existing menu'),
      a.feedback ? h('p', { class: 'small' }, `This day already has ${a.feedback} rating${a.feedback === 1 ? '' : 's'}. Replacing keeps them with the old items.${a.past ? ' Past days are kept unless you choose Replace.' : ''}`) : null);
  }

  function coverageCard() {
    const rangeKnown = state.range.from && state.range.to;
    const outside = state.items.filter((i) => i.name.trim() && !inRange(i.date)).length;
    const fromIn = h('input', { id: 'rg-from', type: 'date', value: state.range.from, onchange: (e) => { state.range.from = e.target.value; state.rangeSource = 'your choice'; draw(); } });
    const toIn = h('input', { id: 'rg-to', type: 'date', value: state.range.to, onchange: (e) => { state.range.to = e.target.value; state.rangeSource = 'your choice'; draw(); } });
    return h('section', { class: 'rangecard', 'aria-labelledby': 'rg-h' },
      h('p', { id: 'rg-h', class: 'rg-line' }, rangeKnown ? ['This menu covers ', h('strong', {}, fmtRange(state.range.from, state.range.to, today))] : 'We could not tell which dates this menu covers.',
        rangeKnown && state.rangeSource ? h('span', { class: 'small' }, ` (from the ${state.rangeSource})`) : null),
      h('div', { class: 'rg-inputs' }, h('label', { for: 'rg-from' }, 'From'), fromIn, h('label', { for: 'rg-to' }, 'To'), toIn),
      outside ? h('p', { class: 'warn' }, `${outside} item${outside === 1 ? ' is' : 's are'} outside this range and will not be published.`,
        state.span ? [' ', h('button', { type: 'button', class: 'linkbtn', onclick: () => { state.range = { from: state.span.from, to: state.span.to }; state.rangeSource = 'dates found in the menu'; draw(); } }, 'Use all dates found')] : null) : null);
  }

  function editorView() {
    const msg = h('p', { role: 'status' });
    const body = [h('h2', {}, 'Review before publishing'),
      h('p', {}, `From ${state.source}. Check the dates and items, then publish. Students see it right away.`),
      coverageCard(), ...state.warnings.map((w) => h('p', { class: 'warn' }, w))];

    const toggle = h('div', { class: 'seg', role: 'group', 'aria-label': 'View' },
      ['calendar', 'list'].map((v) => h('button', { type: 'button', 'aria-pressed': String(state.view === v), onclick: () => { state.view = v; draw(); } }, v === 'calendar' ? 'Calendar' : 'List view')));
    body.push(toggle);

    if (state.view === 'calendar') {
      const dates = state.items.map((i) => i.date);
      if (state.range.from && state.range.to) for (let d = state.range.from, n = 0; d <= state.range.to && n < 70; d = addDays(d, 1), n++) dates.push(d);
      const weeks = weekRows(dates, new Set(dates.filter(isWeekend).filter((d) => state.items.some((i) => i.date === d))));
      const itemsOn = (d) => state.items.filter((i) => i.date === d && (i.name.trim() || state.selected === d));
      const cal = calendar({ weeks, itemsOn, selected: () => state.selected, today, label: 'Menu to review',
        cellClass: (d) => (!inRange(d) ? 'out' : state.range.from && state.range.to ? 'inrange' : ''),
        tagFor: (d) => (analysis[d]?.status === 'replace' ? h('span', { class: 'tag replace' }, 'Replaces') : !inRange(d) && itemsOn(d).length ? h('span', { class: 'tag' }, 'Outside range') : null),
        onSelect: (d) => { state.selected = state.selected === d ? null : d; draw(); } });
      body.push(cal.el);
      if (state.selected) {
        const date = state.selected;
        const list = state.items.filter((i) => i.date === date);
        // rowsEditor works on a live list, so edits write straight into state.items; new rows are pushed there too.
        const live = new Proxy(list, { get(t, k) { if (k === 'push') return (it) => { t.push(it); state.items.push(it); return t.length; }; if (k === 'splice') return (i, n) => { const rm = t.splice(i, n); rm.forEach((r) => state.items.splice(state.items.indexOf(r), 1)); return rm; }; return t[k]; } });
        body.push(h('section', { class: 'dayedit' },
          h('div', { class: 'row' }, h('h3', { class: 'flush' }, longDate(date)),
            h('label', { for: 'mv', class: 'sr' }, 'Move this day to another date'),
            h('input', { id: 'mv', type: 'date', value: date, onchange: (e) => { if (e.target.value) { list.forEach((i) => (i.date = e.target.value)); state.selected = e.target.value; draw(); } } })),
          ...dayNotes(date), mergeChoice(date),
          rowsEditor(live, { date, onInput: () => cal.refresh(date), onStructure: () => cal.refresh(date) })));
      }
    } else {
      const groups = new Map();
      state.items.forEach((it, idx) => { if (!groups.has(it.date)) groups.set(it.date, []); groups.get(it.date).push(idx); });
      for (const [date, idxs] of groups) {
        body.push(h('section', { class: 'card' },
          h('div', { class: 'row' }, h('label', { for: `d-${date}` }, 'Date'),
            h('input', { id: `d-${date}`, type: 'date', value: date, onchange: (e) => { if (e.target.value) { idxs.forEach((i) => (state.items[i].date = e.target.value)); delete decisions[date]; draw(); } } }),
            h('strong', {}, fmtDate(date, { weekday: 'long' }))),
          ...dayNotes(date), mergeChoice(date),
          h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['Meal / station', 'Item', 'Notes', ''].map((x) => h('th', {}, x)))),
            h('tbody', {}, idxs.map((i) => {
              const it = state.items[i];
              const inp = (k, label, max) => h('td', {}, h('input', { type: 'text', value: it[k], maxlength: max, 'aria-label': `${label} for ${it.name || 'new item'} on ${date}`, oninput: (e) => { it[k] = e.target.value; } }));
              return h('tr', {}, inp('meal', 'Meal', 40), inp('name', 'Item', 120), inp('notes', 'Notes', 200),
                h('td', {}, h('button', { class: 'btn small danger', type: 'button', 'aria-label': `Remove ${it.name}`, onclick: () => { state.items.splice(i, 1); draw(); } }, 'Remove')));
            })))),
          h('button', { class: 'btn small', type: 'button', onclick: () => { state.items.push({ date, meal: 'Lunch', name: '', notes: '' }); draw(); } }, 'Add item')));
      }
    }

    body.push(h('div', { class: 'row' },
      h('button', { class: 'btn', type: 'button', onclick: () => { const d = state.range.from || today; state.items.push({ date: d, meal: 'Lunch', name: '', notes: '' }); state.selected = d; draw(); } }, 'Add a day'),
      h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        msg.textContent = '';
        const firstPublish = guideVisible() && !me.progress?.menu;
        try {
          const items = state.items.filter((i) => i.name.trim());
          const dec = {};
          for (const d of new Set(items.map((i) => i.date))) if (analysis[d]?.status === 'replace') dec[d] = decisionOf(d);
          const range = state.range.from && state.range.to ? { from: state.range.from, to: state.range.to } : undefined;
          const r = await api('/api/menu/publish', { method: 'POST', json: { items, decisions: dec, range } });
          state = null; decisions = {}; analysis = {}; sig = ''; err.textContent = '';
          const fresh = (await api('/api/menu')).items; published.splice(0, published.length, ...fresh);
          const parts = [`Added ${r.added} day${r.added === 1 ? '' : 's'}`];
          if (r.replaced) parts.push(`replaced ${r.replaced}`);
          if (r.kept) parts.push(`kept ${r.kept} as is`);
          if (r.excluded) parts.push(`left out ${r.excluded} item${r.excluded === 1 ? '' : 's'} outside the range`);
          editor.replaceChildren(h('p', { class: 'notice', role: 'status' }, `Published. ${parts.join(', ')}.`));
          await Promise.all([reloadCoverage(), refreshGuide()]);
          if (firstPublish) go('#/share');
        } catch (ex) { msg.textContent = ex.message; msg.className = 'error'; }
      } }, 'Publish menu'),
      state.isDraft ? h('button', { class: 'btn danger', type: 'button', onclick: async () => { await api('/api/menu/draft', { method: 'DELETE', json: {} }); state = null; draw(); refreshGuide(); } }, 'Discard') : null),
      msg);
    return h('div', {}, body);
  }

  root.append(h('h1', {}, 'Lunch menu'), covBox, editor, upload);
  covBox.replaceChildren(coverageView());
  draw();
  return root;
}
