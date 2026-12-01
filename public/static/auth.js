import { api, h, setCsrf } from './common.js';

// Sign-up (2 steps: account, then school) and log-in share one sheet over the blurred landing page.
let mode = location.pathname === '/signup' ? 'signup' : 'login';
const app = document.getElementById('app');
const email = h('input', { id: 'email', type: 'email', autocomplete: 'email', required: true, maxlength: 254 });
const pw = h('input', { id: 'pw', type: 'password', required: true, maxlength: 200 });
let step = 1, tzList = [];

const msgOf = () => h('p', { class: 'error', role: 'alert' });

function trap(sheet) {
  // Keep Tab inside the sheet. Escape does nothing, so typed data is never lost by accident; "Back to site" is explicit.
  sheet.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); return; }
    if (e.key !== 'Tab') return;
    const f = [...sheet.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])')].filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && (document.activeElement === first || !sheet.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (document.activeElement === last || !sheet.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
  });
}

function frame(title, lead, kids, withSteps) {
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sheet-title' },
    h('div', { class: 'sheet-top' }, h('a', { class: 'brand-link', href: '/' }, 'Lunch Feedback'), h('a', { class: 'close', href: '/' }, 'Back to site')),
    withSteps ? h('ol', { class: 'stepbar', 'aria-label': `Step ${step} of 2` },
      h('li', { class: step === 1 ? 'cur' : 'done', 'aria-current': step === 1 ? 'step' : null }, h('b', {}, '1'), 'Account'),
      h('li', { class: step === 2 ? 'cur' : '', 'aria-current': step === 2 ? 'step' : null }, h('b', {}, '2'), 'Your school')) : null,
    h('h1', { id: 'sheet-title' }, title), lead ? h('p', { class: 'sub' }, lead) : null, ...kids);
  trap(sheet);
  app.replaceChildren(sheet);
  return sheet;
}

function accountView() {
  const signup = mode === 'signup';
  const msg = msgOf();
  const submit = h('button', { class: 'btn primary block', type: 'submit' }, signup ? 'Continue' : 'Log in');
  pw.minLength = signup ? 10 : 1; pw.autocomplete = signup ? 'new-password' : 'current-password';
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault(); msg.textContent = ''; submit.disabled = true;
      try {
        await api('/api/' + mode, { method: 'POST', json: { email: email.value, password: pw.value } });
        if (signup) { await schoolStep(); } else location.href = '/admin';
      } catch (err) { msg.textContent = err.message; }
      submit.disabled = false;
    },
  },
    h('label', { for: 'email' }, 'Work email'), email,
    h('label', { for: 'pw' }, signup ? 'Password (at least 10 characters)' : 'Password'), pw,
    msg, submit);
  const toggle = h('p', { class: 'switch' }, signup ? 'Already have an account? ' : 'New here? ',
    h('button', { type: 'button', onclick: () => { mode = signup ? 'login' : 'signup'; history.replaceState(null, '', '/' + mode); document.title = 'Staff sign in - Lunch Feedback'; accountView(); } }, signup ? 'Log in' : 'Create an account'));
  frame(signup ? 'Create your free account' : 'Log in', signup ? 'Two quick steps and you can upload your first menu.' : 'Welcome back.', [form, toggle, signup ? h('p', { class: 'fine' }, 'Students never need an account.') : null], signup);
  email.focus();
}

async function schoolStep() {
  step = 2;
  const me = await api('/api/me'); setCsrf(me.csrf); tzList = me.timezones || [];
  const guess = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const msg = msgOf();
  const f = {
    name: h('input', { id: 'name', type: 'text', required: true, maxlength: 80, autocomplete: 'organization' }),
    city: h('input', { id: 'city', type: 'text', required: true, maxlength: 60 }),
    state: h('input', { id: 'state', type: 'text', maxlength: 40, placeholder: 'e.g. IL' }),
    tz: h('select', { id: 'tz' }, tzList.map((z) => h('option', { value: z, selected: z === guess }, z.replace(/_/g, ' ')))),
  };
  const submit = h('button', { class: 'btn primary block', type: 'submit' }, 'Create school');
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault(); msg.textContent = ''; submit.disabled = true;
      try {
        await api('/api/school', { method: 'POST', json: { name: f.name.value, city: f.city.value, state: f.state.value, timezone: f.tz.value } });
        location.href = '/admin';
      } catch (err) { msg.textContent = err.message; submit.disabled = false; }
    },
  },
    h('label', { for: 'name' }, 'School name'), f.name,
    h('label', { for: 'city' }, 'City'), f.city,
    h('label', { for: 'state' }, 'State (optional)'), f.state,
    h('label', { for: 'tz' }, 'Time zone'), f.tz,
    msg, submit);
  frame('Your school', 'Last step. Students get a link made from your school name.', [form, h('p', { class: 'fine' }, 'You can change the name later. The student link stays the same.')], true);
  f.name.focus();
}

(async () => {
  // Already signed in? A signed-in account without a school goes straight to step 2; one with a school goes to the app.
  try {
    const me = await api('/api/me');
    if (me.user) {
      setCsrf(me.csrf);
      if (me.school) { location.href = '/admin'; return; }
      mode = 'signup'; await schoolStep(); return;
    }
  } catch { /* fall through to the form */ }
  accountView();
})();
