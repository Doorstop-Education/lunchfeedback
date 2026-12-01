import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
import { HttpError } from './errors.js';
import { tx } from './db.js';
import { addDays, isYmd, todayIn, isWeekday, weekStart } from './dates.js';
import { generateSlug, isValidSlug, RESERVED } from './slug.js';
import { RateLimiter } from './ratelimit.js';
import { hashPassword, verifyPassword, DUMMY_HASH, randomToken, sha256, safeEqual, hashIp, validEmail } from './security.js';
import { readBody, parseJson, parseMultipart, parseCookies, serializeCookie, sendJson, sendText } from './http.js';
import { submitFeedback, submitGeneral } from './feedback.js';
import { inferRange, itemSpan } from './parser/filename.js';
import { getStats, getDayDetail, recentComments, exportCsv } from './stats.js';
import { flyerHtml, flyerSvg } from './flyer.js';
import { faceSvg } from '../public/static/faces.js';
import { normalizeItems } from './parser/validate.js';
import { parseMenu } from './parser/index.js';
import { sampleWeek } from './parser/mock.js';
import { privacyHtml } from './privacy.js';
import { loadBlocklist } from './textfilter.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = join(ROOT, 'public');
const MIME = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.json': 'application/json' };

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

const US_TZ = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'];

function str(v, name, { min = 1, max = 100 } = {}) {
  if (typeof v !== 'string') throw new HttpError(400, `${name} is required.`);
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length < min || s.length > max) throw new HttpError(400, `${name} must be ${min}-${max} characters.`);
  return s;
}

