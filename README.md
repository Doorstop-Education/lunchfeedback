# Lunch Feedback

Students give quick, anonymous feedback on their school lunch menu. Staff upload the menu in any format, an AI turns it into dated items, and a printable QR flyer sends students to a readable link like `/lincoln-high-school`.

- Node 24, `node:http`, `node:sqlite`, `node:test`. Vanilla ES-module front end, no build step.
- No student accounts, names, analytics, or third-party requests. See [PRIVACY.md](PRIVACY.md).
- MIT licensed. Source: https://github.com/Doorstop-Education/lunchfeedback

## Quick start

```sh
npm install
npm run seed      # optional: demo school, 4 weeks of menus + fake feedback
npm run dev       # PARSER=mock, http://127.0.0.1:3000
npm test
```

Demo login after seeding: `demo@example.com` / `demo-password-123`; student page at `/lincoln-high-school`.
Without seeding: open `/signup`, create an account, add your school, then go to **Menu**. Try `sample/menu.txt` or `sample/menu.csv`.

## How it works

1. **Staff** sign up (email + password, scrypt-hashed) and create a school. The slug comes from the name; on a collision the city is added, then a number (`lincoln-high-school`, `-springfield`, `-springfield-2`). The slug never changes after creation so printed flyers keep working. Route words (`login`, `api`, `admin`, `static`, ...) are reserved.
2. **Menu upload**: PDF, image (PNG/JPEG/WebP/GIF), DOCX, XLSX, CSV/TSV, TXT, or pasted text. Files are sniffed by content, not just extension. The parser returns dated items (date, meal/station, name, notes), staff review and edit them, then publish. Publishing replaces the menu for the dates in the draft; removed items are deactivated rather than deleted so past feedback survives.
3. **Students** open `/<slug>`: today's menu, 1-5 faces per item, optional 200-character comment, "I didn't eat it", and a day picker for the last 14 days.
4. **Dashboard** (`/admin`): averages per day and per item, weekly trend, most/least liked, recent comments (hide/unhide), CSV export.
4b. **No menu today?** Students get a "Tell the kitchen anything" box; those comments show in Recent comments as General and in the CSV.
5. **Flyer**: `/<slug>/flyer?size=letter|a4` (add `&layout=2up` for two per page; print CSS, use Print -> Save as PDF) and `/<slug>/flyer.svg?download=1`. QR codes are generated locally.
6. **Staff onboarding**: a skippable 5-step guide and a first-run checklist on the dashboard. State is stored per account (`GET /api/me`, `PATCH /api/me/onboarding`); `POST /api/menu/sample` loads a sample week as a draft.

Fonts: Geist (SIL OFL, see `public/fonts/OFL.txt`) is self-hosted as woff2; nothing loads from third parties.

## Configuration (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `PORT`, `HOST` | `3000`, `127.0.0.1` | Listen address. Use `HOST=0.0.0.0` in containers. |
| `DB_PATH` | `data/lunch.db` | SQLite file (directory is created). |
| `PUBLIC_URL` | request Host | Canonical origin used in QR codes, e.g. `https://lunch.example.org`. **Set this in production.** |
| `PARSER` | `openai` if a key exists or in production, else `mock` | `openai` or `mock` (deterministic, offline). |
| `OPENAI_API_KEY` | none | Read from the environment only. Never stored or logged. |
| `OPENAI_MODEL` | `gpt-6-luna` | Model for parsing. |
| `OPENAI_REASONING_EFFORT` | `medium` | Reasoning effort for parsing. |
| `MAX_UPLOAD_MB` | `10` | Upload limit (images over 10 MB are refused by the API step with a friendly message). |
| `APP_SECRET` | random per start | Keys the daily-rotating IP hash. |
| `TRUST_PROXY` | `0` | Set `1` behind a reverse proxy to use the last `X-Forwarded-For` hop and `X-Forwarded-Proto`. |
| `COOKIE_SECURE` | on if `PUBLIC_URL` is https | Adds `Secure` to cookies. |
| `DEFAULT_TZ` | `America/New_York` | Fallback school time zone ("today" is computed per school). |
| `BLOCKLIST_FILE` | none | Extra words (one per line) masked in comments. |

## Menu parsing

