import { isYmd } from '../dates.js';

const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export const MAX_ITEMS = 2000;

/** Validate/normalize raw parser output into items safe to store. Never throws. */
export function normalizeItems(raw) {
  const warnings = [];
  const seen = new Set();
  const items = [];
  const list = Array.isArray(raw) ? raw : [];
  let dropped = 0;
  for (const r of list) {
    const date = typeof r?.date === 'string' ? r.date.trim() : '';
    const name = clean(r?.name, 120);
    const year = Number(date.slice(0, 4));
    if (!isYmd(date) || year < 2000 || year > 2100 || !name) { dropped++; continue; }
    const meal = clean(r?.meal, 40) || 'Lunch';
    const key = `${date}|${meal.toLowerCase()}|${name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ date, meal, name, notes: clean(r?.notes, 200) });
    if (items.length >= MAX_ITEMS) { warnings.push(`Only the first ${MAX_ITEMS} items were kept.`); break; }
  }
  if (dropped) warnings.push(`${dropped} row(s) were dropped because the date or item name was missing or invalid.`);
  items.sort((a, b) => a.date.localeCompare(b.date));
  return { items, warnings };
}
