#!/usr/bin/env bash
# Installs/updates Qliphoth on a box whose :443 is an nginx `stream` SNI router forwarding names to 127.0.0.1:8443 (proxy_protocol).
#   qliphoth-site  (site/server.mjs)  :5995  the website, the private owner panel, /api/token
#   qliphoth-node  (server/main.js)   :8787  the compute node, bwrap sandboxes, served at https://$DOMAIN/v1 and https://api.$DOMAIN
# Run on the VPS: DOMAIN=qliphoth.cloud bash /tmp/vps-remote.sh   (expects /tmp/qliphoth.tgz). GET_CERT=1 gets the certificate.
# Never uses `certbot --nginx` (it would add a listen 443 that collides with the stream router).
set -euo pipefail
: "${DOMAIN:?set DOMAIN}"; APP=/opt/qliphoth; SITE_PORT=5995; NODE_PORT=8787; WEB=/var/www/$DOMAIN; NODE_DATA=/var/lib/qliphoth

# sandbox tools: bubblewrap, and Python 3.12 for the python worker (the system python3 is too old)
rpm -q bubblewrap >/dev/null 2>&1 || dnf install -y -q bubblewrap
command -v python3.12 >/dev/null 2>&1 || dnf install -y -q python3.12
id qliphoth >/dev/null 2>&1 || useradd --system --home "$NODE_DATA" --create-home --shell /usr/sbin/nologin qliphoth
mkdir -p "$APP" "$NODE_DATA" "$APP/site-data" "$WEB/.well-known/acme-challenge" "$APP/py"
if [ -f "$APP/server/main.js" ]; then mkdir -p /opt/qliphoth-bak; tar --exclude=node_modules -czf "/opt/qliphoth-bak/pre-$(date +%Y%m%d-%H%M%S).tgz" -C "$APP" server src bin web site 2>/dev/null || true; fi
for d in server src bin web; do if [ -d "${APP:?}/$d" ]; then rm -rf "${APP:?}/$d"; fi; done
rm -f "$APP"/site/*.mjs "$APP"/site/*.html "$APP"/site/*.js
tar -xzf /tmp/qliphoth.tgz -C "$APP"
ln -sf "$(command -v python3.12)" "$APP/py/python3"; ln -sf "$(command -v python3.12)" "$APP/py/python"
(cd "$APP/site" && npm install --omit=dev --no-audit --no-fund --silent)
chown -R root:root "$APP"; chmod -R a+rX "$APP"
chown -R qliphoth:qliphoth "$NODE_DATA" "$APP/site-data"; chmod 700 "$NODE_DATA" "$APP/site-data"
NODE=$(command -v node)
"$NODE" -e 'process.exit(require("node:sqlite") ? 0 : 1)' 2>/dev/null || { echo "!! node:sqlite missing: needs Node 22.13+"; exit 1; }

# the key the site uses to credit holder seconds on the node (loopback only); made once, readable by root only,
# kept outside $APP because $APP is world-readable. systemd reads it before the services drop to the qliphoth user.
IENV=/etc/qliphoth-internal.env
[ -s "$IENV" ] || echo "QLIPHOTH_INTERNAL_KEY=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')" > "$IENV"
chown root:root "$IENV"; chmod 600 "$IENV"

# the compute node: every session is a bwrap sandbox with no network; the service's cgroup caps memory, CPU and processes
cat > /etc/systemd/system/qliphoth-node.service <<UNIT
[Unit]
Description=Qliphoth compute node
After=network-online.target
[Service]
User=qliphoth
Group=qliphoth
WorkingDirectory=$APP
Environment=QLIPHOTH_HOST=127.0.0.1
Environment=QLIPHOTH_PORT=$NODE_PORT
Environment=QLIPHOTH_DATA=$NODE_DATA
Environment=QLIPHOTH_RUNNER=bwrap
Environment=QLIPHOTH_PYTHON=$APP/py
Environment=QLIPHOTH_RO=$APP/py,/opt/qliphoth-node24
Environment=QLIPHOTH_NODE_BIN=/opt/qliphoth-node24/bin
Environment=QLIPHOTH_NODE_LABEL=node24
Environment=QLIPHOTH_PYTHON_LABEL=python3.12
Environment=QLIPHOTH_PIDS=64
Environment=QLIPHOTH_SESSION_MEMORY_MB=150
Environment=QLIPHOTH_RATE=0.0004
Environment=QLIPHOTH_CURRENCY=USDG
Environment=QLIPHOTH_MAX_BUDGET=2
Environment=QLIPHOTH_IDLE=120
Environment=QLIPHOTH_MAX_SESSIONS=6
Environment=QLIPHOTH_MAX_PER_ACCOUNT=1
Environment=QLIPHOTH_TRIAL=0.02
Environment=QLIPHOTH_TRIAL_DAY=1
Environment=QLIPHOTH_FUND_URL=https://$DOMAIN/fund
Environment=NODE_NO_WARNINGS=1
# the USDG vault, written by the site when the owner deploys it from the panel (qliphoth-vault.path restarts the node)
EnvironmentFile=-$APP/site-data/vault.env
EnvironmentFile=$IENV
ExecStart=$NODE $APP/server/main.js
Restart=on-failure
RestartSec=3
KillSignal=SIGTERM
TimeoutStopSec=60
MemoryMax=700M
CPUQuota=60%
TasksMax=200
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$NODE_DATA
PrivateTmp=true
UMask=0077
[Install]
WantedBy=multi-user.target
UNIT

# the site: website, owner panel, token engine (never holds a key)
ENVF="$APP/site.env"; touch "$ENVF"
set_env() { grep -q "^$1=" "$ENVF" && sed -i "s|^$1=.*|$1=$2|" "$ENVF" || echo "$1=$2" >> "$ENVF"; }
set_env PORT "$SITE_PORT"; set_env HOST 127.0.0.1; set_env SECURE_COOKIE 1; set_env DATA "$APP/site-data"
chmod 600 "$ENVF"
cat > /etc/systemd/system/qliphoth-site.service <<UNIT
[Unit]
Description=Qliphoth site and owner panel
After=network-online.target
[Service]
User=qliphoth
Group=qliphoth
WorkingDirectory=$APP/site
EnvironmentFile=$ENVF
EnvironmentFile=$IENV
ExecStart=$NODE $APP/site/server.mjs
Restart=always
RestartSec=5
Environment=NODE_NO_WARNINGS=1
MemoryMax=250M
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$APP/site-data
PrivateTmp=true
UMask=0077
[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/qliphoth-vault.path <<UNIT
[Unit]
Description=Restart the Qliphoth node when the vault is set
[Path]
PathChanged=$APP/site-data/vault.env
[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/qliphoth-vault.service <<UNIT
[Unit]
Description=Restart the Qliphoth node with the vault
[Service]
Type=oneshot
ExecStart=/usr/bin/systemctl restart qliphoth-node
UNIT
systemctl daemon-reload
systemctl enable --now qliphoth-vault.path >/dev/null 2>&1
systemctl enable qliphoth-node qliphoth-site >/dev/null 2>&1
systemctl restart qliphoth-node qliphoth-site

cat > /etc/nginx/qliphoth.conf <<NGX
server_tokens off;
client_max_body_size 1m;
absolute_redirect off;
gzip on; gzip_vary on; gzip_proxied any; gzip_comp_level 6; gzip_min_length 1024;
gzip_types text/plain text/css application/javascript text/javascript application/json application/x-ndjson image/svg+xml;
add_header Strict-Transport-Security "max-age=31536000" always;
location /v1/ { proxy_pass http://127.0.0.1:$NODE_PORT; proxy_http_version 1.1; proxy_buffering off; proxy_set_header Host \$host; proxy_set_header X-Forwarded-For \$client_ip; proxy_set_header X-Forwarded-Proto https; proxy_read_timeout 3600s; }
location / { proxy_pass http://127.0.0.1:$SITE_PORT; proxy_set_header Host \$host; proxy_set_header X-Forwarded-For \$client_ip; proxy_set_header X-Forwarded-Proto https; proxy_read_timeout 60s; }
NGX
cat > /etc/nginx/qliphoth-api.conf <<NGX
server_tokens off;
client_max_body_size 1m;
add_header X-Content-Type-Options nosniff always;
add_header Strict-Transport-Security "max-age=31536000" always;
location / { proxy_pass http://127.0.0.1:$NODE_PORT; proxy_http_version 1.1; proxy_buffering off; proxy_set_header Host \$host; proxy_set_header X-Forwarded-For \$client_ip; proxy_set_header X-Forwarded-Proto https; proxy_read_timeout 3600s; }
NGX
CONF=/etc/nginx/conf.d/$DOMAIN.conf
[ -f "$CONF" ] && cp "$CONF" "/root/$DOMAIN.nginx.bak"
CERT=/etc/letsencrypt/live/$DOMAIN/fullchain.pem
NAMES="$DOMAIN www.$DOMAIN api.$DOMAIN"
write_conf() {
{
  echo "# Qliphoth: $DOMAIN (site + panel) and api.$DOMAIN (node). Port 80 serves the ACME challenge; HTTPS arrives via the SNI router on :443 -> 127.0.0.1:8443."
  echo "server {"
  echo "  listen 80; listen [::]:80; server_name $NAMES;"
  echo "  location ^~ /.well-known/acme-challenge/ { root $WEB; default_type text/plain; }"
  if [ -f "$CERT" ]; then echo "  location / { return 301 https://\$host\$request_uri; }"; else echo "  set \$client_ip \$remote_addr;"; echo "  include /etc/nginx/qliphoth.conf;"; fi
  echo "}"
  if [ -f "$CERT" ]; then
    echo "server {"
    echo "  listen 127.0.0.1:8443 ssl proxy_protocol; server_name $DOMAIN www.$DOMAIN;"
    echo "  ssl_certificate $CERT; ssl_certificate_key /etc/letsencrypt/live/$DOMAIN/privkey.pem;"
    echo "  include /etc/letsencrypt/options-ssl-nginx.conf; ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;"
    echo "  if (\$host = www.$DOMAIN) { return 301 https://$DOMAIN\$request_uri; }"
    echo "  set \$client_ip \$proxy_protocol_addr;"
    echo "  include /etc/nginx/qliphoth.conf;"
    echo "}"
    if openssl x509 -in "$CERT" -noout -text 2>/dev/null | grep -q "DNS:api.$DOMAIN"; then
      echo "server {"
      echo "  listen 127.0.0.1:8443 ssl proxy_protocol; server_name api.$DOMAIN;"
      echo "  ssl_certificate $CERT; ssl_certificate_key /etc/letsencrypt/live/$DOMAIN/privkey.pem;"
      echo "  include /etc/letsencrypt/options-ssl-nginx.conf; ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;"
      echo "  set \$client_ip \$proxy_protocol_addr;"
      echo "  include /etc/nginx/qliphoth-api.conf;"
      echo "}"
    fi
  fi
} > "$CONF"
if ! nginx -t 2>/tmp/qliphoth-nginx-test.txt; then
  cat /tmp/qliphoth-nginx-test.txt; echo "!! nginx -t failed: restoring, nothing reloaded"
  rm -f "$CONF"; [ -f "/root/$DOMAIN.nginx.bak" ] && cp "/root/$DOMAIN.nginx.bak" "$CONF"; exit 1
fi
systemctl reload nginx
}
write_conf
if [ "${GET_CERT:-0}" = "1" ]; then
  # api.$DOMAIN joins the certificate once its DNS record exists
  D=(-d "$DOMAIN" -d "www.$DOMAIN"); getent hosts "api.$DOMAIN" >/dev/null 2>&1 && D+=(-d "api.$DOMAIN")
  need=1; [ -f "$CERT" ] && need=0; [ -f "$CERT" ] && getent hosts "api.$DOMAIN" >/dev/null 2>&1 && ! openssl x509 -in "$CERT" -noout -text | grep -q "DNS:api.$DOMAIN" && need=1
  if [ "$need" = "1" ]; then
    certbot certonly --webroot -w "$WEB" "${D[@]}" --expand --non-interactive --agree-tos --register-unsafely-without-email --cert-name "$DOMAIN" \
      && write_conf || echo "certbot failed: check that $DOMAIN and www.$DOMAIN point at this server"
  fi
fi
sleep 3
echo "node: $(curl -fsS http://127.0.0.1:$NODE_PORT/v1/node | head -c 160)"
echo "site: $(curl -fsS -o /dev/null -w '%{http_code}' http://127.0.0.1:$SITE_PORT/)"
echo "panel key file: $APP/site-data/token/panel.json"
[ -f "$CERT" ] && echo "HTTPS active: https://$DOMAIN" || echo "no certificate yet: rerun with GET_CERT=1 once DNS points here"
