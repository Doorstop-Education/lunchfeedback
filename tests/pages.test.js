import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, setupSchool } from './helpers.js';

test('landing page: content, meta tags, CTAs, no inline script or style', async () => {
  const app = await startApp();
  try {
    const res = await fetch(app.base + '/');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    const t = await res.text();
    assert.match(t, /<title>[^<]{10,}<\/title>/);
    assert.match(t, /<meta name="description" content="[^"]{50,}">/);
    for (const p of ['og:title', 'og:description', 'og:type', 'og:site_name']) assert.match(t, new RegExp(`property="${p}"`));
    assert.match(t, /href="\/signup"[^>]*>Create a free account/);
    assert.match(t, /href="\/lincoln-high-school"[^>]*>See a demo/);
    for (const h of ['How it works', 'What students see', 'What staff see', 'Privacy', 'Free and open source']) assert.ok(t.includes(h), h);
    assert.equal((t.match(/<summary>/g) || []).length, 7, 'seven FAQ items');
    assert.match(t, /href="\/privacy"/);
    assert.match(t, /MIT/);
    assert.match(t, /href="https:\/\/github\.com\/Doorstop-Education\/lunchfeedback"/);
    assert.match(t, /Maintained by <a href="https:\/\/doorstopeducation\.com">Doorstop Education/);
    assert.ok(!t.includes('{{face'), 'face tokens are replaced');
    assert.ok((t.match(/<svg[^>]*viewBox="0 0 48 48"/g) || []).length >= 10, 'rating faces are rendered');
    assert.ok(!/<script/i.test(t), 'landing needs no script');
    assert.ok(!/\sstyle="/i.test(t) && !/\son\w+="/i.test(t));
    assert.ok(!/<i>|<em>|font-style/i.test(t), 'no italics');
  } finally { await app.close(); }
});

test('self-hosted fonts and landing stylesheet are served, CSP allows same-origin fonts', async () => {
  const app = await startApp();
  try {
    const f = await fetch(app.base + '/fonts/geist-latin-400-normal.woff2');
    assert.equal(f.status, 200);
    assert.equal(f.headers.get('content-type'), 'font/woff2');
    assert.ok((await f.arrayBuffer()).byteLength > 5000);
    assert.equal((await fetch(app.base + '/fonts/nope.woff2')).status, 404);
    assert.equal((await fetch(app.base + '/fonts/..%2Fapp.js')).status, 404);
    assert.match(f.headers.get('content-security-policy'), /font-src 'self'/);
    const css = await (await fetch(app.base + '/static/app.css')).text();
    assert.ok(!/italic/i.test(css));
    assert.ok(!/@import|https?:\/\//.test(css), 'no third-party requests');
  } finally { await app.close(); }
});

test('privacy page renders as HTML', async () => {
  const app = await startApp();
  try {
    const res = await fetch(app.base + '/privacy');
    assert.match(res.headers.get('content-type'), /text\/html/);
    const t = await res.text();
    assert.match(t, /<h1>Privacy<\/h1>/);
    assert.match(t, /<li>/);
    assert.ok(!/<script/i.test(t));
  } finally { await app.close(); }
});

test('flyer page: letter, A4 and two-per-page render with the QR code, school name and URL', async () => {
  const app = await startApp();
  try {
    const { slug } = await setupSchool(app);
    for (const [q, cls, css] of [['', 'sheet"', 'flyer-letter.css'], ['?size=a4', 'sheet"', 'flyer-a4.css'], ['?size=letter&layout=2up', 'sheet two"', 'flyer-letter.css']]) {
      const res = await fetch(`${app.base}/${slug}/flyer${q}`);
      assert.equal(res.status, 200, q);
      const t = await res.text();
      assert.ok(t.includes(css), css);
      assert.ok(t.includes(`class="${cls}`.replace('"', '')) || t.includes(`<main class="${cls}`), q);
      assert.match(t, /Rate today's lunch/);
      assert.match(t, /Lincoln High School/);
      assert.match(t, /Takes 10 seconds/);
      assert.match(t, /Anonymous/);
      assert.match(t, /The kitchen reads every rating/); assert.match(t, /Tap a face|Scan with your phone camera/);
      assert.ok(t.includes(`127.0.0.1:${new URL(app.base).port}/${slug}`), 'short URL is printed as plain text');
      assert.match(t, /<svg[^>]*aria-label="QR code linking to/);
      assert.equal((t.match(/aria-label="QR code linking to/g) || []).length, q.includes('2up') ? 2 : 1);
      assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(t) && !/\sstyle="/i.test(t));
    }
    const css = await (await fetch(`${app.base}/static/flyer.css`)).text();
    assert.match(css, /print-color-adjust: exact/);
    assert.ok(!/italic/i.test(css));
  } finally { await app.close(); }
});

test('flyer SVG download: sized per page, has call to action, faces and QR', async () => {
  const app = await startApp();
  try {
    const { slug } = await setupSchool(app);
    for (const [size, w, h] of [['letter', 816, 1056], ['a4', 794, 1123]]) {
      const res = await fetch(`${app.base}/${slug}/flyer.svg?size=${size}&download=1`);
      assert.equal(res.headers.get('content-type'), 'image/svg+xml');
      assert.match(res.headers.get('content-disposition'), new RegExp(`${slug}-flyer-${size}\\.svg`));
      const t = await res.text();
      assert.match(t, new RegExp(`width="${w}" height="${h}"`));
      assert.match(t, /Rate today's lunch/);
      assert.match(t, /Takes 10 seconds/);
      assert.match(t, /The kitchen reads every rating/); assert.match(t, /Scan with your camera/); assert.match(t, /Tap a face/);
      assert.equal((t.match(/viewBox="0 0 48 48"/g) || []).length, 5);
      assert.ok(t.includes('Lincoln High School'));
      assert.ok(!/font-style|italic/.test(t));
    }
  } finally { await app.close(); }
});

test('a school name with markup is escaped on the flyer', async () => {
  const app = await startApp();
  try {
    const { slug } = await setupSchool(app, { name: 'Elm <b>&</b> School' });
    const t = await (await fetch(`${app.base}/${slug}/flyer`)).text();
    assert.ok(!t.includes('<b>&</b>'));
    assert.ok(t.includes('&lt;b&gt;'));
    const svg = await (await fetch(`${app.base}/${slug}/flyer.svg`)).text();
    assert.ok(!svg.includes('<b>'));
  } finally { await app.close(); }
});

test('app and privacy pages carry the maintainer footer; the flyer does not', async () => {
  const app = await startApp();
  try {
    const { slug } = await setupSchool(app);
    for (const p of ['/privacy', '/login', '/admin', `/${slug}`]) assert.match(await (await fetch(app.base + p)).text(), /Maintained by <a href="https:\/\/doorstopeducation\.com">Doorstop Education/, p);
    assert.ok(!/Doorstop/.test(await (await fetch(`${app.base}/${slug}/flyer`)).text()));
  } finally { await app.close(); }
});
