import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeComment } from '../src/textfilter.js';
import { startApp, setupSchool, publishWeek, Client } from './helpers.js';

const item = (date, name, meal = 'Lunch') => ({ date, meal, name, notes: '' });

async function setup(overrides) {
  const app = await startApp({ overrides });
  const s = await setupSchool(app);
  await publishWeek(s.c, [
    item('2026-11-30', 'Pizza'), item('2026-11-30', 'Salad'), item('2026-11-27', 'Tacos'), item('2026-11-10', 'Old soup'), item('2026-12-02', 'Future pasta'),
  ]);
  const view = async (date) => (await fetch(`${app.base}/api/public/${s.slug}${date ? '?date=' + date : ''}`)).json();
  const student = () => {
    const c = new Client(app.base);
    c.fb = (body) => c.req(`/api/public/${s.slug}/feedback`, { method: 'POST', json: body });
    return c;
  };
  return { app, s, view, student };
}

test('comment filter strips emails, phones, links, handles and masks profanity', () => {
  const r = sanitizeComment('mail me bob@example.com or call (555) 123-4567 see https://x.io @bobby this is shit');
  assert.ok(!/bob@|555|https|@bobby|shit/.test(r.text), r.text);
  assert.ok(r.flagged);
  assert.equal(sanitizeComment('The pizza was great, 10/10 would eat again').flagged, false);
  assert.equal(sanitizeComment('x'.repeat(500)).text.length, 200);
  assert.ok(!sanitizeComment('sh1t food').text.includes('sh1t'));
  assert.equal(sanitizeComment('Scunthorpe classic').flagged, false);
});

test('students see today by default, and the last two weeks are selectable', async () => {
  const { app, view } = await setup();
  try {
    const today = await view();
    assert.equal(today.date, '2026-11-30');
    assert.deepEqual(today.items.map((i) => i.name), ['Pizza', 'Salad']);
    assert.deepEqual(today.days, ['2026-11-30', '2026-11-27']); // 11-10 is outside the 14-day window; 12-02 is future
    assert.equal((await view('2026-11-27')).items[0].name, 'Tacos');
    const old = await fetch(`${app.base}/api/public/${app.db.prepare('SELECT slug FROM schools').get().slug}?date=2026-11-10`);
    assert.equal(old.status, 400);
    const slug = app.db.prepare('SELECT slug FROM schools').get().slug;
    assert.equal((await fetch(`${app.base}/api/public/${slug}?date=2026-12-02`)).status, 400);
  } finally { await app.close(); }
});

test('one rating per item per device; resubmitting updates', async () => {
  const { app, view, student } = await setup();
  try {
    const id = (await view()).items[0].id;
    const a = student();
    assert.equal((await a.fb({ item_id: id, rating: 2 })).status, 200);
    assert.equal((await a.fb({ item_id: id, rating: 5, comment: 'Changed my mind' })).data.mine.updated, true);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM feedback').get().n, 1);
    assert.equal(app.db.prepare('SELECT rating FROM feedback').get().rating, 5);
    const mine = await a.req(`/api/public/${app.db.prepare('SELECT slug FROM schools').get().slug}`);
    assert.equal(mine.data.mine[id].rating, 5);
    // another device is a separate rating
    assert.equal((await student().fb({ item_id: id, rating: 1 })).status, 200);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM feedback').get().n, 2);
    // only a hash of the device cookie is stored
    assert.ok(!app.db.prepare('SELECT device_hash FROM feedback').all().some((r) => Object.values(a.cookies).includes(r.device_hash)));
    const cookieHdr = (await a.fb({ item_id: id, rating: 4 }));
    void cookieHdr;
  } finally { await app.close(); }
});

test("validation: rating range, empty submissions, didn't-eat, future/old dates, wrong school", async () => {
  const { app, s, view, student } = await setup();
  try {
    const t = await view(), id = t.items[0].id;
    const a = student();
    assert.equal((await a.fb({ item_id: id, rating: 6 })).status, 400);
    assert.equal((await a.fb({ item_id: id, rating: 0 })).status, 400);
    assert.equal((await a.fb({ item_id: id, rating: 'abc' })).status, 400);
    assert.equal((await a.fb({ item_id: id })).status, 400);
    assert.equal((await a.fb({ item_id: id, comment: 'x'.repeat(5000) })).status, 200);
    assert.equal(app.db.prepare('SELECT length(comment) l FROM feedback').get().l, 200);
    const skip = await a.fb({ item_id: id, rating: 4, didnt_eat: true });
    assert.equal(skip.data.mine.rating, null);
    assert.equal(app.db.prepare('SELECT didnt_eat FROM feedback').get().didnt_eat, 1);
    const old = app.db.prepare("SELECT id FROM menu_items WHERE name='Old soup'").get().id;
    const fut = app.db.prepare("SELECT id FROM menu_items WHERE name='Future pasta'").get().id;
    assert.equal((await a.fb({ item_id: old, rating: 3 })).status, 400);
    assert.equal((await a.fb({ item_id: fut, rating: 3 })).status, 400);
    assert.equal((await a.fb({ item_id: 99999, rating: 3 })).status, 404);
    const other = await setupSchool(app, { email: 'o@x.test' });
    const r = await a.req(`/api/public/${other.slug}/feedback`, { method: 'POST', json: { item_id: id, rating: 3 } });
    assert.equal(r.status, 404, 'cannot rate another school\'s item');
    void s;
  } finally { await app.close(); }
});

test('PII in comments is stripped before storage; staff can hide comments', async () => {
  const { app, s, view, student } = await setup();
  try {
    const id = (await view()).items[0].id;
    const r = await student().fb({ item_id: id, rating: 3, comment: 'text me 555-123-4567 or a@b.com, it was fine' });
    assert.equal(r.data.mine.filtered, true);
    const stored = app.db.prepare('SELECT comment FROM feedback').get().comment;
    assert.ok(!/555|a@b/.test(stored), stored);
    const st = await s.c.req('/api/stats?days=14');
    assert.equal(st.data.comments.length, 1);
    await s.c.req(`/api/comments/${st.data.comments[0].id}/hide`, { method: 'POST', json: { hidden: true } });
    assert.equal((await s.c.req('/api/stats?days=14')).data.summary.comments, 0);
    const csv = (await s.c.req('/api/export.csv?days=14')).data;
    assert.ok(!csv.includes('it was fine'));
  } finally { await app.close(); }
});

test('per-IP and per-device rate limits return 429', async () => {
  const { app, view, student } = await setup({ limits: { feedback: { max: 5, windowMs: 60000 }, feedbackDevice: { max: 3, windowMs: 60000 } } });
  try {
    const id = (await view()).items[0].id;
    const a = student();
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await a.fb({ item_id: id, rating: 3 })).status);
    assert.deepEqual(codes, [200, 200, 200, 429]); // device limit
    const codes2 = [];
    for (let i = 0; i < 4; i++) codes2.push((await student().fb({ item_id: id, rating: 3 })).status);
    assert.equal(codes2.at(-1), 429); // 5 per IP total across devices
  } finally { await app.close(); }
});

test('the app never stores raw IPs', async () => {
  const { app, view, student } = await setup();
  try {
    const id = (await view()).items[0].id;
    await student().fb({ item_id: id, rating: 3 });
    const dump = JSON.stringify([app.db.prepare('SELECT * FROM feedback').all(), app.db.prepare('SELECT * FROM sessions').all(), app.db.prepare('SELECT * FROM users').all()]);
    assert.ok(!dump.includes('127.0.0.1'));
  } finally { await app.close(); }
});
