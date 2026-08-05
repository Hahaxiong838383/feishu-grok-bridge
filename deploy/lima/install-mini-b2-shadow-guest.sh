#!/usr/bin/env bash
set -euo pipefail

APP_ROOT=${1:-}
STATE_ROOT=${2:-}
NATIVE_ROOT=${3:-}
NATIVE_ENV=${4:-}
DEPLOY_COMMIT=${5:-}
DEPLOY_BRANCH=${6:-}
DEPLOY_SOURCE_HOST=${7:-}
STAGE_ROOT="$APP_ROOT.stage"
CANDIDATE_ENV="$STATE_ROOT/config/.mini-b2.env.candidate.$$"
BACKUP_ROOT="$APP_ROOT.pre-shadow.$$"
BACKUP_ENV="$STATE_ROOT/config/.mini-b2.env.pre-shadow.$$"
HAD_ENV=0

fail_unchanged() {
  echo "Mini B2 shadow guest preparation failed: $*; no runtime state has been changed" >&2
  exit 1
}

cleanup() {
  rm -rf "$STAGE_ROOT"
  rm -f "$CANDIDATE_ENV" "$NATIVE_ENV"
}
trap cleanup EXIT INT TERM

[ -d "$APP_ROOT" ] || fail_unchanged "active app root missing"
[ -d "$STAGE_ROOT" ] || fail_unchanged "staged app root missing"
[ -f "$NATIVE_ENV" ] || fail_unchanged "native environment snapshot missing"
[[ "$DEPLOY_COMMIT" =~ ^[0-9a-fA-F]{40}$ ]] || fail_unchanged "deploy commit is invalid"
[[ "$DEPLOY_BRANCH" =~ ^[A-Za-z0-9._/-]{1,160}$ ]] || fail_unchanged "deploy branch is invalid"
[[ "$DEPLOY_SOURCE_HOST" =~ ^[A-Za-z0-9._-]{1,160}$ ]] || fail_unchanged "deploy source host is invalid"

bash "$STAGE_ROOT/deploy/lima/assert-mini-b2-shadow-state.sh" preflight "$STATE_ROOT" "$NATIVE_ROOT" \
  || fail_unchanged "shadow state gate failed"
for unit in h-mini-b2-runner.service h-mini-b2-bridge.service; do
  systemctl --user is-enabled "$unit" >/dev/null \
    || fail_unchanged "$unit is not enabled"
done
command -v node >/dev/null 2>&1 || fail_unchanged "node unavailable"
NPM_BIN=${H_B2_NPM_BIN:-$(command -v npm 2>/dev/null || true)}
[ -f "$NPM_BIN" ] && [ -x "$NPM_BIN" ] || fail_unchanged "npm unavailable"

cd "$STAGE_ROOT"
HTTPS_PROXY=http://host.lima.internal:10808 HTTP_PROXY=http://host.lima.internal:10808 \
  "$NPM_BIN" ci --omit=dev || fail_unchanged "npm ci failed"
node scripts/write-deploy-meta.mjs \
  --root "$STAGE_ROOT" \
  --commit "$DEPLOY_COMMIT" \
  --branch "$DEPLOY_BRANCH" \
  --source-host "$DEPLOY_SOURCE_HOST" >/dev/null \
  || fail_unchanged "deploy metadata preparation failed"
node deploy/lima/render-mini-b2-env.mjs \
  --input "$NATIVE_ENV" \
  --output "$CANDIDATE_ENV" \
  --source-root "$NATIVE_ROOT" \
  --app-root "$APP_ROOT" \
  --state-root "$STATE_ROOT" \
  --guest-home "$HOME" >/dev/null \
  || fail_unchanged "environment rendering failed"
chmod 600 "$CANDIDATE_ENV"
node --check bridge.mjs >/dev/null || fail_unchanged "bridge syntax check failed"
node --check runner-worker.mjs >/dev/null || fail_unchanged "runner syntax check failed"
if grep -Fq "$NATIVE_ROOT" "$CANDIDATE_ENV"; then
  fail_unchanged "native deploy root leaked into candidate environment"
fi
for expected in \
  H_USER_SANDBOX_MODE=bwrap \
  H_OWNER_EXECUTION_SITE=dev198 \
  H_EXECUTION_SITE=mini; do
  grep -Fqx "$expected" "$CANDIDATE_ENV" \
    || fail_unchanged "candidate environment missing $expected"
done

rm -rf "$BACKUP_ROOT" "$BACKUP_ENV"
if [ -f "$STATE_ROOT/config/mini-b2.env" ]; then
  cp -p "$STATE_ROOT/config/mini-b2.env" "$BACKUP_ENV" \
    || fail_unchanged "environment backup failed"
  HAD_ENV=1
fi

mv "$APP_ROOT" "$BACKUP_ROOT" || fail_unchanged "active app backup failed"
if ! mv "$STAGE_ROOT" "$APP_ROOT"; then
  mv "$BACKUP_ROOT" "$APP_ROOT" >/dev/null 2>&1 || true
  echo "Mini B2 shadow activation failed: staged app move failed; previous app restored" >&2
  exit 1
fi
if ! mv "$CANDIDATE_ENV" "$STATE_ROOT/config/mini-b2.env"; then
  rm -rf "$APP_ROOT"
  mv "$BACKUP_ROOT" "$APP_ROOT" >/dev/null 2>&1 || true
  if [ "$HAD_ENV" = 1 ]; then mv "$BACKUP_ENV" "$STATE_ROOT/config/mini-b2.env" >/dev/null 2>&1 || true; fi
  echo "Mini B2 shadow activation failed: environment switch failed; previous app restored" >&2
  exit 1
fi

if ! bash "$APP_ROOT/deploy/lima/assert-mini-b2-shadow-state.sh" ready "$STATE_ROOT" "$NATIVE_ROOT"; then
  rm -rf "$APP_ROOT"
  mv "$BACKUP_ROOT" "$APP_ROOT" >/dev/null 2>&1 || true
  if [ "$HAD_ENV" = 1 ]; then
    mv "$BACKUP_ENV" "$STATE_ROOT/config/mini-b2.env" >/dev/null 2>&1 || true
  else
    rm -f "$STATE_ROOT/config/mini-b2.env"
  fi
  echo "Mini B2 shadow activation failed: post-switch verification failed; previous state restored" >&2
  exit 1
fi

rm -rf "$BACKUP_ROOT"
rm -f "$BACKUP_ENV"
echo "Mini B2 shadow guest app prepared and activated"