`PARSER=openai` calls the OpenAI Responses API (plain `fetch`, no SDK) with structured outputs: a strict JSON schema, so the reply is always a menu object. Requests set `store: false`. PDFs go as `input_file`, images as `input_image`, and other formats as extracted text. The output is then re-validated server side (dates, lengths, dedupe) and always shown to staff for review before anything is public. `PARSER=mock` handles pasted text, CSV, DOCX and XLSX with simple rules and returns a sample week for PDFs/images; tests use it.

## Self-hosting

```sh
git clone https://github.com/Doorstop-Education/lunchfeedback.git && cd lunchfeedback
npm ci --omit=dev
export PUBLIC_URL=https://lunch.example.org HOST=127.0.0.1 PORT=3000 TRUST_PROXY=1
export APP_SECRET=$(openssl rand -hex 32) OPENAI_API_KEY=sk-...
node src/server.js
```

- Put it behind a TLS-terminating reverse proxy (Caddy, nginx) and forward `Host`, `X-Forwarded-For`, `X-Forwarded-Proto`. The app sets HSTS and `Secure` cookies when `PUBLIC_URL` is https.
- Run under systemd or a container with a persistent volume for `DB_PATH`. Back up the SQLite file (`sqlite3 lunch.db ".backup out.db"`).
- Rate limits are in memory, so run a single process.
- To delete everything, delete the database file.

## Deploying on a fresh Ubuntu 24.04 VM (Caddy + systemd)

Point your domain's DNS A record at the VM, then as root from a checkout of this repo:

```sh
sudo DOMAIN=lunch.example.org bash deploy/setup.sh
```

The script is idempotent (re-run it to deploy an update). It installs Node 24 (NodeSource) and Caddy, creates an unprivileged `lunch` user, copies the app to `/opt/lunch-feedback`, writes `/etc/lunch-feedback/env` once (with a generated `APP_SECRET`), installs a hardened systemd unit (`deploy/lunch-feedback.service`: `ProtectSystem=strict`, writes only to `/var/lib/lunch-feedback`, no capabilities), a Caddyfile (`deploy/Caddyfile`: automatic HTTPS, security headers, 11 MB body limit for the 10 MB upload cap, logs without query strings or client IPs), a daily SQLite backup timer (14 copies in `/var/backups/lunch-feedback`), and a firewall for SSH, 80 and 443.

Then edit `/etc/lunch-feedback/env` and `systemctl restart lunch-feedback`:

| Variable | Notes |
|---|---|
| `APP_SECRET` | Required in production: the app refuses to start without it (16+ characters). Generated for you. |
| `PUBLIC_URL` | `https://your-domain`. Used in QR codes; https also turns on `Secure` cookies and HSTS. |
| `DATA_DIR` | Database folder (`/var/lib/lunch-feedback`); same as `DB_PATH=$DATA_DIR/lunch.db`. |
| `HOST`, `PORT` | `127.0.0.1`, `3000`. Caddy is the only thing that should reach it. |
| `TRUST_PROXY` | `1`: use the last `X-Forwarded-For` hop (Caddy overwrites it with the real client address). Leave unset when the app faces the internet directly. |
| `PARSER`, `OPENAI_API_KEY` | With no key, file uploads answer "AI parsing isn't configured. Paste the menu as text instead." and pasted text still works. |

Check it: `systemctl status lunch-feedback`, `curl -s https://your-domain/healthz`, `journalctl -u lunch-feedback -f`. Installing by bare IP (`DOMAIN=203.0.113.7`) serves plain HTTP for a first test only.

## Security notes

Strict CSP (`script-src 'self'`, no inline script/style), CSRF token on all authenticated state-changing requests plus Origin / `Sec-Fetch-Site` checks, JSON-only anonymous POSTs, scrypt passwords, hashed session ids, rate limits on login, signup, feedback and AI parsing, upload size and magic-byte type checks, uploads processed in memory only, CSV export neutralizes spreadsheet formulas.

## Layout

```
src/        server (app.js routes, parser/, feedback.js, stats.js, flyer.js, ...)
public/     HTML shells + static/ ES modules and CSS
scripts/    seed.js
sample/     example menus to upload
tests/      node:test suites
```

Dependencies: `qrcode` (local QR generation), `fflate` (unzip DOCX/XLSX to read their XML; tiny, no transitive dependencies).

## License

MIT. Copyright (c) 2026 Doorstop Education. Maintained by Doorstop Education.
