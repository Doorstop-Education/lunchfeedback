import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '../src/security.js';
import { getStats, exportCsv } from '../src/stats.js';
import { startApp, setupSchool, publishWeek } from './helpers.js';

function addFb(db, itemId, n, rating, { skipped = 0, comment = '' } = {}) {
  for (let i = 0; i < n; i++) {
    db.prepare('INSERT INTO feedback (item_id, device_hash, rating, didnt_eat, comment, created_day, updated_day) VALUES (?,?,?,?,?,?,?)')
      .run(itemId, sha256(`${itemId}-${rating}-${i}-${skipped}`), skipped ? null : rating, skipped, comment, '2026-11-30', '2026-11-30');
  }
}

test('aggregates: day averages, weekly trend, most/least liked, summary', async () => {
  const app = await startApp();
  try {
    const { c } = await setupSchool(app);
    const mk = (date, name) => ({ date, meal: 'Lunch', name, notes: '' });
    await publishWeek(c, [mk('2026-11-23', 'Pizza'), mk('2026-11-24', 'Fish'), mk('2026-11-30', 'Pizza'), mk('2026-11-30', 'Broccoli'), mk('2026-11-30', 'Rare')]);
    const id = (name, date) => app.db.prepare('SELECT id FROM menu_items WHERE name=? AND date=?').get(name, date).id;
    addFb(app.db, id('Pizza', '2026-11-23'), 4, 5);
    addFb(app.db, id('Fish', '2026-11-24'), 4, 2);
    addFb(app.db, id('Pizza', '2026-11-30'), 2, 4);
    addFb(app.db, id('Broccoli', '2026-11-30'), 4, 1, { comment: 'yuck' });
    addFb(app.db, id('Broccoli', '2026-11-30'), 2, 0, { skipped: 1 });
    addFb(app.db, id('Rare', '2026-11-30'), 1, 5); // below min ratings

    const { data } = await c.req('/api/stats?days=14');
    assert.equal(data.summary.ratings, 4 + 4 + 2 + 4 + 1);
    assert.equal(data.summary.didnt_eat, 2);
    assert.equal(data.summary.comments, 4);
    assert.equal(data.summary.avg, +((20 + 8 + 8 + 4 + 5) / 15).toFixed(2));
    const day = (d) => data.days.find((x) => x.date === d);
    assert.equal(day('2026-11-23').avg, 5);
    assert.equal(day('2026-11-24').avg, 2);
    assert.equal(day('2026-11-30').ratings, 7);
    assert.equal(day('2026-11-30').avg, +((8 + 4 + 5) / 7).toFixed(2));
    assert.equal(day('2026-11-30').didnt_eat, 2);
    assert.deepEqual(data.weeks.map((w) => w.week), ['2026-11-23', '2026-11-30']);
    assert.equal(data.weeks[0].avg, +((20 + 8) / 8).toFixed(2));
    // Pizza is aggregated across days: (20 + 8) / 6
    const pizza = data.items.all.find((i) => i.name === 'Pizza');
    assert.equal(pizza.ratings, 6); assert.equal(pizza.avg, +(28 / 6).toFixed(2)); assert.equal(pizza.days, 2);
    assert.deepEqual(data.items.top.map((i) => i.name), ['Pizza', 'Fish', 'Broccoli']);
    assert.deepEqual(data.items.bottom.map((i) => i.name), ['Broccoli', 'Fish', 'Pizza']);
    assert.ok(!data.items.top.some((i) => i.name === 'Rare'));
    const detail = (await c.req('/api/stats/day?date=2026-11-30')).data.items;
    assert.deepEqual(detail.find((i) => i.name === 'Broccoli').dist, [4, 0, 0, 0, 0]);
    assert.equal(detail.find((i) => i.name === 'Broccoli').didnt_eat, 2);
    // narrower window excludes older days
    assert.equal(getStats(app.db, 1, { from: '2026-11-30', to: '2026-11-30' }).days.length, 1);
  } finally { await app.close(); }
});

