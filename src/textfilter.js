import { readFileSync } from 'node:fs';

const BASE_WORDS = ['fuck', 'fucking', 'shit', 'shitty', 'bitch', 'asshole', 'bastard', 'dick', 'cunt', 'piss', 'crap', 'bullshit', 'wtf', 'stfu'];
let extra = [];
export function loadBlocklist(file) {
  if (!file) return;
  extra = readFileSync(file, 'utf8').split(/\r?\n/).map((w) => w.trim().toLowerCase()).filter(Boolean);
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const URL_RE = /\b(?:https?:\/\/|www\.)\S+/gi;
const PHONE = /(?:\+?\d[\s().-]{0,2}){7,}\d/g;
const HANDLE = /(^|\s)@[a-z0-9_.]{2,}/gi;

function leetNormalize(s) {
  return s.toLowerCase().replace(/[@4]/g, 'a').replace(/[3]/g, 'e').replace(/[1!|]/g, 'i').replace(/0/g, 'o').replace(/[$5]/g, 's');
}

/** Returns { text, flagged } with PII removed and profanity masked. */
export function sanitizeComment(raw, maxLen = 200) {
  let text = String(raw ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  let flagged = false;
  const before = text;
  text = text.replace(EMAIL, '[removed]').replace(URL_RE, '[removed]').replace(PHONE, '[removed]').replace(HANDLE, '$1[removed]');
  if (text !== before) flagged = true;
  const words = [...BASE_WORDS, ...extra];
  text = text.replace(/[\p{L}\p{N}$@!|]+/gu, (w) => {
    const n = leetNormalize(w);
    if (words.some((bad) => n === bad || (bad.length > 4 && n.includes(bad)))) {
      flagged = true;
      return '*'.repeat(Math.min(w.length, 6));
    }
    return w;
  });
  text = text.slice(0, maxLen).trim();
  return { text, flagged };
}
