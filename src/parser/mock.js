// Deterministic, offline "parser" for tests/dev. Handles pasted/extracted text and simple tables.
import { addDays, weekStart, isWeekday } from '../dates.js';

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const WEEKDAY_PREFIX = /^(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\.?,?\s*/i;
const pad = (n) => String(n).padStart(2, '0');

function resolveYear(month, day, explicit, ref) {
  if (explicit) return explicit < 100 ? 2000 + explicit : explicit;
  const refY = Number(ref.slice(0, 4)), refM = Number(ref.slice(5, 7));
  if (month - refM > 6) return refY - 1;
  if (refM - month > 6) return refY + 1;
  return refY;
}

/** If the line starts with a date, return { date, rest }. */
export function readDate(line, ref) {
  const s = line.replace(WEEKDAY_PREFIX, '');
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(s);
  let y, mo, d;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(s))) { mo = +m[1]; d = +m[2]; y = resolveYear(mo, d, m[3] ? +m[3] : 0, ref); }
  else if ((m = /^([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?\b/i.exec(s)) && MONTHS[m[1].slice(0, m[1].toLowerCase().startsWith('sept') ? 4 : 3).toLowerCase()]) {
    mo = MONTHS[m[1].slice(0, m[1].toLowerCase().startsWith('sept') ? 4 : 3).toLowerCase()]; d = +m[2]; y = resolveYear(mo, d, m[3] ? +m[3] : 0, ref);
  } else return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return { date: `${y}-${pad(mo)}-${pad(d)}`, rest: s.slice(m[0].length).replace(/^[\s:,\-–—]+/, '') };
}

function splitItems(s) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if ((ch === ',' || ch === ';' || ch === '|' || ch === '•') && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

function toItem(date, meal, text) {
  const m = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(text);
  return m && m[1] ? { date, meal, name: m[1].trim(), notes: m[2].trim() } : { date, meal, name: text, notes: '' };
}

function parseTable(rows, ref) {
  const head = rows[0].map((c) => c.trim().toLowerCase());
  const di = head.findIndex((c) => /date|day/.test(c));
  const ii = head.findIndex((c) => /item|menu|food|entr|name|dish/.test(c));
  if (di < 0 || ii < 0) return null;
  const mi = head.findIndex((c) => /meal|station|line|type|category/.test(c));
  const ni = head.findIndex((c) => /note|allerg|desc|comment/.test(c));
  const items = [];
  for (const r of rows.slice(1)) {
    const dt = readDate(String(r[di] ?? '').trim(), ref);
    if (!dt) continue;
    for (const name of splitItems(String(r[ii] ?? ''))) {
      items.push({ date: dt.date, meal: (mi >= 0 && r[mi]?.trim()) || 'Lunch', name, notes: ni >= 0 ? String(r[ni] ?? '').trim() : '' });
    }
  }
  return items;
}

export function mockParseText(text, ref) {
  const warnings = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines[0]?.includes('\t')) {
    const t = parseTable(lines.map((l) => l.split('\t')), ref);
    if (t) return { items: t, warnings };
  }
  const items = [];
  let date = null, skipped = 0;
  for (const raw of lines) {
    const line = raw.replace(/^[-*•]\s*/, '');
    const dt = readDate(line, ref);
    if (dt) {
      date = dt.date;
      if (dt.rest) addLine(dt.rest);
      continue;
    }
    if (!date) { skipped++; continue; }
    addLine(line);
  }
  function addLine(line) {
    let meal = 'Lunch', body = line;
    const lab = /^([A-Za-z][A-Za-z &/']{1,24}):\s*(.+)$/.exec(line);
    if (lab) { meal = lab[1].trim(); body = lab[2]; }
    for (const part of splitItems(body)) items.push(toItem(date, meal, part));
  }
  if (skipped) warnings.push(`Ignored ${skipped} line(s) before the first date.`);
  return { items, warnings };
}

// ---- Sample menu used for binary files in mock mode and for the seed script ----
const WEEK = [
  [['Cheese pizza', 'vegetarian'], ['Caesar salad', ''], ['Steamed broccoli', ''], ['Fruit cup', '']],
  [['Chicken tacos', ''], ['Spanish rice', ''], ['Black beans', 'vegetarian'], ['Orange slices', '']],
  [['Spaghetti with meat sauce', ''], ['Garlic breadstick', ''], ['Green beans', ''], ['Applesauce', '']],
  [['Crispy chicken sandwich', ''], ['Sweet potato fries', ''], ['Coleslaw', ''], ['Banana', '']],
  [['Fish sticks', ''], ['Mac and cheese', 'vegetarian'], ['Corn', ''], ['Chocolate chip cookie', 'contains nuts']],
];
export function sampleWeek(monday, variant = 0) {
  const items = [];
  for (let i = 0; i < 5; i++) {
    const day = WEEK[(i + variant) % 5];
    day.forEach(([name, notes], j) => items.push({ date: addDays(monday, i), meal: j < 2 ? 'Main line' : 'Sides', name, notes }));
  }
  return items;
}

export function mockParse(input, { today }) {
  if (input.kind === 'text') return mockParseText(input.text, today);
  return {
    items: sampleWeek(weekStart(today)),
    warnings: ['MOCK parser: the file contents were not read. A sample menu for this week was returned instead.'],
  };
}
export { isWeekday };
