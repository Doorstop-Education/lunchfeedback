import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

export async function startApp({ now = new Date('2026-11-30T18:00:00Z'), overrides = {} } = {}) {
  const clock = { now };
  const { limits: lim, ...rest } = overrides;
  const config = loadConfig({ PARSER: 'mock', APP_SECRET: 'test-secret' }, { limits: { ...loadConfig({}).limits, auth: { max: 1000, windowMs: 1000 }, signup: { max: 1000, windowMs: 1000 }, ...lim }, ...rest });
  const db = openDb(':memory:');
  const { server, limiter } = createApp({ config, db, now: () => clock.now });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, db, config, clock, limiter, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); db.close(); }) };
}

/** Minimal fetch wrapper with a cookie jar and CSRF handling. */
export class Client {
  constructor(base) { this.base = base; this.cookies = {}; this.csrf = null; }
  async req(path, { method = 'GET', json, form, headers = {}, csrf = true, raw = false } = {}) {
    const h = { ...headers };
    const cookie = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) h.Cookie = cookie;
    let body;
    if (json !== undefined) { h['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
    if (form) body = form;
    if (csrf && this.csrf && method !== 'GET') h['X-CSRF-Token'] = this.csrf;
    const res = await fetch(this.base + path, { method, headers: h, body, redirect: 'manual' });
    for (const sc of res.headers.getSetCookie()) {
      const [kv] = sc.split(';'); const i = kv.indexOf('=');
      const v = kv.slice(i + 1);
      if (/Max-Age=0/i.test(sc)) delete this.cookies[kv.slice(0, i)]; else this.cookies[kv.slice(0, i)] = v;
    }
    if (raw) return res;
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  }
  async signup(email = 'cook@school.test', password = 'correct-horse-battery') {
    const r = await this.req('/api/signup', { method: 'POST', json: { email, password } });
    await this.refresh();
    return r;
  }
  async refresh() { const me = await this.req('/api/me'); this.csrf = me.data.csrf || null; return me.data; }
}

export async function setupSchool(app, { name = 'Lincoln High School', city = 'Springfield', email } = {}) {
  const c = new Client(app.base);
  await c.signup(email);
  const r = await c.req('/api/school', { method: 'POST', json: { name, city, state: 'IL', timezone: 'America/Chicago' } });
  return { c, slug: r.data.school?.slug, res: r };
}

export async function publishWeek(c, items) {
  return c.req('/api/menu/publish', { method: 'POST', json: { items } });
}
