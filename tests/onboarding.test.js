import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, setupSchool, publishWeek, Client } from './helpers.js';

test('onboarding state defaults, saves per account and persists across logins', async () => {
  const app = await startApp();
  try {
    const { c } = await setupSchool(app);
    const me = await c.refresh();
    assert.deepEqual(me.onboarding, { introSeen: false, step: 0, skipped: false, done: false, flyerOpened: false });
    assert.deepEqual(me.progress, { draft: false, menu: false, flyer: false });

    const r = await c.req('/api/me/onboarding', { method: 'PATCH', json: { introSeen: true, step: 3 } });
    assert.equal(r.status, 200);
    assert.equal(r.data.onboarding.step, 3);
    assert.equal(r.data.onboarding.introSeen, true);
    const skip = await c.req('/api/me/onboarding', { method: 'PATCH', json: { skipped: true } });
    assert.equal(skip.data.onboarding.step, 3, 'unrelated fields are kept');
    assert.equal(skip.data.onboarding.skipped, true);

    const again = new Client(app.base);
    const login = await again.req('/api/login', { method: 'POST', json: { email: 'cook@school.test', password: 'correct-horse-battery' } });
    assert.equal(login.status, 200);
    const me2 = await again.refresh();
    assert.equal(me2.onboarding.step, 3);
    assert.equal(me2.onboarding.skipped, true);

    // reopen from Help
    const reopen = await again.req('/api/me/onboarding', { method: 'PATCH', json: { skipped: false, done: false, step: 0 } });
    assert.equal(reopen.data.onboarding.skipped, false);
    assert.equal(reopen.data.onboarding.step, 0);
  } finally { await app.close(); }
});

test('onboarding state is separate for each account', async () => {
  const app = await startApp();
  try {
    const a = await setupSchool(app, { email: 'a@school.test' });
    const b = await setupSchool(app, { name: 'Roosevelt Middle School', email: 'b@school.test' });
    await a.c.req('/api/me/onboarding', { method: 'PATCH', json: { done: true, step: 3 } });
    const meB = await b.c.refresh();
    assert.equal(meB.onboarding.done, false);
    assert.equal(meB.onboarding.step, 0);
  } finally { await app.close(); }
});

test('onboarding PATCH validates input, needs a session and the CSRF token', async () => {
  const app = await startApp();
  try {
    const anon = new Client(app.base);
    assert.equal((await anon.req('/api/me/onboarding', { method: 'PATCH', json: { done: true } })).status, 401);
    const { c } = await setupSchool(app);
    assert.equal((await c.req('/api/me/onboarding', { method: 'PATCH', json: { done: true }, csrf: false })).status, 403);
    for (const bad of [{ step: 4 }, { step: 9 }, { step: -1 }, { step: 1.5 }, { step: '2' }, { done: 'yes' }, { skipped: 1 }]) {
      assert.equal((await c.req('/api/me/onboarding', { method: 'PATCH', json: bad })).status, 400, JSON.stringify(bad));
    }
    // unknown keys are ignored, not stored
    const r = await c.req('/api/me/onboarding', { method: 'PATCH', json: { evil: 'x', done: true } });
    assert.equal(r.status, 200);
    assert.equal('evil' in r.data.onboarding, false);
    assert.equal((await c.req('/api/me/onboarding', { method: 'PATCH', json: { done: true }, headers: { Origin: 'https://evil.example' } })).status, 403);
  } finally { await app.close(); }
});

test('guide progress follows real state: draft read, menu published, flyer opened by the owner', async () => {
  const app = await startApp();
  try {
    const { c, slug } = await setupSchool(app);
    assert.deepEqual((await c.req('/api/me')).data.progress, { draft: false, menu: false, flyer: false });

    // sample menu becomes a draft, not a published menu
    const sample = await c.req('/api/menu/sample', { method: 'POST', json: {} });
    assert.equal(sample.status, 201);
    assert.ok(sample.data.draft.items.length >= 10);
    assert.deepEqual((await c.req('/api/me')).data.progress, { draft: true, menu: false, flyer: false });
    const pub = await c.req('/api/menu/publish', { method: 'POST', json: {} });
    assert.equal(pub.status, 200);
    assert.deepEqual((await c.req('/api/me')).data.progress, { draft: false, menu: true, flyer: false });

    // anonymous visits to the flyer do not count; the preview image does not; the signed-in owner's page view does
    await fetch(`${app.base}/${slug}/flyer`);
    assert.equal((await c.req('/api/me')).data.progress.flyer, false);
    await c.req(`/${slug}/flyer.svg`);
    assert.equal((await c.req('/api/me')).data.progress.flyer, false);
    await c.req(`/${slug}/flyer?size=a4`);
    assert.deepEqual((await c.req('/api/me')).data.progress, { draft: false, menu: true, flyer: true });
  } finally { await app.close(); }
});

test('sample menu route needs a school and a session', async () => {
  const app = await startApp();
  try {
    assert.equal((await new Client(app.base).req('/api/menu/sample', { method: 'POST', json: {} })).status, 401);
    const c = new Client(app.base); await c.signup('nos@school.test');
    assert.equal((await c.req('/api/menu/sample', { method: 'POST', json: {} })).status, 409);
  } finally { await app.close(); }
});

test('existing databases gain the onboarding column', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { openDb } = await import('../src/db.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'lf-'));
  try {
    const p = join(dir, 'old.db');
    const old = new DatabaseSync(p);
    old.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL, created_at TEXT NOT NULL); INSERT INTO users (email, pass_hash, created_at) VALUES ('a@b.test','x','now');");
    old.close();
    const db = openDb(p);
    assert.equal(db.prepare('SELECT onboarding_json AS o FROM users').get().o, '{}');
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
