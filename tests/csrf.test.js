import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, setupSchool, Client } from './helpers.js';

test('state-changing staff requests need the CSRF token', async () => {
  const app = await startApp();
  try {
    const { c } = await setupSchool(app);
    const noToken = await c.req('/api/menu/publish', { method: 'POST', json: { items: [] }, csrf: false });
    assert.equal(noToken.status, 403);
    const wrong = await c.req('/api/menu/publish', { method: 'POST', json: { items: [] }, headers: { 'X-CSRF-Token': 'nope' }, csrf: false });
    assert.equal(wrong.status, 403);
    const ok = await c.req('/api/menu/publish', { method: 'POST', json: { items: [] } });
    assert.equal(ok.status, 400); // passed CSRF; fails validation (nothing to publish)
    // also PATCH/DELETE/PUT
    for (const [m, p] of [['PATCH', '/api/school'], ['DELETE', '/api/menu/draft'], ['PUT', '/api/menu/draft'], ['POST', '/api/logout']]) {
      assert.equal((await c.req(p, { method: m, json: {}, csrf: false })).status, 403, `${m} ${p}`);
    }
  } finally { await app.close(); }
});

test('cross-origin requests are rejected, even with a valid token', async () => {
  const app = await startApp();
  try {
    const { c } = await setupSchool(app);
    const r = await c.req('/api/school', { method: 'PATCH', json: { name: 'Hacked School' }, headers: { Origin: 'https://evil.example' } });
    assert.equal(r.status, 403);
    const sfs = await c.req('/api/school', { method: 'PATCH', json: { name: 'Hacked School' }, headers: { 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(sfs.status, 403);
    const same = await c.req('/api/school', { method: 'PATCH', json: { name: 'Renamed School' }, headers: { Origin: app.base } });
    assert.equal(same.status, 200);
    assert.equal(app.db.prepare('SELECT slug FROM schools').get().slug, 'lincoln-high-school', 'slug is stable on rename');
  } finally { await app.close(); }
});

test('anonymous POSTs (login, signup, feedback) must be JSON and same-origin', async () => {
  const app = await startApp();
  try {
    const c = new Client(app.base);
    const form = await fetch(app.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=a&password=b' });
    assert.equal(form.status, 415);
    const plain = await fetch(app.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
    assert.equal(plain.status, 415);
    const cross = await c.req('/api/login', { method: 'POST', json: { email: 'a@b.test', password: 'x' }, headers: { Origin: 'https://evil.example' } });
    assert.equal(cross.status, 403);
  } finally { await app.close(); }
});

test('security headers: strict CSP, no inline script allowance', async () => {
  const app = await startApp();
  try {
    const res = await fetch(app.base + '/');
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.ok(!/unsafe-inline|unsafe-eval/.test(csp));
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    for (const page of ['/', '/login', '/signup', '/admin', '/lincoln']) {
      const t = await (await fetch(app.base + page)).text();
      assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(t), `inline script in ${page}`);
      assert.ok(!/\sstyle="/i.test(t) && !/\son\w+="/i.test(t), `inline style/handler in ${page}`);
    }
  } finally { await app.close(); }
});

test('upload size and type limits', async () => {
  const app = await startApp({ overrides: { maxUploadBytes: 2048 } });
  try {
    const { c } = await setupSchool(app);
    const mk = (data, filename) => { const f = new FormData(); f.append('file', new Blob([data]), filename); return f; };
    const big = await c.req('/api/menu/parse', { method: 'POST', form: mk(Buffer.alloc(100_000, 65), 'big.txt') });
    assert.equal(big.status, 413);
    const exe = await c.req('/api/menu/parse', { method: 'POST', form: mk(Buffer.from([0x4d, 0x5a, 0, 0, 0, 0]), 'x.exe') });
    assert.equal(exe.status, 415);
    const empty = await c.req('/api/menu/parse', { method: 'POST', form: new FormData() });
    assert.equal(empty.status, 400);
    const ok = await c.req('/api/menu/parse', { method: 'POST', form: mk('Mon 12/7: Pizza, Salad', 'm.txt') });
    assert.equal(ok.status, 201);
    assert.equal(ok.data.draft.items.length, 2);
  } finally { await app.close(); }
});
