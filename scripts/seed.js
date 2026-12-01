// Creates a demo school with a few weeks of menus and synthetic feedback.
// Usage: npm run seed   (then log in as demo@example.com / demo-password-123; in production the password is random)
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { hashPassword, sha256 } from '../src/security.js';
import { generateSlug } from '../src/slug.js';
import { addDays, todayIn, weekStart, isWeekday } from '../src/dates.js';
import { sampleWeek } from '../src/parser/mock.js';

const config = loadConfig();
const db = openDb(config.dbPath);
const EMAIL = process.env.SEED_EMAIL || 'demo@example.com';
// Production seeds the public demo school with a random password nobody needs (set SEED_PASSWORD to choose one).
const PASSWORD = process.env.SEED_PASSWORD || (process.env.NODE_ENV === 'production' ? (await import('node:crypto')).randomBytes(24).toString('base64url') : 'demo-password-123');
const today = todayIn('America/Chicago');

if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(EMAIL)) {
  console.log('Demo data already exists. Delete the database file to re-seed.');
  process.exit(0);
}
let seed = 42;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);

const uid = db.prepare('INSERT INTO users (email, pass_hash, created_at) VALUES (?,?,?)').run(EMAIL, await hashPassword(PASSWORD), new Date().toISOString()).lastInsertRowid;
const slug = generateSlug('Lincoln High School', 'Springfield', (s) => !!db.prepare('SELECT 1 FROM schools WHERE slug = ?').get(s));
const sid = db.prepare('INSERT INTO schools (owner_id, name, city, state, slug, timezone, created_at) VALUES (?,?,?,?,?,?,?)')
  .run(uid, 'Lincoln High School', 'Springfield', 'IL', slug, 'America/Chicago', new Date().toISOString()).lastInsertRowid;

const insItem = db.prepare('INSERT INTO menu_items (school_id, date, meal, name, notes) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING');
const insFb = db.prepare('INSERT OR IGNORE INTO feedback (item_id, device_hash, rating, didnt_eat, comment, created_day, updated_day) VALUES (?,?,?,?,?,?,?)');
const COMMENTS = ['Pretty good today', 'Too salty', 'Cold by the time I got it', 'Best lunch this week!', 'Needs more flavor', 'Small portion', 'Loved it'];
const popularity = { 'Cheese pizza': 4.5, 'Chicken tacos': 4.1, 'Fish sticks': 2.0, 'Steamed broccoli': 2.3, 'Mac and cheese': 4.2, 'Green beans': 2.4, 'Chocolate chip cookie': 4.7 };

const mondayNow = weekStart(today);
for (let w = -3; w <= 0; w++) {
  const monday = addDays(mondayNow, w * 7);
  for (const it of sampleWeek(monday, Math.abs(w))) {
    if (it.date > today || !isWeekday(it.date)) continue;
    insItem.run(sid, it.date, it.meal, it.name, it.notes);
    const id = db.prepare('SELECT id FROM menu_items WHERE school_id=? AND date=? AND meal=? AND name=?').get(sid, it.date, it.meal, it.name).id;
    const base = popularity[it.name] ?? 3.4;
    const n = 6 + Math.floor(rnd() * 14);
    for (let k = 0; k < n; k++) {
      const skipped = rnd() < 0.08;
      const rating = skipped ? null : Math.max(1, Math.min(5, Math.round(base + (rnd() - 0.5) * 2.4)));
      const comment = !skipped && rnd() < 0.12 ? COMMENTS[Math.floor(rnd() * COMMENTS.length)] : '';
      insFb.run(id, sha256(`seed-${id}-${k}`), rating, skipped ? 1 : 0, comment, it.date, it.date);
    }
  }
}
const shown = process.env.SEED_PASSWORD || process.env.NODE_ENV !== 'production' ? PASSWORD : '(random password, not shown)';
console.log(`Seeded demo school: /${slug}\nLogin: ${EMAIL} / ${shown}`);
