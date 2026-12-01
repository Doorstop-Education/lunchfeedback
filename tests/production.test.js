import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, assertProductionConfig } from '../src/config.js';
import { parseMenu, NOT_CONFIGURED } from '../src/parser/index.js';
import { openaiParse } from '../src/parser/openai.js';
import { startApp, setupSchool } from './helpers.js';

test('production refuses to start without APP_SECRET', () => {
  assert.throws(() => assertProductionConfig(loadConfig({ NODE_ENV: 'production' }), { NODE_ENV: 'production' }), /APP_SECRET/);
  assert.throws(() => assertProductionConfig(loadConfig({ NODE_ENV: 'production', APP_SECRET: 'short' }), { APP_SECRET: 'short' }), /APP_SECRET/);
  const env = { NODE_ENV: 'production', APP_SECRET: 'x'.repeat(32), PUBLIC_URL: 'https://lunch.example.org' };
  assert.doesNotThrow(() => assertProductionConfig(loadConfig(env), env));
  assert.doesNotThrow(() => assertProductionConfig(loadConfig({}), {}), 'development needs nothing');
});

test('config: DATA_DIR, Secure cookies from https PUBLIC_URL, proxy trust only when TRUST_PROXY=1', () => {
  const c = loadConfig({ DATA_DIR: '/var/lib/lunch-feedback/', PUBLIC_URL: 'https://lunch.example.org/', TRUST_PROXY: '1' });
  assert.equal(c.dbPath, '/var/lib/lunch-feedback/lunch.db');
  assert.equal(c.secureCookies, true); assert.equal(c.trustProxy, true); assert.equal(c.publicUrl, 'https://lunch.example.org');
  const d = loadConfig({ PUBLIC_URL: 'http://localhost:3000' });
  assert.equal(d.secureCookies, false); assert.equal(d.trustProxy, false);
});

test('production without an API key keeps the AI parser (no mock sample menus)', () => {
  assert.equal(loadConfig({ NODE_ENV: 'production' }).parser, 'openai');
  assert.equal(loadConfig({}).parser, 'mock');
  assert.equal(loadConfig({ OPENAI_API_KEY: 'k' }).parser, 'openai');
  assert.equal(loadConfig({ PARSER: 'claude', OPENAI_API_KEY: 'k' }).parser, 'openai');
  assert.equal(loadConfig({ PARSER: 'mock', OPENAI_API_KEY: 'k' }).parser, 'mock');
});

test('missing API key: files get a friendly 503, pasted text still works', async () => {
  const config = loadConfig({ NODE_ENV: 'production', APP_SECRET: 'x'.repeat(32) });
  await assert.rejects(parseMenu({ file: { filename: 'menu.pdf', data: Buffer.from('%PDF-1.4 fake') }, text: null, config, today: '2026-11-30' }), (e) => e.status === 503 && e.message === NOT_CONFIGURED);
  const ok = await parseMenu({ file: null, text: 'Mon 12/7: Pizza, Salad', config, today: '2026-11-30' });
  assert.equal(ok.items.length, 2);
  const csv = await parseMenu({ file: { filename: 'm.csv', data: Buffer.from('date,item\n2026-12-07,Pizza\n') }, text: null, config, today: '2026-11-30' });
  assert.equal(csv.items.length, 1);
});

test('end to end in production-style config: upload route answers 503 text, paste works', async () => {
  const app = await startApp({ overrides: { parser: 'openai', openaiApiKey: '' } });
  try {
    const { c } = await setupSchool(app);
    const f = new FormData(); f.append('file', new Blob(['%PDF-1.4 x']), 'menu.pdf');
    const r = await c.req('/api/menu/parse', { method: 'POST', form: f });
    assert.equal(r.status, 503); assert.match(r.data.error, /AI parsing isn't configured/);
    const p = await c.req('/api/menu/parse', { method: 'POST', json: { text: 'Mon 12/7: Pizza' } });
    assert.equal(p.status, 201); assert.equal(p.data.draft.items.length, 1);
  } finally { await app.close(); }
});

test('the AI prompt carries today, the weekday and the school time zone', async () => {
  let sent;
  const client = { responses: { create: async (req) => { sent = req; return { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"items":[],"warnings":[]}' }] }] }; } } };
  await openaiParse({ kind: 'text', text: 'Monday: Pizza' }, { config: { model: 'm', reasoningEffort: 'medium' }, today: '2026-11-30', timezone: 'America/Chicago', client });
  const intro = sent.input[0].content[0].text;
  assert.match(intro, /2026-11-30 \(Monday\)/); assert.match(intro, /America\/Chicago/);
  assert.match(sent.instructions, /Week of the 8th/);
});
