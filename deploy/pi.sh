#!/usr/bin/env bash
# Deploy HakDoc to the home server over SSH.
#
#   deploy/pi.sh              build and (re)start
#   HAKDOC_SSH=myhost deploy/pi.sh
#
# Layout on the server (everything under one folder, nothing else is touched):
#   ~/hakdoc/app/                 source, synced from this checkout
#   ~/hakdoc/vault/               the vault (never overwritten by a deploy)
#   ~/hakdoc/data/                server-side state (agent sessions, stored secrets)
#   ~/hakdoc/.env                 optional settings and secrets, never synced. The built-in agent
#                                 needs ANTHROPIC_API_KEY here; deploy/env.example lists every variable.
#   ~/hakdoc/docker-compose.yml
set -euo pipefail

SSH_HOST="${HAKDOC_SSH:-pi}"
REMOTE_DIR="${HAKDOC_REMOTE_DIR:-hakdoc}"
PORT="${HAKDOC_PORT:-14296}"
HTTPS_PORT="${HAKDOC_HTTPS_PORT:-8443}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

echo "→ syncing source to ${SSH_HOST}:~/${REMOTE_DIR}/app"
ssh "$SSH_HOST" "mkdir -p ~/${REMOTE_DIR}/app ~/${REMOTE_DIR}/vault ~/${REMOTE_DIR}/data && chmod 700 ~/${REMOTE_DIR}/data"
rsync -az --delete \
  --exclude node_modules --exclude dist --exclude .git --exclude .research \
  --exclude .env --exclude .claude --exclude .worktrees --exclude test-results --exclude playwright-report \
  "$ROOT/" "${SSH_HOST}:${REMOTE_DIR}/app/"
rsync -az "$ROOT/deploy/docker-compose.yml" "${SSH_HOST}:${REMOTE_DIR}/docker-compose.yml"

echo "→ building and starting the container"
ssh "$SSH_HOST" "cd ~/${REMOTE_DIR} && HAKDOC_UID=\$(id -u) HAKDOC_GID=\$(id -g) HAKDOC_PORT=${PORT} docker compose up -d --build 2>&1 | tail -15"

echo "→ publishing on the tailnet (HTTPS :${HTTPS_PORT})"
ssh "$SSH_HOST" "sudo tailscale serve --bg --https=${HTTPS_PORT} http://127.0.0.1:${PORT} >/dev/null && tailscale serve status | head -8"

echo "→ health check"
ssh "$SSH_HOST" "for i in 1 2 3 4 5 6 7 8 9 10; do curl -fsS http://127.0.0.1:${PORT}/api/health && break; sleep 1; done; echo"

cat <<'NOTE'

→ installing the app (once per device, from the https address above)
   iPhone / iPad   Safari → Share → Add to Home Screen
   Mac             Safari → File → Add to Dock, or Chrome → address bar → Install
   An app that is already open says "A new version of HakDoc is ready" shortly after this deploy;
   it switches over when you press Reload there. First-run checks: design/manual-checklist.md
NOTE
