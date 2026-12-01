import { scrypt, randomBytes, timingSafeEqual, createHash, createHmac } from 'node:crypto';
import { ymd } from './dates.js';

const N = 16384, R = 8, P = 1, KEYLEN = 64;

function derive(password, salt, n, r, p, len) {
  return new Promise((res, rej) =>
    scrypt(password.normalize('NFKC'), salt, len, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? rej(e) : res(k))));
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await derive(password, salt, N, R, P, KEYLEN);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const [alg, n, r, p, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hash, 'base64');
  const key = await derive(password, Buffer.from(salt, 'base64'), +n, +r, +p, expected.length);
  return timingSafeEqual(key, expected);
}

// A throwaway hash so unknown-email logins cost the same as real ones.
export const DUMMY_HASH = await hashPassword('dummy-password-for-timing');

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Hash an IP with a salt that rotates daily; only ever held in memory, never stored. */
export function hashIp(ip, secret, now = new Date()) {
  const salt = createHmac('sha256', secret).update('ip-salt-' + ymd(now)).digest();
  return createHmac('sha256', salt).update(String(ip)).digest('hex').slice(0, 32);
}

export function validEmail(e) {
  return typeof e === 'string' && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
}