export function createApp({ config, db, now = () => new Date(), parseMenuFn = parseMenu }) {
  if (config.blocklistFile) loadBlocklist(config.blocklistFile);
  const limiter = new RateLimiter();
  const routes = [];
  const route = (method, pattern, opts, handler) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
    routes.push({ method, re, keys, auth: !!opts.auth, handler });
  };
  const pageCache = new Map();
  const page = (name) => {
    if (!pageCache.has(name) || process.env.NODE_ENV !== 'production') pageCache.set(name, readFileSync(join(PUBLIC, name)));
    return pageCache.get(name);
  };

  // ---------- helpers ----------
  const limit = (key, rule) => {
    const r = limiter.hit(key, rule, now().getTime());
    if (!r.ok) throw new HttpError(429, 'Too many requests. Please wait a bit and try again.', { retryAfter: r.retryAfter });
  };
  const schoolFor = (userId) => db.prepare('SELECT * FROM schools WHERE owner_id = ?').get(userId);
  const schoolBySlug = (slug) => (isValidSlug(slug) ? db.prepare('SELECT * FROM schools WHERE slug = ?').get(slug) : undefined);
  const schoolToday = (school) => todayIn(school.timezone, now());
  const publicOrigin = (ctx) => {
    if (config.publicUrl) return config.publicUrl;
    const proto = config.trustProxy && ctx.req.headers['x-forwarded-proto'] ? String(ctx.req.headers['x-forwarded-proto']).split(',')[0] : ctx.req.socket.encrypted ? 'https' : 'http';
    return `${proto}://${ctx.req.headers.host}`;
  };
  const surveyUrl = (ctx, school) => `${publicOrigin(ctx)}/${school.slug}`;

  // ---------- staff onboarding (stored per account) ----------
  const ONB_DEFAULT = { introSeen: false, step: 0, skipped: false, done: false, flyerOpened: false };
  const ONB_STEPS = 4;
  const ONB_BOOLS = ['introSeen', 'skipped', 'done', 'flyerOpened'];
  const onboardingOf = (userId) => {
    let saved = {};
    try { saved = JSON.parse(db.prepare('SELECT onboarding_json FROM users WHERE id = ?').get(userId)?.onboarding_json || '{}'); } catch { /* reset */ }
    return { ...ONB_DEFAULT, ...saved };
  };
  const saveOnboarding = (userId, next) => db.prepare('UPDATE users SET onboarding_json = ? WHERE id = ?').run(JSON.stringify(next), userId);
  // Real state the setup guide follows: a draft was uploaded, a menu is published, the owner opened the flyer.
  const progressOf = (school) => school ? {
    draft: !!db.prepare('SELECT 1 FROM drafts WHERE school_id = ? LIMIT 1').get(school.id),
    menu: !!db.prepare('SELECT 1 FROM menu_items WHERE school_id = ? AND active = 1 LIMIT 1').get(school.id),
    flyer: !!onboardingOf(school.owner_id).flyerOpened,
  } : { draft: false, menu: false, flyer: false };

  function startSession(ctx, userId) {
    const sid = randomToken(), csrf = randomToken(24);
    const expires = now().getTime() + config.sessionDays * 86400_000;
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now().getTime());
    db.prepare('INSERT INTO sessions (id_hash, user_id, csrf, expires_at) VALUES (?,?,?,?)').run(sha256(sid), userId, csrf, expires);
    ctx.setCookies.push(serializeCookie('sid', sid, { maxAge: config.sessionDays * 86400, secure: config.secureCookies }));
  }
  function loadSession(ctx) {
    const sid = ctx.cookies.sid;
    if (!sid) return null;
    const row = db.prepare('SELECT s.csrf, s.expires_at, u.id AS user_id, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?').get(sha256(sid));
    if (!row || row.expires_at < now().getTime()) return null;
    return { csrf: row.csrf, user: { id: row.user_id, email: row.email } };
  }
  function requireSchool(ctx) {
    const school = schoolFor(ctx.user.id);
    if (!school) throw new HttpError(409, 'Create your school first.');
    return school;
  }

  // ---------- auth ----------
  route('POST', '/api/signup', {}, async (ctx) => {
    limit('signup:' + ctx.ipHash, config.limits.signup);
    const b = await ctx.json();
    const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    if (!validEmail(email)) throw new HttpError(400, 'Enter a valid email address.');
    if (typeof b.password !== 'string' || b.password.length < 10 || b.password.length > 200) throw new HttpError(400, 'Password must be 10-200 characters.');
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(409, 'An account with that email already exists. Try logging in.');
    const hash = await hashPassword(b.password);
    let id;
    try {
      id = db.prepare('INSERT INTO users (email, pass_hash, created_at) VALUES (?,?,?)').run(email, hash, now().toISOString()).lastInsertRowid;
    } catch { throw new HttpError(409, 'An account with that email already exists. Try logging in.'); }
    startSession(ctx, Number(id));
    return { status: 201, body: { ok: true } };
  });

  route('POST', '/api/login', {}, async (ctx) => {
    limit('auth:' + ctx.ipHash, config.limits.auth);
    const b = await ctx.json();
    const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    limit('auth-email:' + sha256(email), config.limits.auth);
    const user = db.prepare('SELECT id, pass_hash FROM users WHERE email = ?').get(email);
    const ok = await verifyPassword(typeof b.password === 'string' ? b.password : '', user ? user.pass_hash : DUMMY_HASH);
    if (!user || !ok) throw new HttpError(401, 'Wrong email or password.');
    startSession(ctx, user.id);
    return { body: { ok: true } };
  });

  route('POST', '/api/logout', { auth: true }, async (ctx) => {
    db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(ctx.cookies.sid));
    ctx.setCookies.push(serializeCookie('sid', '', { maxAge: 0, secure: config.secureCookies }));
    return { body: { ok: true } };
  });

  route('GET', '/api/me', {}, async (ctx) => {
    const s = loadSession(ctx);
    if (!s) return { body: { user: null } };
    const school = schoolFor(s.user.id);
    return { body: { user: s.user, csrf: s.csrf, school: school ? { name: school.name, city: school.city, state: school.state, slug: school.slug, timezone: school.timezone, url: surveyUrl(ctx, school) } : null, timezones: US_TZ, parser: config.parser, onboarding: onboardingOf(s.user.id), progress: progressOf(school) } };
  });

  route('PATCH', '/api/me/onboarding', { auth: true }, async (ctx) => {
    const b = await ctx.json();
    const cur = onboardingOf(ctx.user.id), next = { ...cur };
    for (const k of ONB_BOOLS) {
      if (b[k] === undefined) continue;
      if (typeof b[k] !== 'boolean') throw new HttpError(400, `${k} must be true or false.`);
      next[k] = b[k];
    }
    if (b.step !== undefined) {
      if (!Number.isInteger(b.step) || b.step < 0 || b.step >= ONB_STEPS) throw new HttpError(400, `step must be 0-${ONB_STEPS - 1}.`);
      next.step = b.step;
    }
    saveOnboarding(ctx.user.id, next);
    return { body: { onboarding: next, progress: progressOf(schoolFor(ctx.user.id)) } };
  });

  // ---------- school ----------
  route('POST', '/api/school', { auth: true }, async (ctx) => {
    if (schoolFor(ctx.user.id)) throw new HttpError(409, 'You already have a school.');
    const b = await ctx.json();
    const name = str(b.name, 'School name', { min: 2, max: 80 });
    const city = str(b.city, 'City', { min: 2, max: 60 });
    const state = b.state ? str(b.state, 'State', { min: 2, max: 40 }) : '';
    const tz = US_TZ.includes(b.timezone) ? b.timezone : config.defaultTimezone;
    const school = tx(db, () => {
      const slug = generateSlug(name, city, (s) => !!db.prepare('SELECT 1 FROM schools WHERE slug = ?').get(s));
      db.prepare('INSERT INTO schools (owner_id, name, city, state, slug, timezone, created_at) VALUES (?,?,?,?,?,?,?)').run(ctx.user.id, name, city, state, slug, tz, now().toISOString());
      return schoolFor(ctx.user.id);
    });
    return { status: 201, body: { school: { name, city, state, slug: school.slug, url: surveyUrl(ctx, school) } } };
  });

  route('PATCH', '/api/school', { auth: true }, async (ctx) => {
    const school = requireSchool(ctx);
    const b = await ctx.json();
    const name = b.name !== undefined ? str(b.name, 'School name', { min: 2, max: 80 }) : school.name;
    const city = b.city !== undefined ? str(b.city, 'City', { min: 2, max: 60 }) : school.city;
    const state = b.state !== undefined ? (b.state ? str(b.state, 'State', { min: 2, max: 40 }) : '') : school.state;
    const tz = US_TZ.includes(b.timezone) ? b.timezone : school.timezone;
    // The slug is deliberately never changed: printed flyers must keep working.
    db.prepare('UPDATE schools SET name=?, city=?, state=?, timezone=? WHERE id=?').run(name, city, state, tz, school.id);
    return { body: { ok: true } };
  });

  // ---------- menu upload / review / publish ----------
  route('POST', '/api/menu/parse', { auth: true }, async (ctx) => {
    const school = requireSchool(ctx);
    limit('parse:' + ctx.user.id, config.limits.parse);
    const ct = String(ctx.req.headers['content-type'] || '');
    let file = null, text = null;
    const buf = await readBody(ctx.req, config.maxUploadBytes + 64 * 1024);
    if (ct.startsWith('multipart/form-data')) {
      const { fields, files } = parseMultipart(buf, ct);
      const f = files.find((x) => x.name === 'file' && x.data.length);
      if (f && f.data.length > config.maxUploadBytes) throw new HttpError(413, `File is larger than ${Math.round(config.maxUploadBytes / 1048576)} MB.`);
      if (f) file = { filename: f.filename.slice(0, 200), data: f.data };
      text = fields.text || null;
    } else if (ct.startsWith('application/json')) {
      text = parseJson(buf).text ?? null;
    } else throw new HttpError(415, 'Send multipart/form-data or JSON.');
    const result = await parseMenuFn({ file, text: typeof text === 'string' ? text : null, config, today: schoolToday(school), timezone: school.timezone });
    const id = tx(db, () => {
      db.prepare('DELETE FROM drafts WHERE school_id = ?').run(school.id);
      return db.prepare('INSERT INTO drafts (school_id, source_name, source_type, parser, warnings_json, items_json, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(school.id, result.sourceName, result.sourceType, result.parser, JSON.stringify(result.warnings), JSON.stringify(result.items), now().toISOString()).lastInsertRowid;
    });
    return { status: 201, body: { draft: { id: Number(id), sourceName: result.sourceName, parser: result.parser, warnings: result.warnings, items: result.items, analysis: analyzeItems(school, result.items), coverage: coverageOf(school, result.sourceName, result.sourceType, result.items) } } };
  });

  // One-click sample menu for first-time staff: this week's sample items become a draft to review and publish.
  route('POST', '/api/menu/sample', { auth: true }, async (ctx) => {
    const school = requireSchool(ctx);
    const { items, warnings } = normalizeItems(sampleWeek(weekStart(schoolToday(school))));
    tx(db, () => {
      db.prepare('DELETE FROM drafts WHERE school_id = ?').run(school.id);
      db.prepare('INSERT INTO drafts (school_id, source_name, source_type, parser, warnings_json, items_json, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(school.id, 'the sample menu', 'sample', 'sample', JSON.stringify(warnings), JSON.stringify(items), now().toISOString());
    });
    return { status: 201, body: { draft: loadDraft(school) } };
  });

  // How each date in a set of items relates to what is already published, so the review screen can offer replace / keep.
  function analyzeItems(school, items) {
    const today = schoolToday(school);
    const exist = db.prepare('SELECT COUNT(*) AS n FROM menu_items WHERE school_id = ? AND date = ? AND active = 1');
    const fbq = db.prepare('SELECT COUNT(*) AS n FROM feedback f JOIN menu_items m ON m.id = f.item_id WHERE m.school_id = ? AND m.date = ?');
    const out = {};
    for (const d of new Set(items.map((i) => i.date))) {
      const existing = Number(exist.get(school.id, d).n), feedback = Number(fbq.get(school.id, d).n);
      const past = d < today;
      out[d] = { status: existing ? 'replace' : 'new', existing, feedback, past, far: d > addDays(today, 60), weekend: !isWeekday(d), defaultDecision: existing && past && feedback > 0 ? 'keep' : 'replace' };
    }
    return out;
  }
  // The dates a draft covers: from the file name when it gives a hint, otherwise from the dates found in the menu.
  function coverageOf(school, sourceName, sourceType, items) {
    const span = itemSpan(items);
    const hint = sourceType === 'paste' || sourceType === 'sample' ? null : inferRange(sourceName, schoolToday(school));
    const range = hint ? { from: hint.from, to: hint.to } : span;
    return { from: range?.from || null, to: range?.to || null, source: hint ? 'file name' : 'menu dates', hint: hint ? { from: hint.from, to: hint.to } : null, span };
  }
  const loadDraft = (school) => {
    const d = db.prepare('SELECT * FROM drafts WHERE school_id = ? ORDER BY id DESC LIMIT 1').get(school.id);
    if (!d) return d;
    const items = JSON.parse(d.items_json);
    return { id: d.id, sourceName: d.source_name, parser: d.parser, warnings: JSON.parse(d.warnings_json), items, analysis: analyzeItems(school, items), coverage: coverageOf(school, d.source_name, d.source_type, items) };
  };
  route('POST', '/api/menu/analyze', { auth: true }, async (ctx) => {
    const school = requireSchool(ctx);
    return { body: { analysis: analyzeItems(school, normalizeItems((await ctx.json()).items).items) } };
  });
  route('GET', '/api/menu/draft', { auth: true }, async (ctx) => ({ body: { draft: loadDraft(requireSchool(ctx)) || null } }));

  route('PUT', '/api/menu/draft', { auth: true }, async (ctx) => {
    const school = requireSchool(ctx);
    const d = loadDraft(school);
    if (!d) throw new HttpError(404, 'No draft to edit.');
    const { items, warnings } = normalizeItems((await ctx.json()).items);
    db.prepare('UPDATE drafts SET items_json = ? WHERE id = ?').run(JSON.stringify(items), d.id);
    return { body: { items, warnings } };
  });

  route('DELETE', '/api/menu/draft', { auth: true }, async (ctx) => {
    db.prepare('DELETE FROM drafts WHERE school_id = ?').run(requireSchool(ctx).id);
    return { body: { ok: true } };
  });

  // Publishing merges by date. New dates are added. A date that already has a published menu is replaced unless the
  // staff member chose "keep" for it, and a past day that already has feedback is kept unless they explicitly chose
  // "replace". Replaced items are deactivated (not deleted) so earlier feedback survives.
  route('POST', '/api/menu/publish', { auth: true }, async (ctx) => {
    const school = requireSchool(ctx);
    const body = await ctx.json();
    let { items } = normalizeItems(body.items ?? loadDraft(school)?.items);
    // Items outside the confirmed date range are left out (the review screen flags them first).
    let excluded = 0;
    const rg = body.range;
    if (rg && isYmd(rg.from) && isYmd(rg.to) && rg.from <= rg.to) {
      const keep = items.filter((i) => i.date >= rg.from && i.date <= rg.to);
      excluded = items.length - keep.length; items = keep;
    }
    if (!items.length) throw new HttpError(400, excluded ? 'All items are outside the date range you chose.' : 'There are no items to publish.');
    const analysis = analyzeItems(school, items);
    const asked = body.decisions && typeof body.decisions === 'object' ? body.decisions : {};
    const decide = (d) => (asked[d] === 'keep' || asked[d] === 'replace' ? asked[d] : analysis[d].defaultDecision);
    const dates = [...new Set(items.map((i) => i.date))];
    const kept = dates.filter((d) => analysis[d].existing && decide(d) === 'keep');
    const replaced = dates.filter((d) => analysis[d].existing && !kept.includes(d));
    const added = dates.filter((d) => !analysis[d].existing);
    const write = new Set([...replaced, ...added]);
    tx(db, () => {
      const deact = db.prepare('UPDATE menu_items SET active = 0 WHERE school_id = ? AND date = ?');
      const upsert = db.prepare(`INSERT INTO menu_items (school_id, date, meal, name, notes, active) VALUES (?,?,?,?,?,1)
        ON CONFLICT (school_id, date, meal, name) DO UPDATE SET notes = excluded.notes, active = 1`);
      for (const d of replaced) deact.run(school.id, d);
      for (const i of items) if (write.has(i.date)) upsert.run(school.id, i.date, i.meal, i.name, i.notes);
      db.prepare('DELETE FROM drafts WHERE school_id = ?').run(school.id);
    });
    return { body: { ok: true, published: items.filter((i) => write.has(i.date)).length, days: write.size, added: added.length, replaced: replaced.length, kept: kept.length, excluded } };
  });

  // Which upcoming school days have a menu, where the gaps are, and when the menu runs out.
  route('GET', '/api/menu/coverage', { auth: true }, async (ctx) => {
    const school = requireSchool(ctx);
    const today = schoolToday(school), from = weekStart(today), to = addDays(from, 27);
    const rows = db.prepare('SELECT date, COUNT(*) AS n FROM menu_items WHERE school_id = ? AND active = 1 AND date >= ? GROUP BY date ORDER BY date').all(school.id, from);
    const count = new Map(rows.map((r) => [r.date, Number(r.n)]));
    const days = [];
    for (let d = from; d <= to; d = addDays(d, 1)) days.push({ date: d, count: count.get(d) || 0, has: count.has(d), weekend: !isWeekday(d) });
    const upcoming = rows.filter((r) => r.date >= today && isWeekday(r.date));
    const lastDate = rows.length ? rows[rows.length - 1].date : null;
    const gaps = [];
    if (lastDate) for (let d = today; d < lastDate; d = addDays(d, 1)) if (isWeekday(d) && !count.has(d)) gaps.push(d);
    return { body: { today, from, days, lastDate: lastDate && lastDate >= today ? lastDate : null, daysLeft: upcoming.length, todayHasMenu: count.has(today), todayIsSchoolDay: isWeekday(today), gaps } };
  });

  route('GET', '/api/menu', { auth: true }, async (ctx) => {
    const school = requireSchool(ctx);
    const from = isYmd(ctx.query.get('from')) ? ctx.query.get('from') : addDays(schoolToday(school), -30);
    const to = isYmd(ctx.query.get('to')) ? ctx.query.get('to') : addDays(schoolToday(school), 60);
    const items = db.prepare('SELECT id, date, meal, name, notes FROM menu_items WHERE school_id = ? AND active = 1 AND date BETWEEN ? AND ? ORDER BY date, id').all(school.id, from, to);
    return { body: { items } };
  });

  // ---------- dashboard ----------
  const rangeFrom = (ctx, school) => {
    const days = Math.min(Math.max(parseInt(ctx.query.get('days')) || 28, 1), 365);
    const today = schoolToday(school);
    return { from: addDays(today, -(days - 1)), to: today, days };
  };
  route('GET', '/api/stats', { auth: true }, async (ctx) => {
    const school = requireSchool(ctx);
    const r = rangeFrom(ctx, school);
    const minRatings = Math.min(Math.max(parseInt(ctx.query.get('min')) || 3, 1), 100);
    return { body: { ...getStats(db, school.id, { from: r.from, to: r.to, minRatings }), comments: recentComments(db, school.id, 30) } };
  });
  route('GET', '/api/stats/day', { auth: true }, async (ctx) => {
    const school = requireSchool(ctx);
    const date = ctx.query.get('date');
    if (!isYmd(date)) throw new HttpError(400, 'Invalid date.');
    return { body: { date, items: getDayDetail(db, school.id, date) } };
  });
  route('POST', '/api/comments/:id/hide', { auth: true }, async (ctx) => {
    const school = requireSchool(ctx);
    const b = await ctx.json();
    const hid = b.hidden === false ? 0 : 1;
    const res = /^g\d+$/.test(ctx.params.id)
      ? db.prepare('UPDATE general_feedback SET hidden = ? WHERE id = ? AND school_id = ?').run(hid, Number(ctx.params.id.slice(1)), school.id)
      : db.prepare('UPDATE feedback SET hidden = ? WHERE id = ? AND item_id IN (SELECT id FROM menu_items WHERE school_id = ?)').run(hid, Number(ctx.params.id) || 0, school.id);
    if (!res.changes) throw new HttpError(404, 'Comment not found.');
    return { body: { ok: true } };
  });
  route('GET', '/api/export.csv', { auth: true }, async (ctx) => {
    const school = requireSchool(ctx);
    const r = rangeFrom(ctx, school);
    const csv = exportCsv(db, school.id, { from: ctx.query.get('all') ? '2000-01-01' : r.from, to: r.to });
    return { raw: csv, type: 'text/csv; charset=utf-8', headers: { 'Content-Disposition': `attachment; filename="${school.slug}-feedback.csv"`, 'Cache-Control': 'no-store' } };
  });

  // ---------- public (students) ----------
  route('GET', '/api/public/:slug', {}, async (ctx) => {
    const school = schoolBySlug(ctx.params.slug);
    if (!school) throw new HttpError(404, 'School not found.');
    const today = schoolToday(school);
    const earliest = addDays(today, -config.windowDays);
    let date = ctx.query.get('date') || today;
    if (!isYmd(date) || date > today || date < earliest) throw new HttpError(400, 'Pick a day from the last two weeks.');
    const items = db.prepare('SELECT id, meal, name, notes FROM menu_items WHERE school_id = ? AND date = ? AND active = 1 ORDER BY id').all(school.id, date);
    const days = db.prepare('SELECT DISTINCT date FROM menu_items WHERE school_id = ? AND active = 1 AND date BETWEEN ? AND ? ORDER BY date DESC').all(school.id, earliest, today).map((r) => r.date);
    let mine = {};
    const did = ctx.cookies.did;
    if (did && items.length) {
      const dh = sha256(did);
      for (const f of db.prepare(`SELECT item_id, rating, didnt_eat, comment FROM feedback WHERE device_hash = ? AND item_id IN (${items.map(() => '?').join(',')})`).all(dh, ...items.map((i) => i.id))) {
        mine[f.item_id] = { rating: f.rating, didnt_eat: !!f.didnt_eat, comment: f.comment };
      }
    }
    let general = null;
    if (did && !items.length) general = db.prepare('SELECT comment FROM general_feedback WHERE school_id = ? AND date = ? AND device_hash = ?').get(school.id, date, sha256(did)) || null;
    return { body: { school: { name: school.name, city: school.city }, today, date, days, items, mine, general, maxComment: 200 } };
  });

  route('POST', '/api/public/:slug/feedback', {}, async (ctx) => {
    const school = schoolBySlug(ctx.params.slug);
    if (!school) throw new HttpError(404, 'School not found.');
    limit('fb:' + ctx.ipHash, config.limits.feedback);
    const b = await ctx.json();
    let did = ctx.cookies.did;
    if (!did || !/^[A-Za-z0-9_-]{20,64}$/.test(did)) {
      did = randomToken(24);
      ctx.setCookies.push(serializeCookie('did', did, { maxAge: 365 * 86400, secure: config.secureCookies }));
    }
    const deviceHash = sha256(did);
    limit('fbd:' + deviceHash, config.limits.feedbackDevice);
    const out = submitFeedback(db, { school, itemId: b.item_id, deviceHash, rating: b.rating, didntEat: b.didnt_eat, comment: b.comment, today: schoolToday(school), windowDays: config.windowDays });
    return { body: { ok: true, mine: out } };
  });

  route('POST', '/api/public/:slug/general', {}, async (ctx) => {
    const school = schoolBySlug(ctx.params.slug);
    if (!school) throw new HttpError(404, 'School not found.');
    limit('fb:' + ctx.ipHash, config.limits.feedback);
    const b = await ctx.json();
    let did = ctx.cookies.did;
    if (!did || !/^[A-Za-z0-9_-]{20,64}$/.test(did)) {
      did = randomToken(24);
      ctx.setCookies.push(serializeCookie('did', did, { maxAge: 365 * 86400, secure: config.secureCookies }));
    }
    const deviceHash = sha256(did);
    limit('fbd:' + deviceHash, config.limits.feedbackDevice);
    const today = schoolToday(school);
    const out = submitGeneral(db, { school, date: typeof b.date === 'string' ? b.date : today, deviceHash, comment: b.comment, today, windowDays: config.windowDays });
    return { body: { ok: true, mine: out } };
  });

  // ---------- dispatcher ----------
  const staticFile = (ctx, urlPath) => {
    const m = /^\/static\/([\w.-]+)$/.exec(urlPath);
    const file = m && join(PUBLIC, 'static', m[1]);
    if (!file || !MIME[extname(file)] || !existsSync(file)) return false;
    ctx.res.writeHead(200, { 'Content-Type': MIME[extname(file)], 'Cache-Control': 'no-cache' });
    ctx.res.end(readFileSync(file));
    return true;
  };
  const fontFile = (ctx, urlPath) => {
    const m = /^\/fonts\/([\w.-]+\.woff2)$/.exec(urlPath);
    const file = m && join(PUBLIC, 'fonts', m[1]);
    if (!file || !existsSync(file)) return false;
    ctx.res.writeHead(200, { 'Content-Type': MIME['.woff2'], 'Cache-Control': 'public, max-age=31536000, immutable' });
    ctx.res.end(readFileSync(file));
    return true;
  };
  const html = (ctx, name, status = 200) => sendText(ctx.res, status, page(name), 'text/html; charset=utf-8', { 'Cache-Control': 'no-cache' });
  // {{face:N}} / {{face:N:filled}} tokens in landing.html become the shared rating-face SVGs.
  const withFaces = (t) => t.replace(/\{\{face:([1-5])(:filled)?(?::(\d+))?\}\}/g, (_, n, f, sz) => faceSvg(Number(n), { filled: !!f, size: sz ? Number(sz) : 40 }));
  const landing = (ctx) => sendText(ctx.res, 200, withFaces(String(page('landing.html'))), 'text/html; charset=utf-8', { 'Cache-Control': 'no-cache' });
  // Sign-up and log-in open as a sheet over a blurred copy of the landing page.
  const authPage = (ctx) => {
    const land = withFaces(String(page('landing.html')));
    const a = land.indexOf('<div class="frame">'), b = land.lastIndexOf('</div>\n</body>');
    const backdrop = a >= 0 && b > a ? land.slice(a + '<div class="frame">'.length, b) : '';
    return sendText(ctx.res, 200, String(page('auth.html')).replace('<!--backdrop-->', backdrop), 'text/html; charset=utf-8', { 'Cache-Control': 'no-cache' });
  };
  // When the signed-in school owner opens the printable flyer or downloads it, remember that for the first-run checklist.
  const noteFlyerOpened = (ctx, school) => {
    const s = loadSession(ctx);
    if (s && s.user.id === school.owner_id) { const o = onboardingOf(s.user.id); if (!o.flyerOpened) saveOnboarding(s.user.id, { ...o, flyerOpened: true }); }
  };
  const notFound = (ctx) => sendText(ctx.res, 404, page('404.html'), 'text/html; charset=utf-8');

  function clientIp(req) {
    if (config.trustProxy && req.headers['x-forwarded-for']) return String(req.headers['x-forwarded-for']).split(',').pop().trim();
    return req.socket.remoteAddress || 'unknown';
  }

  function checkOrigin(req) {
    const origin = req.headers.origin;
    if (origin) {
      let host; try { host = new URL(origin).host; } catch { host = null; }
      if (host !== req.headers.host) throw new HttpError(403, 'Cross-origin request blocked.');
    } else if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'Cross-origin request blocked.');
  }

  async function handler(req, res) {
    const url = new URL(req.url, 'http://x');
    const ctx = {
      req, res, url, query: url.searchParams, params: {}, cookies: parseCookies(req.headers.cookie), setCookies: [],
      ipHash: hashIp(clientIp(req), config.secret, now()),
      json: async () => parseJson(await readBody(req, 256 * 1024)),
    };
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (config.secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    try {
      const method = req.method === 'HEAD' ? 'GET' : req.method;
      const path = url.pathname;
      if (path.startsWith('/api/')) {
        const r = routes.find((x) => x.method === method && x.re.test(path));
        if (!r) throw new HttpError(404, 'Not found.');
        const m = r.re.exec(path);
        r.keys.forEach((k, i) => (ctx.params[k] = decodeURIComponent(m[i + 1])));
        if (method !== 'GET') {
          checkOrigin(req);
          if (r.auth) {
            const s = loadSession(ctx);
            if (!s) throw new HttpError(401, 'Please log in.');
            if (!safeEqual(req.headers['x-csrf-token'] || '', s.csrf)) throw new HttpError(403, 'Invalid CSRF token. Reload the page.');
            ctx.user = s.user;
          } else if (!String(req.headers['content-type'] || '').startsWith('application/json')) {
            throw new HttpError(415, 'Content-Type must be application/json.');
          }
        } else if (r.auth) {
          const s = loadSession(ctx);
          if (!s) throw new HttpError(401, 'Please log in.');
          ctx.user = s.user;
        }
        const out = await r.handler(ctx);
        if (ctx.setCookies.length) res.setHeader('Set-Cookie', ctx.setCookies);
        if (out.raw !== undefined) { res.writeHead(out.status || 200, { 'Content-Type': out.type, ...out.headers }); return void res.end(out.raw); }
        return sendJson(res, out.status || 200, out.body);
      }

      // pages
      if (method !== 'GET') throw new HttpError(405, 'Method not allowed.');
      if (path.startsWith('/static/')) return staticFile(ctx, path) || notFound(ctx);
      if (path.startsWith('/fonts/')) return fontFile(ctx, path) || notFound(ctx);
      if (path === '/') return landing(ctx);
      if (path === '/login' || path === '/signup') return authPage(ctx);
      if (path === '/admin' || path.startsWith('/admin/')) return html(ctx, 'admin.html');
      if (path === '/privacy') return sendText(res, 200, privacyHtml(readFileSync(join(ROOT, 'PRIVACY.md'), 'utf8')), 'text/html; charset=utf-8', { 'Cache-Control': 'no-cache' });
      if (path === '/healthz') return sendText(res, 200, 'ok');
      if (path === '/robots.txt') return sendText(res, 200, 'User-agent: *\nDisallow: /admin\nDisallow: /api/\n');
      const m = /^\/([a-z0-9-]+)(?:\/(flyer|flyer\.svg))?$/.exec(path);
      if (m && !RESERVED.has(m[1])) {
        const school = schoolBySlug(m[1]);
        if (!school) return notFound(ctx);
        if (!m[2]) return html(ctx, 'survey.html');
        const size = ctx.query.get('size') === 'a4' ? 'a4' : 'letter';
        const url2 = surveyUrl(ctx, school);
        if (m[2] === 'flyer' || ctx.query.get('download')) noteFlyerOpened(ctx, school);
        if (m[2] === 'flyer') return sendText(res, 200, flyerHtml({ school, url: url2, size, layout: ctx.query.get('layout') === '2up' ? '2up' : 'full' }), 'text/html; charset=utf-8', { 'Cache-Control': 'no-cache' });
        return sendText(res, 200, flyerSvg({ school, url: url2, size }), 'image/svg+xml', {
          'Content-Disposition': ctx.query.get('download') ? `attachment; filename="${school.slug}-flyer-${size}.svg"` : 'inline', 'Cache-Control': 'no-cache' });
      }
      return notFound(ctx);
    } catch (e) {
      if (e instanceof HttpError) {
        const headers = e.extra.retryAfter ? { 'Retry-After': String(e.extra.retryAfter) } : {};
        if (req.url.startsWith('/api/')) return sendJson(res, e.status, { error: e.message }, headers);
        return sendText(res, e.status, e.message, 'text/plain; charset=utf-8', headers);
      }
      console.error('Unhandled error:', e);
      if (res.headersSent) return res.end();
      return sendJson(res, 500, { error: 'Something went wrong.' });
    }
  }

  const server = createServer(handler);
  server.requestTimeout = 60_000;
  server.headersTimeout = 20_000;
  return { server, handler, limiter };
}
