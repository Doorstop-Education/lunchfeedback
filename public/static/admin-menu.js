import { api, h, fmtDate } from './common.js';
import { guideVisible, refreshGuide, go } from './onboarding.js';

const longDate = (d) => fmtDate(d, { weekday: 'long', month: 'short', day: 'numeric' });

export async function menuView(me) {
  const [{ draft }, pub, cov0] = await Promise.all([api('/api/menu/draft'), api('/api/menu'), api('/api/menu/coverage')]);
  const published = pub.items;
  let cov = cov0;
  const root = h('div');
  const err = h('p', { class: 'error', role: 'alert' });
  let state = draft ? { items: draft.items, warnings: draft.warnings, source: draft.sourceName, isDraft: true } : null;
  let analysis = draft?.analysis || {};
  let decisions = {};
  let sig = '';

  const text = h('textarea', { id: 'paste', rows: 5, maxlength: 100000, placeholder: 'Or paste the menu here, e.g.\nMon 12/1: Cheese pizza, Salad, Fruit cup' });
  const file = h('input', { id: 'file', type: 'file', accept: '.pdf,.png,.jpg,.jpeg,.webp,.gif,.docx,.xlsx,.csv,.tsv,.txt,image/*,application/pdf' });
  const go1 = h('button', { class: 'btn primary', type: 'submit' }, 'Read the menu');
  const upload = h('form', {
    id: 'upload',
    onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      if (!file.files[0] && !text.value.trim()) { err.textContent = 'Choose a file or paste the menu text.'; return; }
      const fd = new FormData();
      if (file.files[0]) fd.append('file', file.files[0]);
      if (text.value.trim()) fd.append('text', text.value);
      go1.disabled = true; go1.textContent = 'Reading... this can take up to a minute';
      try {
        const r = await api('/api/menu/parse', { method: 'POST', form: fd });
        state = { items: r.draft.items, warnings: r.draft.warnings, source: r.draft.sourceName, isDraft: true };
        analysis = r.draft.analysis || {}; decisions = {}; sig = '';
        draw(); editor.scrollIntoView({ behavior: 'smooth' });
        refreshGuide();
      } catch (ex) { err.textContent = ex.message; }
      go1.disabled = false; go1.textContent = 'Read the menu';
    },
  },
    h('h2', { id: 'upload-h' }, 'Upload next menu'),
    h('label', { for: 'file' }, 'Menu file (PDF, photo, Word, Excel, CSV, or text)'), file,
    h('p', { class: 'small' }, `Up to 10 MB. New dates are added. Dates that already have a menu are shown for you to replace or keep.${me.parser === 'mock' ? ' (Demo mode: files are not read; pasted text and CSV work.)' : ''}`),
    h('label', { for: 'paste' }, 'Or paste text'), text,
    h('div', { class: 'row' }, go1), err);

  const covBox = h('div');
  const editor = h('div');
  const pubList = h('div');

  // ----- coverage -----
  function coverageView() {
    const weeks = [];
    for (let i = 0; i < cov.days.length; i += 7) weeks.push(cov.days.slice(i, i + 7).filter((d) => !d.weekend));
    const gaps = new Set(cov.gaps);
    const status = cov.lastDate
      ? `Menu runs out on ${fmtDate(cov.lastDate, { weekday: 'long', month: 'short', day: 'numeric' })}.`
      : 'No upcoming menu is published.';
    const extra = cov.gaps.length ? ` ${cov.gaps.length} school day${cov.gaps.length === 1 ? '' : 's'} before then ${cov.gaps.length === 1 ? 'has' : 'have'} no menu.` : '';
    return h('section', { 'aria-labelledby': 'cov-h' },
      h('div', { class: 'cov-head' },
        h('div', {}, h('h2', { id: 'cov-h', class: 'flush' }, 'Menu coverage'), h('p', { class: 'cov-status' }, status + extra)),
        h('button', { class: 'btn primary', type: 'button', onclick: () => { upload.scrollIntoView({ behavior: 'smooth' }); setTimeout(() => file.focus(), 250); } }, 'Upload next menu')),
      h('div', { class: 'cal', role: 'table', 'aria-label': 'Next four weeks of school days' },
        h('div', { class: 'cal-row cal-head', role: 'row' }, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((d) => h('span', { role: 'columnheader' }, d))),
        weeks.map((w) => h('div', { class: 'cal-row', role: 'row' }, w.map((d) => {
          const past = d.date < cov.today;
          const cls = 'cal-day' + (d.has ? ' has' : '') + (gaps.has(d.date) ? ' gap' : '') + (d.date === cov.today ? ' today' : '') + (past ? ' past' : '');
          const label = `${longDate(d.date)}: ${d.has ? `${d.count} items` : gaps.has(d.date) ? 'no menu (gap)' : 'no menu'}`;
          return h('span', { class: cls, role: 'cell', 'aria-label': label, title: label }, h('b', {}, String(Number(d.date.slice(8)))), h('i', { 'aria-hidden': 'true' }, d.has ? `${d.count}` : ''));
        })))),
      h('p', { class: 'small cal-key' }, 'Shaded days have a menu. Dashed days are gaps before the menu ends.'));
  }

  async function reloadCoverage() {
    cov = await api('/api/menu/coverage'); covBox.replaceChildren(coverageView());
  }

  // ----- review -----
  function datesSig() { return [...new Set(state.items.map((i) => i.date))].sort().join(','); }
  async function reanalyze() {
    if (!state) return;
    const s = datesSig();
    if (s === sig) return;
    sig = s;
    try {
      const r = await api('/api/menu/analyze', { method: 'POST', json: { items: state.items } });
      analysis = r.analysis;
      if (state) editor.replaceChildren(editorView());
    } catch { /* the review still works without the hints */ }
  }
  function draw() {
    editor.replaceChildren(state ? editorView() : '');
    pubList.replaceChildren(publishedView());
    reanalyze();
  }

  const decisionOf = (d) => decisions[d] || analysis[d]?.defaultDecision || 'replace';

  function dayNotes(date) {
    const a = analysis[date];
    if (!a) return [];
    const out = [];
    if (a.past) out.push('This date is in the past.');
    if (a.far) out.push('This date is more than 60 days ahead. Check the month.');
    if (a.weekend) out.push('This date is a weekend.');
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

  function editorView() {
    const groups = new Map();
    state.items.forEach((it, idx) => { if (!groups.has(it.date)) groups.set(it.date, []); groups.get(it.date).push(idx); });
    const msg = h('p', { role: 'status' });
    const body = [h('h2', {}, 'Review before publishing'),
      h('p', {}, `From ${state.source}. Fix any dates or items, then publish. Students see it right away.`),
      ...state.warnings.map((w) => h('p', { class: 'warn' }, w))];
    for (const [date, idxs] of groups) {
      body.push(h('section', { class: 'card' },
        h('div', { class: 'row' }, h('label', { for: `d-${date}` }, 'Date'),
          h('input', { id: `d-${date}`, type: 'date', value: date, onchange: (e) => { if (e.target.value) { const old = decisions[date]; idxs.forEach((i) => (state.items[i].date = e.target.value)); delete decisions[date]; void old; draw(); } } }),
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
    body.push(h('div', { class: 'row' },
      h('button', { class: 'btn', type: 'button', onclick: () => { state.items.push({ date: new Date().toISOString().slice(0, 10), meal: 'Lunch', name: '', notes: '' }); draw(); } }, 'Add a day'),
      h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        msg.textContent = '';
        const firstPublish = guideVisible() && !me.progress?.menu;
        try {
          const items = state.items.filter((i) => i.name.trim());
          const dec = {};
          for (const d of new Set(items.map((i) => i.date))) if (analysis[d]?.status === 'replace') dec[d] = decisionOf(d);
          const r = await api('/api/menu/publish', { method: 'POST', json: { items, decisions: dec } });
          state = null; decisions = {}; analysis = {}; sig = ''; err.textContent = '';
          const fresh = (await api('/api/menu')).items; published.splice(0, published.length, ...fresh);
          const parts = [`Added ${r.added} day${r.added === 1 ? '' : 's'}`];
          if (r.replaced) parts.push(`replaced ${r.replaced}`);
          if (r.kept) parts.push(`kept ${r.kept} as is`);
          editor.replaceChildren(); pubList.replaceChildren(h('p', { class: 'notice', role: 'status' }, `Published. ${parts.join(', ')}.`), publishedView());
          await Promise.all([reloadCoverage(), refreshGuide()]);
          if (firstPublish) go('#/share');
        } catch (ex) { msg.textContent = ex.message; msg.className = 'error'; }
      } }, 'Publish menu'),
      state.isDraft ? h('button', { class: 'btn danger', type: 'button', onclick: async () => { await api('/api/menu/draft', { method: 'DELETE', json: {} }); state = null; draw(); refreshGuide(); } }, 'Discard') : null),
      msg);
    return h('div', {}, body);
  }

  function publishedView() {
    const byDate = new Map();
    for (const it of published) { if (!byDate.has(it.date)) byDate.set(it.date, []); byDate.get(it.date).push(it); }
    if (!byDate.size) return h('p', {}, 'No published menu yet.');
    return h('div', {}, h('h2', {}, 'Published menu'),
      [...byDate].reverse().map(([date, items]) => h('div', { class: 'card' }, h('strong', {}, longDate(date)),
        h('p', {}, items.map((i) => i.name).join(', ')),
        h('button', { class: 'btn small', type: 'button', onclick: () => { state = { items: items.map(({ date: d, meal, name, notes }) => ({ date: d, meal, name, notes })), warnings: [], source: 'the published menu', isDraft: false }; analysis = {}; sig = ''; decisions = {}; draw(); editor.scrollIntoView(); } }, 'Edit'))));
  }

  root.append(h('h1', {}, 'Lunch menu'), covBox, editor, upload, pubList);
  covBox.replaceChildren(coverageView());
  draw();
  return root;
}
