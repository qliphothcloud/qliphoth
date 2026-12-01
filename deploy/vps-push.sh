#!/usr/bin/env bash
# From the dev machine: build the site and install Qliphoth (site + owner panel + compute node) on the SNI-router VPS.
#   DOMAIN=qliphoth.cloud HOSTIP=<server ip> SSH_KEY=<path to your ssh key> bash deploy/vps-push.sh   (GET_CERT=1 once DNS points there)
set -euo pipefail
: "${DOMAIN:?set DOMAIN}"; : "${HOSTIP:?set HOSTIP}"; SSH_KEY=${SSH_KEY:-$HOME/.ssh/id_ed25519}
cd "$(dirname "$0")/.."
QLIPHOTH_NODE="https://$DOMAIN" QLIPHOTH_VAULT="${VAULT:-}" QLIPHOTH_LINK_ASSETS=1 node web/build.mjs
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
tar --exclude=node_modules --exclude=data --exclude=site/data -czf "$TMP/qliphoth.tgz" server src bin web/index.html web/assets site/server.mjs site/token.mjs site/extras.mjs site/panel.html site/wallet.js site/vault-artifact.json site/package.json package.json README.md LICENSE
O=(-i "$SSH_KEY" -o BatchMode=yes -o LogLevel=ERROR)
scp -q "${O[@]}" "$TMP/qliphoth.tgz" deploy/vps-remote.sh "root@$HOSTIP:/tmp/"
ssh "${O[@]}" "root@$HOSTIP" "DOMAIN=$DOMAIN GET_CERT=${GET_CERT:-0} bash /tmp/vps-remote.sh; rm -f /tmp/qliphoth.tgz /tmp/vps-remote.sh"
