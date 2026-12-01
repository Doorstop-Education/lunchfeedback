import { api, h } from './common.js';

// Staff setup guide, stored per account (PATCH /api/me/onboarding). The step follows real server state
// (menu read, menu published, flyer opened), so it advances on its own. Skippable; reopened from Help.
const STEPS = [
  { title: 'Upload your first menu', text: 'Upload a PDF, photo, spreadsheet or pasted text. An AI turns it into dated items. No menu handy? Use the sample menu.', go: '#/menu' },
  { title: 'Review and publish', text: 'Check the dates and items, fix anything that is wrong, then publish. Students see the menu right away.', go: '#/menu', action: 'Go to review' },
  { title: 'Print your flyer', text: 'Print the QR flyer or save it as a file, and post it where students line up for lunch.', go: '#/share', action: 'Open flyer and link' },
  { title: 'Read the dashboard', text: 'It shows average ratings, the most and least liked items, and what students wrote. Use Hide on any comment you do not want in reports.', go: '#/', action: 'Open dashboard' },
];
const FLASH = [null, 'Menu read. Next: review the items and publish.', 'Menu published. Next: print your flyer.', 'Flyer opened. Next: see what the dashboard shows.'];

let me = null, host = null, flash = null, flashAt = 0;
const state = () => me.onboarding;
const derived = () => (me.progress?.menu && me.progress?.flyer ? 3 : me.progress?.menu ? 2 : me.progress?.draft ? 1 : 0);
const stepNow = () => Math.min(Math.max(state().step, derived()), STEPS.length - 1);
export const guideVisible = () => !!(me?.school && !state().skipped && !state().done);

async function save(change) {
  try {
    const r = await api('/api/me/onboarding', { method: 'PATCH', json: change });
    me.onboarding = r.onboarding; me.progress = r.progress;
  } catch { Object.assign(me.onboarding, change); } // setup help must never block the page
  draw();
}

export function go(hash) { if (location.hash === hash || (hash === '#/' && !location.hash)) window.dispatchEvent(new HashChangeEvent('hashchange')); else location.hash = hash; }

/** Re-reads progress from the server and moves the guide on if a step's condition is now met. */
export async function refreshGuide() {
  if (!me?.school) return;
  const before = stepNow();
  try { const f = await api('/api/me'); me.onboarding = f.onboarding; me.progress = f.progress; } catch { return; }
  const now = stepNow();
  if (now > before) { flash = FLASH[now]; flashAt = Date.now(); }
  if (now > state().step) await save({ step: now }); else draw();
}

/** Returns the container to place at the top of each staff page. */
export function guideHost(meRef) {
  me = meRef;
  if (Date.now() - flashAt > 20000) flash = null; // the confirmation survives the page change that follows it
  host = h('div');
  draw();
  if (guideVisible() && !state().introSeen) save({ introSeen: true });
  return host;
}

export const reopenGuide = () => { flash = null; return save({ skipped: false, done: false, step: 0, introSeen: true }); };
window.addEventListener('focus', () => { if (guideVisible()) refreshGuide(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && guideVisible()) refreshGuide(); });

function draw() {
  if (!host) return;
  host.replaceChildren(guideVisible() ? card() : '');
}

function card() {
  const i = stepNow(), s = STEPS[i], last = i === STEPS.length - 1;
  const uploadOwn = h('button', { class: 'btn primary', type: 'button', onclick: () => { go('#/menu'); setTimeout(() => document.getElementById('file')?.focus(), 300); } }, 'Upload my own menu');
  const sample = h('button', { class: 'btn', type: 'button', onclick: async () => {
    try { await api('/api/menu/sample', { method: 'POST', json: {} }); } catch { /* the menu page shows any problem */ }
    await refreshGuide(); go('#/menu');
  } }, 'Use the sample menu');
  const primary = i === 0 ? [uploadOwn, sample] : [h('button', { class: 'btn primary', type: 'button', onclick: () => go(s.go) }, s.action)];
  return h('section', { class: 'guide', 'aria-labelledby': 'guide-title' },
    h('p', { class: 'guide-count' }, `Setup guide: step ${i + 1} of ${STEPS.length}`),
    h('ol', { class: 'dots', 'aria-hidden': 'true' }, STEPS.map((_, k) => h('li', { class: k < i ? 'done' : k === i ? 'cur' : '' }))),
    flash ? h('p', { class: 'guide-flash', role: 'status' }, flash) : null,
    h('h2', { id: 'guide-title' }, s.title),
    h('p', {}, s.text),
    h('div', { class: 'row' }, ...primary,
      last ? h('button', { class: 'btn', type: 'button', onclick: () => save({ done: true, introSeen: true }) }, 'Finish') : null,
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn text small', type: 'button', onclick: () => save({ skipped: true, introSeen: true }) }, 'Skip'),
      h('button', { class: 'btn text small', type: 'button', onclick: () => save({ skipped: true, done: true, introSeen: true }) }, "Don't show again")));
}
