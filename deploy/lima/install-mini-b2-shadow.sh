#!/usr/bin/env bash
set -euo pipefail

INSTANCE=${H_B2_LIMA_INSTANCE:-h-b2}
LIMACTL=${LIMACTL:-/opt/homebrew/bin/limactl}
SOURCE_ROOT=${PROJECT_ROOT:-"$HOME/local/h-platform-mini-bot"}
NATIVE_ROOT=${H_B2_NATIVE_ROOT:-"$HOME/local/h-platform-mini-bot"}
APP_ROOT=${H_B2_APP_ROOT:-/opt/h-platform/app}
STATE_ROOT=${H_B2_STATE_ROOT:-/srv/h-platform}
HEALTH_URL=${H_B2_NATIVE_HEALTH_URL:-http://127.0.0.1:18775/healthz}
DEPLOY_COMMIT=${H_DEPLOY_COMMIT:-}
DEPLOY_BRANCH=${H_DEPLOY_BRANCH:-}
DEPLOY_SOURCE_HOST=${H_DEPLOY_SOURCE_HOST:-$(hostname -s)}
TMP=$(mktemp -d "${TMPDIR:-/tmp}/h-mini-b2-shadow.XXXXXX")
trap 'rm -rf "$TMP"' EXIT INT TERM

fail() { echo "Mini B2 shadow install failed: $*" >&2; exit 1; }
[ "$(uname -s)" = Darwin ] || fail "run on Mini macOS"
[ -x "$LIMACTL" ] || fail "limactl missing"
[ -f "$NATIVE_ROOT/.env" ] || fail "native .env missing"
[ "$(stat -f '%Lp' "$NATIVE_ROOT/.env")" = 600 ] || fail "native .env must be 0600"
if [ -z "$DEPLOY_COMMIT" ] && git -C "$SOURCE_ROOT" rev-parse HEAD >/dev/null 2>&1; then
  DEPLOY_COMMIT=$(git -C "$SOURCE_ROOT" rev-parse HEAD)
  DEPLOY_BRANCH=${DEPLOY_BRANCH:-$(git -C "$SOURCE_ROOT" branch --show-current)}
fi
[[ "$DEPLOY_COMMIT" =~ ^[0-9a-fA-F]{40}$ ]] || fail "set H_DEPLOY_COMMIT to the verified source commit"
[[ "$DEPLOY_BRANCH" =~ ^[A-Za-z0-9._/-]{1,160}$ ]] || fail "set H_DEPLOY_BRANCH to the verified source branch"
[[ "$DEPLOY_SOURCE_HOST" =~ ^[A-Za-z0-9._-]{1,160}$ ]] || fail "invalid H_DEPLOY_SOURCE_HOST"
curl -fsS --noproxy 127.0.0.1 "$HEALTH_URL" >/dev/null || fail "native Mini must stay healthy during shadow install"

"$LIMACTL" start "$INSTANCE" >/dev/null
"$LIMACTL" shell "$INSTANCE" -- bash -s -- preflight "$STATE_ROOT" "$NATIVE_ROOT" \
  < "$SOURCE_ROOT/deploy/lima/assert-mini-b2-shadow-state.sh"
"$LIMACTL" shell "$INSTANCE" -- bash -s < "$SOURCE_ROOT/deploy/lima/bootstrap-mini-b2-guest.sh"
PROJECT_ROOT="$SOURCE_ROOT" "$SOURCE_ROOT/deploy/lima/install-ai-memory-linux.sh"

mkdir -p "$TMP/app"
rsync -a --delete \
  --exclude '/.git/' --exclude '/.env' --exclude '/.deploy-meta.json' \
  --exclude '/node_modules/' --exclude '/data/' --exclude '/memory/' \
  --exclude '/workspace/' --exclude '/output/' \
  "$SOURCE_ROOT/" "$TMP/app/"
COPYFILE_DISABLE=1 tar -C "$TMP/app" -czf "$TMP/app.tar.gz" .
"$LIMACTL" copy "$TMP/app.tar.gz" "$INSTANCE:/tmp/h-mini-b2-app.tar.gz"
"$LIMACTL" copy "$NATIVE_ROOT/.env" "$INSTANCE:/tmp/h-mini-b2-native.env"

"$LIMACTL" shell "$INSTANCE" -- bash -lc "
  set -euo pipefail
  rm -rf '$APP_ROOT.stage'
  mkdir -p '$APP_ROOT.stage'
  tar -xzf /tmp/h-mini-b2-app.tar.gz -C '$APP_ROOT.stage'
  rsync -a --delete --exclude '/.deploy-meta.json' '$APP_ROOT.stage/' '$APP_ROOT/'
  rm -rf '$APP_ROOT.stage' /tmp/h-mini-b2-app.tar.gz
  cd '$APP_ROOT'
  HTTPS_PROXY=http://host.lima.internal:10808 HTTP_PROXY=http://host.lima.internal:10808 npm ci --omit=dev
  node scripts/write-deploy-meta.mjs \
    --root '$APP_ROOT' \
    --commit '$DEPLOY_COMMIT' \
    --branch '$DEPLOY_BRANCH' \
    --source-host '$DEPLOY_SOURCE_HOST' >/dev/null
  node deploy/lima/render-mini-b2-env.mjs \
    --input /tmp/h-mini-b2-native.env \
    --output '$STATE_ROOT/config/mini-b2.env' \
    --source-root '$NATIVE_ROOT' \
    --app-root '$APP_ROOT' \
    --state-root '$STATE_ROOT' \
    --guest-home \"\$HOME\" >/dev/null
  shred -u /tmp/h-mini-b2-native.env 2>/dev/null || rm -f /tmp/h-mini-b2-native.env
  chmod 600 '$STATE_ROOT/config/mini-b2.env'
  node --check bridge.mjs
  node --check runner-worker.mjs
  systemctl --user is-enabled h-mini-b2-runner.service >/dev/null
  systemctl --user is-enabled h-mini-b2-bridge.service >/dev/null
  bash '$APP_ROOT/deploy/lima/assert-mini-b2-shadow-state.sh' ready '$STATE_ROOT' '$NATIVE_ROOT'
"

echo "Mini B2 shadow runtime prepared; production launchd remains active"
