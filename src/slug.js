// Readable public survey slugs: /lincoln-high-school -> /lincoln-high-school-springfield -> ...-2
export const RESERVED = new Set([
  'login', 'logout', 'signup', 'register', 'api', 'admin', 'static', 'assets', 'public', 'privacy', 'terms',
  'about', 'help', 'support', 'flyer', 'flyers', 'dashboard', 'app', 'www', 'health', 'healthz', 'status',
  'robots', 'favicon', 'sitemap', 'school', 'schools', 'new', 'settings', 'account', 'menu', 'feedback',
  'export', 'null', 'undefined', 'index', 'home', 'contact', 'download', 'downloads', 'qr', 'survey',
]);

export function slugify(input, max = 48) {
  const s = String(input ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s.slice(0, max).replace(/-+$/, '');
}

export function isValidSlug(s) {
  return typeof s === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) && s.length <= 64;
}

/** Yields candidate slugs in order of preference. */
export function* slugCandidates(name, city) {
  const base = slugify(name) || 'school';
  const c = slugify(city);
  if (!RESERVED.has(base) && base.length >= 3) yield base;
  const withCity = c ? `${base}-${c}`.slice(0, 60).replace(/-+$/, '') : `${base}-school`;
  if (!RESERVED.has(withCity)) yield withCity;
  for (let n = 2; n < 10000; n++) yield `${withCity}-${n}`;
}

export function generateSlug(name, city, isTaken) {
  for (const cand of slugCandidates(name, city)) {
    if (!RESERVED.has(cand) && !isTaken(cand)) return cand;
  }
  throw new Error('could not generate slug');
}
