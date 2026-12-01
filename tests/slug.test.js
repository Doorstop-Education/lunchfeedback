import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify, generateSlug, RESERVED } from '../src/slug.js';
import { startApp, setupSchool } from './helpers.js';

test('slugify makes readable slugs', () => {
  assert.equal(slugify('Lincoln High School'), 'lincoln-high-school');
  assert.equal(slugify("St. Mary's Academy & Prep"), 'st-marys-academy-and-prep');
  assert.equal(slugify('École Élémentaire Côté'), 'ecole-elementaire-cote');
  assert.equal(slugify('  --  '), '');
});

test('collision adds city, then a number; never random codes', () => {
  const taken = new Set();
  const isTaken = (s) => taken.has(s);
  const a = generateSlug('Lincoln High School', 'Springfield', isTaken); taken.add(a);
  const b = generateSlug('Lincoln High School', 'Springfield', isTaken); taken.add(b);
  const c = generateSlug('Lincoln High School', 'Springfield', isTaken); taken.add(c);
  assert.deepEqual([a, b, c], ['lincoln-high-school', 'lincoln-high-school-springfield', 'lincoln-high-school-springfield-2']);
});

test('reserved words are never used as slugs', () => {
  for (const w of ['login', 'api', 'admin', 'static']) assert.ok(RESERVED.has(w));
  const s = generateSlug('Admin', 'Dallas', () => false);
  assert.equal(s, 'admin-dallas');
  assert.equal(generateSlug('API', '', () => false), 'api-school');
});

test('schools created over HTTP get collision-safe slugs and reserved pages stay reachable', async () => {
  const app = await startApp();
  try {
    const a = await setupSchool(app, { email: 'a@x.test' });
    const b = await setupSchool(app, { email: 'b@x.test' });
    const c = await setupSchool(app, { email: 'c@x.test', name: 'Login', city: 'Austin' });
    assert.equal(a.slug, 'lincoln-high-school');
    assert.equal(b.slug, 'lincoln-high-school-springfield');
    assert.equal(c.slug, 'login-austin');
    const login = await fetch(app.base + '/login');
    assert.match(await login.text(), /Staff sign in/);
    const sv = await fetch(app.base + '/lincoln-high-school');
    assert.equal(sv.status, 200);
    assert.equal((await fetch(app.base + '/nope-school')).status, 404);
  } finally { await app.close(); }
});
