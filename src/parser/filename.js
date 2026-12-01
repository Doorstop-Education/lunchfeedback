// Guess which dates a menu file covers from its file name, e.g. "December 2026 menu.pdf",
// "Lunch_Menu_Week_of_12-7.docx", "Dec 7-18.xlsx", "jan26.pdf". Returns { from, to, kind } or null.
// It is only a hint: staff confirm or adjust the range in the review step.
import { addDays, weekStart, isWeekday, isYmd } from '../dates.js';

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const monthNo = (s) => MONTHS[s.slice(0, 3)];
const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const diffDays = (a, b) => Math.abs(new Date(a + 'T00:00:00Z') - new Date(b + 'T00:00:00Z')) / 86400000;

/** The year that puts month/day closest to today when the name gives none. */
function nearestYear(m, d, today) {
  const y0 = Number(today.slice(0, 4));
  let best = y0, bestDiff = Infinity;
  for (const y of [y0 - 1, y0, y0 + 1]) {
    if (d > dim(y, m)) continue;
    const dd = diffDays(ymd(y, m, d), today);
    if (dd < bestDiff) { best = y; bestDiff = dd; }
  }
  return best;
}
const fullYear = (s) => (s.length === 2 ? 2000 + Number(s) : Number(s));

const wholeMonth = (y, m) => ({ from: ymd(y, m, 1), to: ymd(y, m, dim(y, m)), kind: 'month' });
function weekFrom(date) {
  if (!isYmd(date)) return null;
  const monday = isWeekday(date) ? weekStart(date) : addDays(weekStart(date), 7);
  return { from: isWeekday(date) ? date : monday, to: addDays(monday, 4), kind: 'week' };
}

export function inferRange(filename, today) {
  if (typeof filename !== 'string' || !filename.trim()) return null;
  const base = filename.split(/\\/).pop().replace(/\.[a-z0-9]{1,5}$/i, '');
  const s = ' ' + base.toLowerCase().replace(/[_.,()]+/g, ' ').replace(/\s+/g, ' ') + ' ';
  let m;

  // 2026-12-07 [to 2026-12-18]
  const isos = [...s.matchAll(/(\d{4})-(\d{1,2})-(\d{1,2})/g)].map((x) => ymd(+x[1], +x[2], +x[3])).filter(isYmd);
  if (isos.length >= 2) return { from: isos[0] <= isos[1] ? isos[0] : isos[1], to: isos[0] <= isos[1] ? isos[1] : isos[0], kind: 'range' };
  if (isos.length === 1) return weekFrom(isos[0]);

  // "week of 12-7", "week of dec 7", "wk 12/7"
  if ((m = /week\s*(?:of|starting|beginning)?\s*(?:(\d{1,2})[-/ ](\d{1,2})(?:[-/ ](\d{2,4}))?|(?:the )?(?:([a-z]+)\.? (\d{1,2})))/.exec(s)) && (m[1] || (m[4] && MONTHS[m[4].slice(0, 3)]))) {
    const mo = m[1] ? +m[1] : monthNo(m[4]), d = m[1] ? +m[2] : +m[5];
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      const y = m[3] ? fullYear(m[3]) : nearestYear(mo, d, today);
      if (d <= dim(y, mo)) return weekFrom(ymd(y, mo, d));
    }
  }

  // "dec 7-18", "december 7 to 18" (a day range inside one month)
  if ((m = new RegExp(`\\b${MON}\\.? (\\d{1,2})(?:st|nd|rd|th)? ?(?:-|–|to|through) ?(\\d{1,2})(?:st|nd|rd|th)?\\b(?:[ -](\\d{4}))?`).exec(s))) {
    const mo = monthNo(m[1]), d1 = +m[2], d2 = +m[3];
    const y = m[4] ? +m[4] : nearestYear(mo, d1, today);
    if (d1 >= 1 && d2 > d1 && d2 <= dim(y, mo)) return { from: ymd(y, mo, d1), to: ymd(y, mo, d2), kind: 'range' };
  }

  // two months: "nov-dec 2026", "november december"
  if ((m = new RegExp(`\\b${MON}\\.?[ -]+${MON}\\b(?:[ -](\\d{4}))?`).exec(s))) {
    const a = monthNo(m[1]), b = monthNo(m[2]);
    if (a !== b) {
      const yb = m[3] ? +m[3] : nearestYear(b, 1, today);
      const ya = a > b ? yb - 1 : yb;
      return { from: ymd(ya, a, 1), to: ymd(yb, b, dim(yb, b)), kind: 'range' };
    }
  }

  // month name + 4-digit year: "december 2026", "dec-2026"
  if ((m = new RegExp(`\\b${MON}\\.?[ -]?(\\d{4})\\b`).exec(s))) return wholeMonth(+m[2], monthNo(m[1]));
  // glued two digits: "jan26" is January 2026 when 26 is a plausible year, otherwise the 26th
  if ((m = new RegExp(`\\b${MON}(\\d{2})\\b`).exec(s))) {
    const mo = monthNo(m[1]), n = +m[2], y0 = Number(today.slice(0, 4)), y = 2000 + n;
    if (y >= y0 - 1 && y <= y0 + 2) return wholeMonth(y, mo);
    if (n >= 1 && n <= 31) { const yy = nearestYear(mo, n, today); if (n <= dim(yy, mo)) return weekFrom(ymd(yy, mo, n)); }
    return null;
  }
  // "dec 7" or "december 7th": the week starting then
  if ((m = new RegExp(`\\b${MON}\\.? (\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\d)`).exec(s))) {
    const mo = monthNo(m[1]), d = +m[2], y = nearestYear(mo, d, today);
    if (d >= 1 && d <= dim(y, mo)) return weekFrom(ymd(y, mo, d));
  }
  // "12-2026", "2026-12"
  if ((m = /(?:^|\D)(\d{1,2})[-/](\d{4})(?!\d)/.exec(s)) && +m[1] >= 1 && +m[1] <= 12) return wholeMonth(+m[2], +m[1]);
  if ((m = /(?<!\d)(\d{4})[-/](\d{1,2})(?![-/\d])/.exec(s)) && +m[2] >= 1 && +m[2] <= 12) return wholeMonth(+m[1], +m[2]);
  // "12-7-26", "12-7"
  if ((m = /(?<!\d)(\d{1,2})[-/](\d{1,2})(?:[-/](\d{2,4}))?(?!\d)/.exec(s))) {
    const mo = +m[1], d = +m[2];
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      const y = m[3] ? fullYear(m[3]) : nearestYear(mo, d, today);
      if (d <= dim(y, mo)) return weekFrom(ymd(y, mo, d));
    }
  }
  // a month name alone: "december menu"
  if ((m = new RegExp(`\\b${MON}\\b`).exec(s))) { const mo = monthNo(m[1]); return wholeMonth(nearestYear(mo, 15, today), mo); }
  return null;
}

/** First and last date among items. */
export function itemSpan(items) {
  if (!items.length) return null;
  const ds = items.map((i) => i.date).sort();
  return { from: ds[0], to: ds[ds.length - 1] };
}
