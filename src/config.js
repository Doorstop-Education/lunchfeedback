import { randomBytes } from 'node:crypto';

/** Throws if a production deployment is missing something it cannot safely default. */
export function assertProductionConfig(config, env = process.env) {
  if (!config.production) return;
  if (!env.APP_SECRET || env.APP_SECRET.length < 16) throw new Error('APP_SECRET (16+ characters) is required when NODE_ENV=production.');
  if (config.publicUrl && !/^https?:\/\//.test(config.publicUrl)) throw new Error('PUBLIC_URL must start with http:// or https://');
}

export function loadConfig(env = process.env, overrides = {}) {
  const publicUrl = (env.PUBLIC_URL || '').replace(/\/+$/, '');
  const apiKey = env.OPENAI_API_KEY || '';
  const production = env.NODE_ENV === 'production';
  // In production a missing key must not fall back to the mock (it would invent a sample menu for files):
  // the parser stays 'openai' and file uploads answer "AI parsing isn't configured" while pasted text still works.
  // PARSER=mock forces the offline reader; anything else (including the old value 'claude') means the AI parser.
  const parser = env.PARSER === 'mock' ? 'mock' : env.PARSER || apiKey || production ? 'openai' : 'mock';
  return {
    port: Number(env.PORT || 3000),
    host: env.HOST || '127.0.0.1',
    production,
    dbPath: env.DB_PATH || `${(env.DATA_DIR || 'data').replace(/\/+$/, '')}/lunch.db`,
    publicUrl, // e.g. https://lunch.example.org ; used for QR codes. Falls back to the request Host.
    parser, // 'openai' | 'mock'
    openaiApiKey: apiKey,
    model: env.OPENAI_MODEL || 'gpt-6.1-terra',
    reasoningEffort: env.OPENAI_REASONING_EFFORT || 'medium',
    maxUploadBytes: Number(env.MAX_UPLOAD_MB || 10) * 1024 * 1024,
    trustProxy: env.TRUST_PROXY === '1',
    secureCookies: env.COOKIE_SECURE ? env.COOKIE_SECURE === '1' : publicUrl.startsWith('https://'),
    secret: env.APP_SECRET || randomBytes(32).toString('hex'),
    defaultTimezone: env.DEFAULT_TZ || 'America/New_York',
    blocklistFile: env.BLOCKLIST_FILE || '',
    windowDays: 14, // how far back students can leave feedback
    sessionDays: 14,
    limits: {
      feedback: { max: 120, windowMs: 10 * 60_000 }, // per IP hash
      feedbackDevice: { max: 60, windowMs: 10 * 60_000 },
      auth: { max: 10, windowMs: 15 * 60_000 },
      signup: { max: 10, windowMs: 60 * 60_000 },
      parse: { max: 20, windowMs: 60 * 60_000 }, // AI calls per staff user
    },
    ...overrides,
  };
}
