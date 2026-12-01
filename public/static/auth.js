import { api, h } from './common.js';

const mode = location.pathname === '/signup' ? 'signup' : 'login';
const app = document.getElementById('app');
const msg = h('p', { class: 'error', role: 'alert' });
const email = h('input', { id: 'email', type: 'email', autocomplete: 'email', required: true, maxlength: 254 });
const pw = h('input', { id: 'pw', type: 'password', required: true, minlength: mode === 'signup' ? 10 : 1, maxlength: 200, autocomplete: mode === 'signup' ? 'new-password' : 'current-password' });
const form = h('form', {
  onsubmit: async (e) => {
    e.preventDefault();
    msg.textContent = '';
    try {
      await api('/api/' + mode, { method: 'POST', json: { email: email.value, password: pw.value } });
      location.href = '/admin';
    } catch (err) { msg.textContent = err.message; }
  },
},
  h('label', { for: 'email' }, 'Work email'), email,
  h('label', { for: 'pw' }, mode === 'signup' ? 'Password (at least 10 characters)' : 'Password'), pw,
  msg,
  h('button', { class: 'btn primary block', type: 'submit' }, mode === 'signup' ? 'Create account' : 'Log in'));
app.replaceChildren(
  h('p', {}, h('a', { class: 'brand-link', href: '/' }, 'Lunch Feedback')),
  h('h1', {}, mode === 'signup' ? 'Create staff account' : 'Staff log in'),
  form,
  h('p', {}, mode === 'signup' ? h('a', { href: '/login' }, 'Already have an account? Log in') : h('a', { href: '/signup' }, 'New here? Create an account')));