test('CSV export: header, escaping, formula-injection guard, no device ids', async () => {
  const app = await startApp();
  try {
    const { c } = await setupSchool(app);
    await publishWeek(c, [{ date: '2026-11-30', meal: 'Lunch', name: '=SUM(A1)', notes: '' }, { date: '2026-11-30', meal: 'Lunch', name: 'Rice, brown', notes: '' }]);
    const a = app.db.prepare("SELECT id FROM menu_items WHERE name LIKE '=%'").get().id;
    const b = app.db.prepare("SELECT id FROM menu_items WHERE name LIKE 'Rice%'").get().id;
    addFb(app.db, a, 1, 3, { comment: '+cmd "quoted", ok' });
    addFb(app.db, b, 1, 4);
    const res = await c.req('/api/export.csv?days=14');
    assert.match(res.headers.get('content-type'), /text\/csv/);
    assert.match(res.headers.get('content-disposition'), /attachment; filename="lincoln-high-school-feedback.csv"/);
    const lines = res.data.trim().split('\r\n');
    assert.equal(lines[0], 'date,meal,item,rating,didnt_eat,comment,comment_hidden,submitted_day');
    assert.ok(lines[1].includes("'=SUM(A1)"));
    assert.ok(lines[1].includes('"\'+cmd ""quoted"", ok"'));
    assert.ok(lines[2].includes('"Rice, brown"'));
    assert.ok(!res.data.includes(sha256(`${a}-3-0-0`)));
    assert.equal(exportCsv(app.db, 1, { from: '2027-01-01', to: '2027-01-02' }).trim().split('\r\n').length, 1);
  } finally { await app.close(); }
});

test('publish replaces a day, keeps feedback on unchanged items, and deactivates removed ones', async () => {
  const app = await startApp();
  try {
    const { c, slug } = await setupSchool(app);
    const mk = (name) => ({ date: '2026-11-30', meal: 'Lunch', name, notes: '' });
    await publishWeek(c, [mk('Pizza'), mk('Salad')]);
    const pizza = app.db.prepare("SELECT id FROM menu_items WHERE name='Pizza'").get().id;
    addFb(app.db, pizza, 2, 5);
    await publishWeek(c, [mk('Pizza'), mk('Soup')]);
    const pub = await (await fetch(`${app.base}/api/public/${slug}`)).json();
    assert.deepEqual(pub.items.map((i) => i.name), ['Pizza', 'Soup']);
    assert.equal(pub.items[0].id, pizza);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM feedback').get().n, 2);
  } finally { await app.close(); }
});

test('end to end: signup, school, upload text, review, publish, feedback, flyer', async () => {
  const app = await startApp();
  try {
    const { c, slug } = await setupSchool(app, { name: 'Roosevelt Middle School', city: 'Dayton' });
    assert.equal(slug, 'roosevelt-middle-school');
    const fd = new FormData(); fd.append('text', 'Mon 11/30: Chili, Cornbread\nTue 12/1: Pasta');
    const parsed = await c.req('/api/menu/parse', { method: 'POST', form: fd });
    assert.equal(parsed.status, 201);
    assert.equal((await c.req('/api/menu/draft')).data.draft.items.length, 3);
    const edited = parsed.data.draft.items.map((i) => (i.name === 'Pasta' ? { ...i, name: 'Penne pasta' } : i));
    assert.equal((await c.req('/api/menu/publish', { method: 'POST', json: { items: edited } })).data.published, 3);
    assert.equal((await c.req('/api/menu/draft')).data.draft, null);
    const pub = await (await fetch(`${app.base}/api/public/${slug}`)).json();
    assert.deepEqual(pub.items.map((i) => i.name), ['Chili', 'Cornbread']);
    const flyer = await (await fetch(`${app.base}/${slug}/flyer?size=a4`)).text();
    assert.match(flyer, /<svg[^>]+viewBox/); assert.match(flyer, new RegExp(`127\\.0\\.0\\.1:\\d+/${slug}`)); assert.match(flyer, /Roosevelt Middle School/);
    assert.match(flyer, /flyer-a4\.css/);
    const svg = await fetch(`${app.base}/${slug}/flyer.svg?download=1`);
    assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
    assert.match(svg.headers.get('content-disposition'), /attachment/);
    const body = await svg.text();
    assert.match(body, /Rate today's lunch/); assert.ok(!/https?:\/\/(?!127|www\.w3\.org)/.test(body), 'no external URLs');
  } finally { await app.close(); }
});
