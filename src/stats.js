import { addDays, weekStart } from './dates.js';

const round = (n, d = 2) => (n === null || n === undefined ? null : Math.round(n * 10 ** d) / 10 ** d);

export function getStats(db, schoolId, { from, to, minRatings = 3 }) {
  const rows = db.prepare(`
    SELECT mi.date, COUNT(DISTINCT mi.id) AS items,
           COUNT(f.rating) AS n, AVG(f.rating) AS avg, COALESCE(SUM(f.didnt_eat), 0) AS skipped, COUNT(f.id) AS responses
    FROM menu_items mi LEFT JOIN feedback f ON f.item_id = mi.id
    WHERE mi.school_id = ? AND mi.active = 1 AND mi.date BETWEEN ? AND ?
    GROUP BY mi.date ORDER BY mi.date`).all(schoolId, from, to);
  const days = rows.map((r) => ({ date: r.date, items: r.items, ratings: r.n, avg: round(r.avg), didnt_eat: r.skipped, responses: r.responses }));

  // Weekly trend (weighted by number of ratings)
  const wk = new Map();
  for (const r of rows) {
    const w = weekStart(r.date);
    const e = wk.get(w) || { week: w, ratings: 0, sum: 0, didnt_eat: 0 };
    e.ratings += r.n; e.sum += (r.avg || 0) * r.n; e.didnt_eat += r.skipped;
    wk.set(w, e);
  }
  const weeks = [...wk.values()].map((e) => ({ week: e.week, ratings: e.ratings, avg: e.ratings ? round(e.sum / e.ratings) : null, didnt_eat: e.didnt_eat }));

  const items = db.prepare(`
    SELECT MIN(mi.name) AS name, COUNT(f.rating) AS n, AVG(f.rating) AS avg,
           COALESCE(SUM(f.didnt_eat), 0) AS skipped, COUNT(f.id) AS responses, COUNT(DISTINCT mi.date) AS days
    FROM menu_items mi JOIN feedback f ON f.item_id = mi.id
    WHERE mi.school_id = ? AND mi.active = 1 AND mi.date BETWEEN ? AND ?
    GROUP BY lower(mi.name)`).all(schoolId, from, to)
    .map((r) => ({ name: r.name, ratings: r.n, avg: round(r.avg), didnt_eat: r.skipped, responses: r.responses, days: r.days }));
  const rated = items.filter((i) => i.ratings >= minRatings);
  const top = [...rated].sort((a, b) => b.avg - a.avg || b.ratings - a.ratings).slice(0, 5);
  const bottom = [...rated].sort((a, b) => a.avg - b.avg || b.ratings - a.ratings).slice(0, 5);

  const tot = db.prepare(`
    SELECT COUNT(f.rating) AS n, AVG(f.rating) AS avg, COALESCE(SUM(f.didnt_eat),0) AS skipped,
           COALESCE(SUM(f.comment != '' AND f.hidden = 0),0) AS comments, COALESCE(SUM(f.comment != '' AND f.hidden = 1),0) AS hidden
    FROM feedback f JOIN menu_items mi ON mi.id = f.item_id
    WHERE mi.school_id = ? AND mi.active = 1 AND mi.date BETWEEN ? AND ?`).get(schoolId, from, to);
  const gen = db.prepare('SELECT COALESCE(SUM(hidden = 0),0) AS c, COALESCE(SUM(hidden = 1),0) AS h FROM general_feedback WHERE school_id = ? AND date BETWEEN ? AND ?').get(schoolId, from, to);
  const summary = { ratings: tot.n, avg: round(tot.avg), didnt_eat: tot.skipped, comments: tot.comments + gen.c, hidden_comments: tot.hidden + gen.h };
  return { range: { from, to }, summary, days, weeks, items: { all: items.sort((a, b) => a.name.localeCompare(b.name)), top, bottom, minRatings } };
}

export function getDayDetail(db, schoolId, date) {
  return db.prepare(`
    SELECT mi.id, mi.meal, mi.name, mi.notes, COUNT(f.rating) AS ratings, AVG(f.rating) AS avg, COALESCE(SUM(f.didnt_eat),0) AS didnt_eat,
           COALESCE(SUM(f.rating = 1),0) AS r1, COALESCE(SUM(f.rating = 2),0) AS r2, COALESCE(SUM(f.rating = 3),0) AS r3,
           COALESCE(SUM(f.rating = 4),0) AS r4, COALESCE(SUM(f.rating = 5),0) AS r5
    FROM menu_items mi LEFT JOIN feedback f ON f.item_id = mi.id
    WHERE mi.school_id = ? AND mi.active = 1 AND mi.date = ? GROUP BY mi.id ORDER BY mi.id`).all(schoolId, date)
    .map((r) => ({ id: r.id, meal: r.meal, name: r.name, notes: r.notes, ratings: r.ratings, avg: round(r.avg), didnt_eat: r.didnt_eat, dist: [r.r1, r.r2, r.r3, r.r4, r.r5] }));
}

export function recentComments(db, schoolId, limit = 50) {
  const items = db.prepare(`
    SELECT f.id, mi.date, mi.meal, mi.name AS item, f.rating, f.didnt_eat, f.comment, f.hidden, f.updated_day
    FROM feedback f JOIN menu_items mi ON mi.id = f.item_id
    WHERE mi.school_id = ? AND f.comment != ''
    ORDER BY f.updated_day DESC, f.id DESC LIMIT ?`).all(schoolId, limit);
  // "General" comments (days without a menu) get ids like "g12" so the hide route can tell them apart.
  const general = db.prepare(`
    SELECT 'g' || id AS id, date, 'General' AS meal, 'General' AS item, NULL AS rating, 0 AS didnt_eat, comment, hidden, updated_day, 1 AS general
    FROM general_feedback WHERE school_id = ? ORDER BY updated_day DESC, id DESC LIMIT ?`).all(schoolId, limit);
  return [...items, ...general].sort((a, b) => (a.updated_day === b.updated_day ? 0 : a.updated_day < b.updated_day ? 1 : -1)).slice(0, limit);
}

const csvCell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralize spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function exportCsv(db, schoolId, { from, to }) {
  const rows = db.prepare(`
    SELECT mi.date, mi.meal, mi.name, f.rating, f.didnt_eat, f.comment, f.hidden, f.updated_day
    FROM feedback f JOIN menu_items mi ON mi.id = f.item_id
    WHERE mi.school_id = ? AND mi.date BETWEEN ? AND ?
    ORDER BY mi.date, mi.id, f.id`).all(schoolId, from, to);
  const head = 'date,meal,item,rating,didnt_eat,comment,comment_hidden,submitted_day';
  const gen = db.prepare('SELECT date, comment, hidden, updated_day FROM general_feedback WHERE school_id = ? AND date BETWEEN ? AND ? ORDER BY date, id').all(schoolId, from, to);
  const lines = rows.map((r) => [r.date, r.meal, r.name, r.rating, r.didnt_eat ? 'yes' : '', r.hidden ? '' : r.comment, r.hidden ? 'yes' : '', r.updated_day].map(csvCell).join(','));
  for (const g of gen) lines.push([g.date, 'General', 'General', '', '', g.hidden ? '' : g.comment, g.hidden ? 'yes' : '', g.updated_day].map(csvCell).join(','));
  return [head, ...lines].join('\r\n') + '\r\n';
}
export { addDays };
