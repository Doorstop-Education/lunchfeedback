import { HttpError } from './errors.js';
import { sanitizeComment } from './textfilter.js';
import { addDays, isYmd } from './dates.js';

export const MAX_COMMENT = 200;

/**
 * Create or update one device's feedback on one menu item.
 * Rules: item must belong to the school, be active, and be dated today or up to `windowDays` ago.
 * One row per (item, device); resubmitting updates it.
 */
export function submitFeedback(db, { school, itemId, deviceHash, rating, didntEat, comment, today, windowDays = 14 }) {
  const item = db.prepare('SELECT id, date FROM menu_items WHERE id = ? AND school_id = ? AND active = 1').get(Number(itemId) || 0, school.id);
  if (!item) throw new HttpError(404, 'That menu item was not found.');
  if (item.date > today) throw new HttpError(400, 'You can only give feedback once the day has arrived.');
  if (item.date < addDays(today, -windowDays)) throw new HttpError(400, `Feedback is open for the last ${windowDays} days.`);

  let r = null;
  if (rating !== undefined && rating !== null && rating !== '') {
    r = Number(rating);
    if (!Number.isInteger(r) || r < 1 || r > 5) throw new HttpError(400, 'Rating must be 1 to 5.');
  }
  const skipped = didntEat === true || didntEat === 1 || didntEat === 'true';
  if (comment !== undefined && typeof comment !== 'string') throw new HttpError(400, 'Invalid comment.');
  const { text, flagged } = sanitizeComment(comment ?? '', MAX_COMMENT);
  if (r === null && !skipped && !text) throw new HttpError(400, 'Choose a rating, "didn\'t eat it", or write a comment.');
  if (skipped) r = null; // "didn't eat it" replaces any rating

  const existing = db.prepare('SELECT id, comment, hidden FROM feedback WHERE item_id = ? AND device_hash = ?').get(item.id, deviceHash);
  // Changing the comment text re-opens a comment staff had hidden only if it actually changed.
  const hidden = existing && existing.comment === text ? existing.hidden : 0;
  if (existing) {
    db.prepare('UPDATE feedback SET rating = ?, didnt_eat = ?, comment = ?, hidden = ?, updated_day = ? WHERE id = ?')
      .run(r, skipped ? 1 : 0, text, hidden, today, existing.id);
  } else {
    db.prepare('INSERT INTO feedback (item_id, device_hash, rating, didnt_eat, comment, hidden, created_day, updated_day) VALUES (?,?,?,?,?,0,?,?)')
      .run(item.id, deviceHash, r, skipped ? 1 : 0, text, today, today);
  }
  return { rating: r, didnt_eat: skipped, comment: text, filtered: flagged, updated: !!existing };
}

/**
 * A plain-text comment for a day that has no published menu ("Tell the kitchen anything"). Same text filters and length
 * limit as item comments; one per device per day, resubmitting replaces it.
 */
export function submitGeneral(db, { school, date, deviceHash, comment, today, windowDays = 14 }) {
  if (!isYmd(date)) throw new HttpError(400, 'Invalid date.');
  if (date > today) throw new HttpError(400, 'You can only comment once the day has arrived.');
  if (date < addDays(today, -windowDays)) throw new HttpError(400, `Feedback is open for the last ${windowDays} days.`);
  if (typeof comment !== 'string') throw new HttpError(400, 'Write a comment first.');
  if (db.prepare('SELECT 1 FROM menu_items WHERE school_id = ? AND date = ? AND active = 1 LIMIT 1').get(school.id, date)) {
    throw new HttpError(409, 'This day has a menu. Rate the items instead.');
  }
  const { text, flagged } = sanitizeComment(comment, MAX_COMMENT);
  if (!text) throw new HttpError(400, 'Write a comment first.');
  const existing = db.prepare('SELECT id, comment, hidden FROM general_feedback WHERE school_id = ? AND date = ? AND device_hash = ?').get(school.id, date, deviceHash);
  if (existing) {
    db.prepare('UPDATE general_feedback SET comment = ?, hidden = ?, updated_day = ? WHERE id = ?').run(text, existing.comment === text ? existing.hidden : 0, today, existing.id);
  } else {
    db.prepare('INSERT INTO general_feedback (school_id, date, device_hash, comment, hidden, created_day, updated_day) VALUES (?,?,?,?,0,?,?)').run(school.id, date, deviceHash, text, today, today);
  }
  return { comment: text, filtered: flagged, updated: !!existing };
}
