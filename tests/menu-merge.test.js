import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, setupSchool, publishWeek } from './helpers.js';

// Fake clock: Mon 2026-11-30 12:00 in Chicago.
const day = (d, name, meal = 'Lunch') => ({ date: d, meal, name, notes: '' });

async function feedback(app, slug, itemName, date) {
  const pub = await fetch(`${app.base}/api/public/${slug}?date=${date}`).then((r) => r.json());
  const item = pub.items.find((i) => i.name === itemName);
  const r = await fetch(`${app.base}/api/public/${slug}/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ item_id: item.id, rating: 4 }) });
  assert.equal(r.status, 200);
}

test('publish merges by date: new days added, existing days replaced by default', async () => {
  const app = await startApp();
  try {
    const { c } = await setupSchool(app);
    assert.equal((await publishWeek(c, [day('2026-12-01', 'Pizza'), day('2026-12-02', 'Tacos')])).status, 200);
    const r = await publishWeek(c, [day('2026-12-02', 'Soup'), day('2026-12-03', 'Pasta')]);
    assert.equal(r.data.added, 1); assert.equal(r.data.replaced, 1); assert.equal(r.data.kept, 0);
    const items = (await c.req('/api/menu?from=2026-12-01&to=2026-12-31')).data.items.map((i) => `${i.date} ${i.name}`);
    assert.deepEqual(items, ['2026-12-01 Pizza', '2026-12-02 Soup', '2026-12-03 Pasta']);
  } finally { await app.close(); }
});

test('"keep existing" per day leaves that day untouched', async () => {
  const app = await startApp();
  try {
    const { c } = await setupSchool(app);
    await publishWeek(c, [day('2026-12-02', 'Tacos')]);
    const r = await c.req('/api/menu/publish', { method: 'POST', json: { items: [day('2026-12-02', 'Soup'), day('2026-12-04', 'Fish')], decisions: { '2026-12-02': 'keep' } } });
    assert.equal(r.data.kept, 1); assert.equal(r.data.added, 1); assert.equal(r.data.published, 1);
    const names = (await c.req('/api/menu?from=2026-12-01&to=2026-12-31')).data.items.map((i) => i.name);
    assert.deepEqual(names, ['Tacos', 'Fish']);
  } finally { await app.close(); }
});

test('analysis lists dates that will be replaced and flags past, far-future and weekend dates', async () => {
  const app = await startApp();
  try {
    const { c } = await setupSchool(app);
    await publishWeek(c, [day('2026-12-02', 'Tacos')]);
    const items = [day('2026-12-02', 'Soup'), day('2026-12-03', 'Pasta'), day('2026-11-10', 'Old'), day('2027-03-01', 'Far'), day('2026-12-05', 'Sat')];
    const { data } = await c.req('/api/menu/analyze', { method: 'POST', json: { items } });
    const a = data.analysis;
    assert.equal(a['2026-12-02'].status, 'replace'); assert.equal(a['2026-12-02'].existing, 1);
    assert.equal(a['2026-12-03'].status, 'new');
    assert.equal(a['2026-11-10'].past, true);
    assert.equal(a['2027-03-01'].far, true);
    assert.equal(a['2026-12-05'].weekend, true);
    assert.equal(a['2026-12-03'].past, false);
  } finally { await app.close(); }
});

test('past days with feedback are never silently replaced', async () => {
  const app = await startApp();
  try {
    const { c, slug } = await setupSchool(app);
    await publishWeek(c, [day('2026-11-30', 'Pizza'), day('2026-11-27', 'Chili')]);
    await feedback(app, slug, 'Pizza', '2026-11-30');
    // 11-30 is "today" in the fake clock; use the previous Friday for a past day with feedback
    await feedback(app, slug, 'Chili', '2026-11-27');
    const an = (await c.req('/api/menu/analyze', { method: 'POST', json: { items: [day('2026-11-27', 'Stew'), day('2026-11-30', 'Wraps')] } })).data.analysis;
    assert.equal(an['2026-11-27'].defaultDecision, 'keep');
    assert.equal(an['2026-11-30'].defaultDecision, 'replace', 'today is not past');
    const r = await publishWeek(c, [day('2026-11-27', 'Stew')]);
    assert.equal(r.data.kept, 1); assert.equal(r.data.published, 0);
    const pub = await fetch(`${app.base}/api/public/${slug}?date=2026-11-27`).then((x) => x.json());
    assert.deepEqual(pub.items.map((i) => i.name), ['Chili']);
    // explicit replace is allowed, and old feedback stays with the old (now inactive) item
    const forced = await c.req('/api/menu/publish', { method: 'POST', json: { items: [day('2026-11-27', 'Stew')], decisions: { '2026-11-27': 'replace' } } });
    assert.equal(forced.data.replaced, 1);
    assert.equal(app.db.prepare("SELECT COUNT(*) n FROM feedback f JOIN menu_items m ON m.id=f.item_id WHERE m.name='Chili'").get().n, 1);
  } finally { await app.close(); }
});

test('coverage: which school days have a menu, gaps, run-out date, days left', async () => {
  const app = await startApp();
  try {
    const { c } = await setupSchool(app);
    let cov = (await c.req('/api/menu/coverage')).data;
    assert.equal(cov.today, '2026-11-30'); assert.equal(cov.lastDate, null); assert.equal(cov.daysLeft, 0); assert.equal(cov.todayHasMenu, false); assert.equal(cov.todayIsSchoolDay, true);
    assert.equal(cov.days.length, 28); assert.equal(cov.days[0].date, '2026-11-30');
    await publishWeek(c, [day('2026-11-30', 'A'), day('2026-12-01', 'B'), day('2026-12-03', 'C'), day('2026-12-04', 'D'), day('2026-11-27', 'Past')]);
    cov = (await c.req('/api/menu/coverage')).data;
    assert.equal(cov.lastDate, '2026-12-04');
    assert.equal(cov.daysLeft, 4, 'past day does not count');
    assert.deepEqual(cov.gaps, ['2026-12-02']);
    assert.equal(cov.todayHasMenu, true);
    assert.equal(cov.days.find((d) => d.date === '2026-12-03').has, true);
    assert.equal(cov.days.find((d) => d.date === '2026-12-02').has, false);
  } finally { await app.close(); }
});
