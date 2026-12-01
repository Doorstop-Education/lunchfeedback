import { api, h, setCsrf } from './common.js';
import { menuView } from './admin-menu.js';
import { dashboardView } from './admin-dash.js';
import { guideHost, reopenGuide } from './onboarding.js';

const app = document.getElementById('app');
let me;

const NAV = [['#/', 'Dashboard'], ['#/menu', 'Menu'], ['#/share', 'Flyer & link'], ['#/settings', 'Settings']];

async function boot() {
  me = await api('/api/me');
  if (!me.user) { location.href = '/login'; return; }
  setCsrf(me.csrf);
  window.addEventListener('hashchange', route);
  route();
}

function shell(content) {
  const cur = location.hash || '#/';
  app.replaceChildren(
    h('header', { class: 'topbar' }, h('div', { class: 'wide' },
      h('strong', {}, me.school?.name || 'Lunch Feedback'),
      me.school ? h('nav', { 'aria-label': 'Sections' }, NAV.map(([href, label]) => h('a', { href, 'aria-current': cur === href ? 'page' : null }, label))) : h('span'),
      h('div', { class: 'tools' },
        me.school ? h('button', { class: 'link', type: 'button', onclick: () => reopenGuide() }, 'Help') : null,
        h('button', { class: 'link', type: 'button', onclick: async () => { await api('/api/logout', { method: 'POST', json: {} }); location.href = '/'; } }, 'Log out')))),
    h('main', { class: 'wide', id: 'main' }, me.school ? guideHost(me) : null, content));
}

async function route() {
  if (!me.school) return setup();
  const hash = location.hash || '#/';
  try {
    { const fresh = await api('/api/me'); me.onboarding = fresh.onboarding; me.progress = fresh.progress; }
    if (hash === '#/menu') shell(await menuView(me, shell, route));
    else if (hash === '#/share') shell(share());
    else if (hash === '#/settings') shell(settings());
    else shell(await dashboardView(me));
  } catch (e) {
    if (e.status === 401) location.href = '/login';
    else shell(h('p', { class: 'error', role: 'alert' }, e.message));
  }
}

function setup() {
  const err = h('p', { class: 'error', role: 'alert' });
  const f = {
    name: h('input', { id: 'name', type: 'text', required: true, maxlength: 80, autocomplete: 'organization' }),
    city: h('input', { id: 'city', type: 'text', required: true, maxlength: 60 }),
    state: h('input', { id: 'state', type: 'text', maxlength: 40, placeholder: 'e.g. IL' }),
    tz: h('select', { id: 'tz' }, me.timezones.map((z) => h('option', { value: z }, z.replace('_', ' ')))),
  };
  shell(h('div', { class: 'wrap narrow' },
    h('h1', {}, 'Set up your school'),
    h('p', {}, 'Students will use a link made from your school name.'),
    h('form', {
      onsubmit: async (e) => {
        e.preventDefault(); err.textContent = '';
        try {
          const r = await api('/api/school', { method: 'POST', json: { name: f.name.value, city: f.city.value, state: f.state.value, timezone: f.tz.value } });
          me = await api('/api/me'); setCsrf(me.csrf);
          location.hash = '#/'; route();
          void r;
        } catch (ex) { err.textContent = ex.message; }
      },
    },
      h('label', { for: 'name' }, 'School name'), f.name,
      h('label', { for: 'city' }, 'City'), f.city,
      h('label', { for: 'state' }, 'State (optional)'), f.state,
      h('label', { for: 'tz' }, 'Time zone'), f.tz,
      err, h('button', { class: 'btn primary block', type: 'submit' }, 'Create school'))));
}

function share() {
  const url = me.school.url;
  const slugPath = '/' + me.school.slug;
  const copied = h('span', { class: 'small', role: 'status' });
  return h('div', {},
    h('h1', {}, 'Share with students'),
    h('p', { class: 'sharelink' }, h('a', { href: slugPath, target: '_blank', rel: 'noopener' }, url)),
    h('div', { class: 'row' },
      h('button', { class: 'btn', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(url); copied.textContent = 'Copied'; } catch { copied.textContent = 'Select the link and copy it.'; } } }, 'Copy link'), copied),
    h('h2', {}, 'Printable flyer'),
    h('p', {}, 'A large QR code, the short link and a one-line call to action. Use Print in the flyer page (choose "Save as PDF" for a file). The two-per-page option makes table tents.'),
    h('div', { class: 'row' },
      h('a', { class: 'btn primary', href: `${slugPath}/flyer?size=letter`, target: '_blank', rel: 'noopener' }, 'Flyer - US Letter'),
      h('a', { class: 'btn primary', href: `${slugPath}/flyer?size=a4`, target: '_blank', rel: 'noopener' }, 'Flyer - A4'),
      h('a', { class: 'btn', href: `${slugPath}/flyer?size=letter&layout=2up`, target: '_blank', rel: 'noopener' }, 'Two per page'),
      h('a', { class: 'btn', href: `${slugPath}/flyer.svg?download=1`, download: '' }, 'Download SVG')),
    h('img', { class: 'preview', src: `${slugPath}/flyer.svg`, alt: `Preview of the flyer for ${me.school.name}` }));
}

function settings() {
  const err = h('p', { class: 'error', role: 'alert' }), ok = h('p', { role: 'status' });
  const s = me.school;
  const f = {
    name: h('input', { id: 'name', type: 'text', maxlength: 80, value: s.name }),
    city: h('input', { id: 'city', type: 'text', maxlength: 60, value: s.city }),
    state: h('input', { id: 'state', type: 'text', maxlength: 40, value: s.state }),
    tz: h('select', { id: 'tz' }, me.timezones.map((z) => h('option', { value: z, selected: z === s.timezone }, z.replace('_', ' ')))),
  };
  return h('div', { class: 'wrap narrow' }, h('h1', {}, 'School settings'),
    h('p', { class: 'small' }, `Survey link: ${s.url} (it never changes, even if you rename the school, so printed flyers keep working).`),
    h('form', {
      onsubmit: async (e) => {
        e.preventDefault(); err.textContent = ''; ok.textContent = '';
        try {
          await api('/api/school', { method: 'PATCH', json: { name: f.name.value, city: f.city.value, state: f.state.value, timezone: f.tz.value } });
          me = await api('/api/me'); setCsrf(me.csrf); ok.textContent = 'Saved.';
        } catch (ex) { err.textContent = ex.message; }
      },
    },
      h('label', { for: 'name' }, 'School name'), f.name, h('label', { for: 'city' }, 'City'), f.city,
      h('label', { for: 'state' }, 'State'), f.state, h('label', { for: 'tz' }, 'Time zone'), f.tz,
      err, ok, h('button', { class: 'btn primary block', type: 'submit' }, 'Save')),
    h('p', { class: 'small' }, `Menu parser: ${me.parser}. Signed in as ${me.user.email}.`));
}

boot();
