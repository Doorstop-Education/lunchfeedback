import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, hashIp } from '../src/security.js';
import { startApp, Client } from './helpers.js';

test('scrypt hashing: salted, verifiable, wrong password fails', async () => {
  const a = await hashPassword('correct-horse-battery'), b = await hashPassword('correct-horse-battery');
  assert.notEqual(a, b);
  assert.match(a, /^scrypt\$16384\$8\$1\$/);
  assert.ok(await verifyPassword('correct-horse-battery', a));
  assert.ok(!(await verifyPassword('wrong', a)));
});

test('IP hash rotates daily and is not the raw IP', () => {
  const d1 = hashIp('1.2.3.4', 's', new Date('2026-11-30T10:00:00Z')), d1b = hashIp('1.2.3.4', 's', new Date('2026-11-30T23:00:00Z'));
  const d2 = hashIp('1.2.3.4', 's', new Date('2026-12-01T01:00:00Z'));
  assert.equal(d1, d1b); assert.notEqual(d1, d2); assert.ok(!d1.includes('1.2.3.4'));
});

test('signup sets an httpOnly SameSite=Lax session cookie; login/logout work', async () => {
  const app = await startApp();
  try {
    const c = new Client(app.base);
    const res = await c.req('/api/signup', { method: 'POST', json: { email: 'Cook@School.test', password: 'correct-horse-battery' }, raw: true });
    assert.equal(res.status, 201);
    const sc = res.headers.getSetCookie()[0];
    assert.match(sc, /^sid=/); assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Lax/);
    const stored = app.db.prepare('SELECT email, pass_hash FROM users').get();
    assert.equal(stored.email, 'cook@school.test');
    assert.ok(stored.pass_hash.startsWith('scrypt$'));
    assert.ok(!app.db.prepare('SELECT id_hash FROM sessions').get().id_hash.includes(c.cookies.sid), 'session id is stored hashed');
    await c.refresh();
    assert.equal((await c.req('/api/me')).data.user.email, 'cook@school.test');

    assert.equal((await c.req('/api/logout', { method: 'POST', json: {} })).status, 200);
    assert.equal((await c.req('/api/me')).data.user, null);

    const bad = await c.req('/api/login', { method: 'POST', json: { email: 'cook@school.test', password: 'nope-nope-nope' } });
    assert.equal(bad.status, 401);
    const unknown = await c.req('/api/login', { method: 'POST', json: { email: 'who@school.test', password: 'nope-nope-nope' } });
    assert.equal(unknown.status, 401);
    assert.equal(unknown.data.error, bad.data.error);
    const good = await c.req('/api/login', { method: 'POST', json: { email: 'cook@school.test', password: 'correct-horse-battery' } });
    assert.equal(good.status, 200);
    assert.ok((await c.refresh()).user);
  } finally { await app.close(); }
});

test('signup validation and duplicates', async () => {
  const app = await startApp();
  try {
    const c = new Client(app.base);
    assert.equal((await c.req('/api/signup', { method: 'POST', json: { email: 'bad', password: 'correct-horse-battery' } })).status, 400);
    assert.equal((await c.req('/api/signup', { method: 'POST', json: { email: 'a@b.test', password: 'short' } })).status, 400);
    assert.equal((await c.req('/api/signup', { method: 'POST', json: { email: 'a@b.test', password: 'correct-horse-battery' } })).status, 201);
    assert.equal((await c.req('/api/signup', { method: 'POST', json: { email: 'A@B.test', password: 'correct-horse-battery' } })).status, 409);
  } finally { await app.close(); }
});

test('staff endpoints require login; login attempts are rate limited', async () => {
  const app = await startApp({ overrides: { limits: { auth: { max: 3, windowMs: 60000 } } } });
  try {
    const c = new Client(app.base);
    assert.equal((await c.req('/api/stats')).status, 401);
    assert.equal((await c.req('/api/menu')).status, 401);
    let last;
    for (let i = 0; i < 5; i++) last = await c.req('/api/login', { method: 'POST', json: { email: 'x@y.test', password: 'whatever-long' } });
    assert.equal(last.status, 429);
    assert.ok(last.headers.get('retry-after'));
  } finally { await app.close(); }
});

test('one staff user cannot read or modify another school', async () => {
  const app = await startApp();
  try {
    const { setupSchool, publishWeek } = await import('./helpers.js');
    const a = await setupSchool(app, { email: 'a@x.test' }), b = await setupSchool(app, { email: 'b@x.test' });
    await publishWeek(a.c, [{ date: '2026-11-30', meal: 'Lunch', name: 'Pizza', notes: '' }]);
    assert.equal((await b.c.req('/api/menu')).data.items.length, 0);
    const pub = await fetch(`${app.base}/api/public/${a.slug}`).then((r) => r.json());
    const fb = await fetch(`${app.base}/api/public/${a.slug}/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ item_id: pub.items[0].id, rating: 5, comment: 'hi there' }) });
    assert.equal(fb.status, 200);
    const cid = app.db.prepare('SELECT id FROM feedback').get().id;
    assert.equal((await b.c.req(`/api/comments/${cid}/hide`, { method: 'POST', json: { hidden: true } })).status, 404);
    assert.equal((await a.c.req(`/api/comments/${cid}/hide`, { method: 'POST', json: { hidden: true } })).status, 200);
  } finally { await app.close(); }
});
