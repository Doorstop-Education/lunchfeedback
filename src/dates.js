export const ymd = (d) => d.toISOString().slice(0, 10);

export function isYmd(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && ymd(d) === s;
}

export function addDays(s, n) {
  const d = new Date(s + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return ymd(d);
}

export function todayIn(tz, now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return ymd(now);
  }
}

/** Monday of the week containing date s. */
export function weekStart(s) {
  const dow = (new Date(s + 'T00:00:00Z').getUTCDay() + 6) % 7;
  return addDays(s, -dow);
}

export function isWeekday(s) {
  const d = new Date(s + 'T00:00:00Z').getUTCDay();
  return d >= 1 && d <= 5;
}
