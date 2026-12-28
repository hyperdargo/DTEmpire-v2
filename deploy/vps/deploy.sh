#!/usr/bin/env bash
# Builds here, uploads a new release next to the running one, then swaps them. Settings and data are never touched.
# Usage: SSH_KEY=<path> SSH_HOST=<user@host> bash deploy/vps/deploy.sh
set -euo pipefail
: "${SSH_KEY:?}" "${SSH_HOST:?}"
cd "$(dirname "$0")/../.."
npm run build && npm run build:web
tar czf - dist assets web/dist package.json package-lock.json deploy/vps | ssh -i "$SSH_KEY" -o BatchMode=yes "$SSH_HOST" '
  set -euo pipefail
  new=$(mktemp -d /tmp/dtempire-bot.XXXXXX)
  tar xzf - -C "$new"
  cd "$new" && npm ci --omit=dev --no-audit --no-fund
  node -e "require(\"better-sqlite3\")(\":memory:\"); require(\"@napi-rs/canvas\")"
  id dtempire-bot >/dev/null 2>&1 || sudo useradd --system --home-dir /var/lib/dtempire-bot --shell /usr/sbin/nologin dtempire-bot
  sudo chown -R root:root "$new" && sudo chmod -R u=rwX,go=rX "$new"
  sudo rm -rf /opt/dtempire-bot.previous
  if [ -d /opt/dtempire-bot ]; then sudo mv /opt/dtempire-bot /opt/dtempire-bot.previous; fi
  sudo mv "$new" /opt/dtempire-bot
  if systemctl is-active --quiet dtempire-bot; then sudo systemctl restart dtempire-bot; fi
  echo "Release installed. Previous one kept in /opt/dtempire-bot.previous"
'
