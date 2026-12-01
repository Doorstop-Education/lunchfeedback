/** In-memory sliding-window limiter. Keys are hashes; nothing is persisted. */
export class RateLimiter {
  constructor() { this.hits = new Map(); }
  hit(key, { max, windowMs }, nowMs = Date.now()) {
    const arr = (this.hits.get(key) || []).filter((t) => nowMs - t < windowMs);
    if (arr.length >= max) {
      this.hits.set(key, arr);
      return { ok: false, retryAfter: Math.ceil((windowMs - (nowMs - arr[0])) / 1000) };
    }
    arr.push(nowMs);
    this.hits.set(key, arr);
    if (this.hits.size > 20000) this.sweep(nowMs, windowMs);
    return { ok: true, retryAfter: 0 };
  }
  sweep(nowMs, windowMs) {
    for (const [k, v] of this.hits) if (!v.length || nowMs - v[v.length - 1] > windowMs) this.hits.delete(k);
  }
}
