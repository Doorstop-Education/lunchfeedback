#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 VM for Lunch Feedback behind Caddy. Run as root from a checkout of the repo:
#   sudo DOMAIN=lunchfeedback.com bash deploy/setup.sh
# The domain must be proxied through Cloudflare: the site accepts web traffic only from Cloudflare (deploy/cloudflare-only.sh).
# Put a Cloudflare Origin CA certificate at /etc/lunch-feedback/origin.pem + origin.key for SSL mode "Full (strict)".
# Safe to run again: re-running is how updates are deployed. It never overwrites the env file, APP_SECRET or the database.
set -euo pipefail

DOMAIN="${DOMAIN:-}"
[ -n "$DOMAIN" ] || { echo "Set DOMAIN, e.g. sudo DOMAIN=lunch.example.org bash deploy/setup.sh"; exit 1; }
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR=/opt/lunch-feedback
DATA_DIR=/var/lib/lunch-feedback
ENV_DIR=/etc/lunch-feedback

PUBLIC_URL="https://${DOMAIN}"

echo "== packages"
apt-get update -q
DEBIAN_FRONTEND=noninteractive apt-get install -yq ca-certificates curl gnupg rsync sqlite3 ufw unattended-upgrades debian-keyring debian-archive-keyring apt-transport-https
dpkg-reconfigure -f noninteractive unattended-upgrades

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ]; then
  echo "== Node.js 24 (NodeSource)"
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -yq nodejs
fi

if ! command -v caddy >/dev/null; then
  echo "== Caddy"
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q && apt-get install -yq caddy
fi

echo "== user and directories"
id lunch >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin lunch
mkdir -p "$APP_DIR" "$DATA_DIR" "$ENV_DIR" /var/log/caddy /var/backups/lunch-feedback
chown lunch:lunch "$DATA_DIR" /var/backups/lunch-feedback && chmod 700 "$DATA_DIR" /var/backups/lunch-feedback
chown caddy:caddy /var/log/caddy

echo "== app"
rsync -a --delete --exclude .git --exclude node_modules --exclude data --exclude deploy "$REPO_DIR/" "$APP_DIR/"
(cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund)
chown -R root:root "$APP_DIR"

echo "== settings (${ENV_DIR}/env)"
if [ ! -f "$ENV_DIR/env" ]; then
  (umask 077; cat > "$ENV_DIR/env" <<ENV
# Lunch Feedback settings. See README.md for every option. Restart after editing: systemctl restart lunch-feedback
PUBLIC_URL=${PUBLIC_URL}
APP_SECRET=$(openssl rand -hex 32)
HOST=127.0.0.1
PORT=3000
DATA_DIR=${DATA_DIR}
TRUST_PROXY=1
# Menu reading from PDFs and photos needs a key. Without one, staff can still paste the menu as text.
PARSER=openai
OPENAI_API_KEY=
# OPENAI_MODEL=gpt-6.1-terra
# OPENAI_REASONING_EFFORT=medium
ENV
  )
fi
# An env file from an earlier run that lacks APP_SECRET gets one; existing values are never changed.
if ! grep -q '^APP_SECRET=.\+' "$ENV_DIR/env"; then
  sed -i '/^APP_SECRET=/d' "$ENV_DIR/env"; echo "APP_SECRET=$(openssl rand -hex 32)" >> "$ENV_DIR/env"
fi
chown root:lunch "$ENV_DIR" "$ENV_DIR/env" && chmod 750 "$ENV_DIR" && chmod 640 "$ENV_DIR/env"

echo "== services"
cp "$REPO_DIR/deploy/lunch-feedback.service" "$REPO_DIR/deploy/lunch-feedback-backup.service" "$REPO_DIR/deploy/lunch-feedback-backup.timer" \
   "$REPO_DIR/deploy/cloudflare-ips.service" "$REPO_DIR/deploy/cloudflare-ips.timer" /etc/systemd/system/
install -m 755 "$REPO_DIR/deploy/cloudflare-only.sh" /usr/local/sbin/lunch-cloudflare-only
install -m 644 "$REPO_DIR/deploy/Caddyfile" "$ENV_DIR/Caddyfile.template"
systemctl daemon-reload
systemctl enable lunch-feedback.service lunch-feedback-backup.timer cloudflare-ips.timer
# restart, not just start: a re-run of this script is how updates are deployed
systemctl restart lunch-feedback.service
systemctl enable caddy
systemctl start lunch-feedback-backup.timer cloudflare-ips.timer

echo "== Cloudflare only (firewall + Caddy)"
DOMAIN="$DOMAIN" TEMPLATE="$ENV_DIR/Caddyfile.template" bash /usr/local/sbin/lunch-cloudflare-only

sleep 2
systemctl is-active --quiet lunch-feedback && curl -fsS http://127.0.0.1:3000/healthz >/dev/null && echo "App is up."
echo
echo "Done. ${PUBLIC_URL}"
echo "Next: set OPENAI_API_KEY in ${ENV_DIR}/env (optional), then: systemctl restart lunch-feedback"
echo "Back up ${ENV_DIR}/env (it holds APP_SECRET) and /var/backups/lunch-feedback somewhere off this machine."
