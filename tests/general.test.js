import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, setupSchool, publishWeek } from './helpers.js';
import { loadConfig } from '../src/config.js';

const post = (app, slug, path, body, cookie = '') => fetch(`${app.base}/api/public/${slug}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
const didOf = (res) => (res.headers.getSetCookie().find((c) => c.startsWith('did=')) || '').split(';')[0];

test('default model is gpt-6-luna with medium reasoning effort, both configurable', () => {
  assert.equal(loadConfig({}).model, 'gpt-6-luna');
  assert.equal(loadConfig({}).reasoningEffort, 'medium');
  const c = loadConfig({ OPENAI_MODEL: 'x', OPENAI_REASONING_EFFORT: 'high' });
  assert.equal(c.model, 'x'); assert.equal(c.reasoningEffort, 'high');
});

test('general feedback: allowed only on days without a menu, one per device per day, filtered', async () => {
  const app = await startApp();
  try {
    const { c, slug } = await setupSchool(app);
    // today (2026-11-30) has no menu
    const r1 = await post(app, slug, '/general', { comment: 'Please add a vegan option. Call me 555-123-4567' });
    assert.equal(r1.status, 200);
    const body = await r1.json();
    assert.ok(!body.mine.comment.includes('555-123'), 'phone number filtered');
    assert.equal(body.mine.filtered, true);
    const did = didOf(r1);
    // same device, same day: replaces
    const r2 = await post(app, slug, '/general', { comment: 'Salad bar was empty' }, did);
    assert.equal((await r2.json()).mine.updated, true);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM general_feedback').get().n, 1);
    // another device adds a second row
    assert.equal((await post(app, slug, '/general', { comment: 'Too cold' })).status, 200);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM general_feedback').get().n, 2);
    // the student page sees their own comment back
    const pub = await fetch(`${app.base}/api/public/${slug}`, { headers: { Cookie: did } }).then((r) => r.json());
    assert.equal(pub.general.comment, 'Salad bar was empty');
    // validation
    assert.equal((await post(app, slug, '/general', { comment: '   ' })).status, 400);
    assert.equal((await post(app, slug, '/general', { comment: 'x', date: '2026-12-05' })).status, 400, 'future day');
    assert.equal((await post(app, slug, '/general', { comment: 'x', date: '2026-10-01' })).status, 400, 'outside the window');
    assert.equal((await post(app, slug, '/general', { comment: 'x'.repeat(500) }, '')).status, 200);
    assert.ok(app.db.prepare('SELECT MAX(length(comment)) n FROM general_feedback').get().n <= 200);
    // a day with a menu is refused
    await publishWeek(c, [{ date: '2026-11-30', meal: 'Lunch', name: 'Pizza', notes: '' }]);
    assert.equal((await post(app, slug, '/general', { comment: 'hi' })).status, 409);
    assert.equal((await post(app, 'no-such-school', '/general', { comment: 'hi' })).status, 404);
  } finally { await app.close(); }
});

test('general feedback is rate limited like other feedback', async () => {
  const app = await startApp({ overrides: { limits: { feedback: { max: 3, windowMs: 60000 } } } });
  try {
    const { slug } = await setupSchool(app);
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await post(app, slug, '/general', { comment: `c${i}` })).status);
    assert.deepEqual(codes.slice(0, 3), [200, 200, 200]); assert.equal(codes[4], 429);
  } finally { await app.close(); }
});

test('staff see general comments labelled General, can hide them, and the CSV has them', async () => {
  const app = await startApp();
  try {
    const { c, slug } = await setupSchool(app);
    await post(app, slug, '/general', { comment: 'Needs more seating' });
    const stats = (await c.req('/api/stats?days=14')).data;
    const g = stats.comments.find((x) => x.item === 'General');
    assert.ok(g); assert.equal(g.meal, 'General'); assert.match(String(g.id), /^g\d+$/);
    assert.equal(stats.summary.comments, 1);
    assert.equal((await c.req(`/api/comments/${g.id}/hide`, { method: 'POST', json: { hidden: true } })).status, 200);
    assert.equal((await c.req('/api/stats?days=14')).data.comments[0].hidden, 1);
    const csv = (await c.req('/api/export.csv?days=14')).data;
    assert.match(csv, /2026-11-30,General,General,,,,yes,/, 'hidden comment text is not exported');
    await c.req(`/api/comments/${g.id}/hide`, { method: 'POST', json: { hidden: false } });
    assert.match((await c.req('/api/export.csv?days=14')).data, /General,General,,,Needs more seating,,/);
    assert.equal((await c.req('/api/comments/g9999/hide', { method: 'POST', json: { hidden: true } })).status, 404);
  } finally { await app.close(); }
});

test('a staff member cannot hide another school\'s general comment', async () => {
  const app = await startApp();
  try {
    const a = await setupSchool(app, { email: 'a@school.test' });
    const b = await setupSchool(app, { name: 'Other School', email: 'b@school.test' });
    await post(app, a.slug, '/general', { comment: 'secret' });
    const id = (await a.c.req('/api/stats?days=14')).data.comments[0].id;
    assert.equal((await b.c.req(`/api/comments/${id}/hide`, { method: 'POST', json: { hidden: true } })).status, 404);
  } finally { await app.close(); }
});

test('parse returns a coverage guess from the file name, and publish drops items outside the confirmed range', async () => {
  const app = await startApp();
  try {
    const { c } = await setupSchool(app);
    const f = new FormData(); f.append('file', new Blob(['date,item\n2026-12-07,Pizza\n2026-12-08,Tacos\n2026-12-30,Soup\n']), 'Dec 7-18.csv');
    const r = await c.req('/api/menu/parse', { method: 'POST', form: f });
    assert.equal(r.status, 201);
    const cov = r.data.draft.coverage;
    assert.deepEqual([cov.from, cov.to, cov.source], ['2026-12-07', '2026-12-18', 'file name']);
    assert.deepEqual(cov.span, { from: '2026-12-07', to: '2026-12-30' });
    const pub = await c.req('/api/menu/publish', { method: 'POST', json: { items: r.data.draft.items, range: { from: cov.from, to: cov.to } } });
    assert.equal(pub.data.excluded, 1); assert.equal(pub.data.published, 2);
    // pasted text has no file name: coverage comes from the dates in the menu
    const p = await c.req('/api/menu/parse', { method: 'POST', json: { text: 'Mon 12/14: Chili\nTue 12/15: Rice' } });
    assert.deepEqual([p.data.draft.coverage.from, p.data.draft.coverage.to, p.data.draft.coverage.source], ['2026-12-14', '2026-12-15', 'menu dates']);
    const all = await c.req('/api/menu/publish', { method: 'POST', json: { items: p.data.draft.items, range: { from: '2027-01-01', to: '2027-01-31' } } });
    assert.equal(all.status, 400);
  } finally { await app.close(); }
});

test('the AI prompt gets the file name hint and the guessed range', async () => {
  const { openaiParse } = await import('../src/parser/openai.js');
  let sent;
  const client = { responses: { create: async (b) => { sent = b; return { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"items":[],"warnings":[]}' }] }] }; } } };
  await openaiParse({ kind: 'text', text: 'x' }, { config: { model: 'm', reasoningEffort: 'medium' }, today: '2026-11-30', timezone: 'America/Chicago', client, hint: { filename: 'December 2026 menu.pdf', range: { from: '2026-12-01', to: '2026-12-31' } } });
  const intro = sent.input[0].content[0].text;
  assert.match(intro, /December 2026 menu\.pdf/); assert.match(intro, /2026-12-01 to 2026-12-31/); assert.match(intro, /2026-11-30 \(Monday\)/);
});
