#!/usr/bin/env bash
# Makes Cloudflare the only way to reach the site: the firewall accepts web traffic only from Cloudflare's published
# ranges, and Caddy closes any connection from elsewhere. Run by setup.sh and weekly by cloudflare-ips.timer.
#   sudo DOMAIN=lunchfeedback.com bash deploy/cloudflare-only.sh
# TLS: a Cloudflare Origin CA certificate at /etc/lunch-feedback/origin.pem + origin.key is used when present
# (recommended, SSL mode "Full (strict)"); otherwise Caddy gets a Let's Encrypt certificate through Cloudflare.
# Authenticated Origin Pulls: if /etc/lunch-feedback/cloudflare-origin-pull-ca.pem exists, Caddy also requires
# Cloudflare's client certificate. Turn that on in Cloudflare first, or every request will fail.
set -euo pipefail
umask 022
mkdir -p /var/log/caddy && chown caddy:caddy /var/log/caddy
[ -e /var/log/caddy/lunch-feedback.log ] && chown caddy:caddy /var/log/caddy/lunch-feedback.log
DOMAIN="${DOMAIN:-$(cat /etc/lunch-feedback/domain 2>/dev/null || true)}"
DOMAIN="${DOMAIN:?set DOMAIN}"
HERE="$(cd "$(dirname "$0")" && pwd)"
TEMPLATE="${TEMPLATE:-$HERE/Caddyfile}"
[ -f "$TEMPLATE" ] || TEMPLATE=/etc/lunch-feedback/Caddyfile.template
CONF=/etc/lunch-feedback

v4="$(curl -fsS --max-time 20 https://www.cloudflare.com/ips-v4)"
v6="$(curl -fsS --max-time 20 https://www.cloudflare.com/ips-v6)"
# Refuse anything that does not look like Cloudflare's list, so a bad download cannot lock the site open or shut.
echo "$v4" | grep -Evq '^[0-9]{1,3}(\.[0-9]{1,3}){3}/[0-9]{1,2}$' && { echo "unexpected ips-v4 content" >&2; exit 1; }
echo "$v6" | grep -Evq '^[0-9a-f:]+/[0-9]{1,3}$' && { echo "unexpected ips-v6 content" >&2; exit 1; }
[ "$(echo "$v4" | wc -l)" -ge 10 ] && [ "$(echo "$v6" | wc -l)" -ge 5 ] || { echo "Cloudflare list too short" >&2; exit 1; }
ips="$(printf '%s\n%s\n' "$v4" "$v6")"
echo "$ips" > "$CONF/cloudflare-ips.txt"
echo "$DOMAIN" > "$CONF/domain"
[ "$TEMPLATE" = "$CONF/Caddyfile.template" ] || cp -f "$TEMPLATE" "$CONF/Caddyfile.template"

tls=""
if [ -s "$CONF/origin.pem" ] && [ -s "$CONF/origin.key" ]; then
  tls="tls $CONF/origin.pem $CONF/origin.key"
  if [ -s "$CONF/cloudflare-origin-pull-ca.pem" ]; then
    tls="tls $CONF/origin.pem $CONF/origin.key {
		client_auth {
			mode require_and_verify
			trust_pool file $CONF/cloudflare-origin-pull-ca.pem
		}
	}"
  fi
  chgrp caddy "$CONF/origin.key" && chmod 640 "$CONF/origin.key"
  chmod 644 "$CONF/origin.pem"; chmod 751 "$CONF"
fi

list="$(echo "$ips" | tr '\n' ' ' | sed 's/ $//')"
python3 - "$TEMPLATE" "$DOMAIN" "$list" "$tls" > /etc/caddy/Caddyfile.new <<'PY'
import sys
t, domain, ips, tls = sys.argv[1:]
print(open(t).read().replace('__CLOUDFLARE_IPS__', ips).replace('__DOMAIN__', domain).replace('__TLS__', tls), end='')
PY
chmod 644 /etc/caddy/Caddyfile.new
# Validate as the caddy user, so files it creates (the log) belong to caddy and permission problems show up here.
runuser -u caddy -- caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile.new >/dev/null
mv /etc/caddy/Caddyfile.new /etc/caddy/Caddyfile

# Firewall: SSH from anywhere (keys only), web only from Cloudflare. Rebuilt from scratch each run.
ufw --force reset >/dev/null
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
while read -r net; do
  [ -n "$net" ] && ufw allow proto tcp from "$net" to any port 80,443 comment cloudflare >/dev/null
done <<< "$ips"
ufw --force enable
systemctl reload caddy 2>/dev/null || systemctl restart caddy
echo "cloudflare-only: $(echo "$ips" | wc -l) ranges allowed on 80/443"
