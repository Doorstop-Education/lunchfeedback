import { loadConfig, assertProductionConfig } from './config.js';
import { openDb } from './db.js';
import { createApp } from './app.js';

const config = loadConfig();
try { assertProductionConfig(config); } catch (e) { console.error(`Refusing to start: ${e.message}`); process.exit(1); }
if (!process.env.APP_SECRET) console.warn('APP_SECRET is not set: using a random one (IP-hash salts reset on restart; this is fine).');
if (config.parser === 'mock') console.warn('PARSER=mock: menu files are not sent to an AI. Set OPENAI_API_KEY for real parsing.');
if (config.parser === 'openai' && !config.openaiApiKey) console.warn("OPENAI_API_KEY is missing: file uploads will say AI parsing isn't configured; pasted text still works.");
const db = openDb(config.dbPath);
const { server } = createApp({ config, db });
server.listen(config.port, config.host, () => console.log(`Lunch Feedback listening on http://${config.host}:${config.port} (parser: ${config.parser})`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => { db.close(); process.exit(0); }));
