#!/usr/bin/env bash
set -euo pipefail

EXPECTED_COMMIT=${1:-}
STATE_ROOT=${2:-}
NATIVE_ROOT=${3:-}
APP_ROOT=${4:-}

fail() { echo "Mini B2 active state invalid: $*" >&2; exit 1; }

[[ "$EXPECTED_COMMIT" =~ ^[0-9a-fA-F]{40}$ ]] || fail "expected commit must be a full SHA"
[ -n "$STATE_ROOT" ] || fail "STATE_ROOT is required"
[ -n "$NATIVE_ROOT" ] || fail "NATIVE_ROOT is required"
[ -n "$APP_ROOT" ] || fail "APP_ROOT is required"

if [ ! -e "$STATE_ROOT/config/mini-b2-enabled" ]; then
  fail "mini-b2-enabled marker must be present after cutover"
fi

for unit in h-mini-b2-runner.service h-mini-b2-bridge.service; do
  if systemctl --user is-active --quiet "$unit"; then
    :
  else
    fail "$unit must be active after cutover"
  fi
done

env_file="$STATE_ROOT/config/mini-b2.env"
[ -f "$env_file" ] || fail "mini-b2.env missing"
python3 - "$env_file" <<'PY' || fail "mini-b2.env must be 0600"
import os, sys
raise SystemExit(0 if (os.stat(sys.argv[1]).st_mode & 0o777) == 0o600 else 1)
PY
if grep -Fq "$NATIVE_ROOT" "$env_file"; then
  fail "native deploy root leaked into active mini-b2.env"
fi

DURABLE_SUMMARY=$(python3 - "$env_file" "$STATE_ROOT/workspace" <<'PY'
import sys

env_file, workspace_root = sys.argv[1:]
keys = [
    'GROK_CWD', 'GROK_SESSION_MAP', 'GROK_MSG_DEDUPE', 'H_GREETING_STATE',
    'ROLE_STICKY_FILE', 'EVOLVE_ROOT', 'H_SQLITE_STATE_FILE', 'H_SQLITE_BACKUP_DIR',
    'H_SQLITE_MAINT_STATUS_FILE', 'H_DELIVERY_OUTBOX_ROOT', 'H_FOLLOW_UP_ROOT',
    'H_RUNNER_RPC_ROOT', 'H_BASE_INTAKE_STATE_FILE',
    'H_PROACTIVE_ACCEPTANCE_REQUEST_FILE', 'H_PROACTIVE_ACCEPTANCE_RESULT_FILE',
    'H_EVOLVE_CARD_ACCEPTANCE_REQUEST_FILE', 'H_EVOLVE_CARD_ACCEPTANCE_RESULT_FILE',
]
values = {}
for raw in open(env_file, encoding='utf-8'):
    if '=' not in raw or raw.lstrip().startswith('#'):
        continue
    key, value = raw.rstrip('\n').split('=', 1)
    if key in keys:
        values[key] = value.strip().strip('"').strip("'")
missing = [key for key in keys if key not in values]
wrong = {key: value for key, value in values.items() if not value.startswith(workspace_root)}
if missing:
    raise SystemExit('missing durable keys: ' + ','.join(missing))
if wrong:
    raise SystemExit('durable keys outside workspace root: ' + ','.join(sorted(wrong)))
# 数出来，不写死：这行是割接决策的证据，键表被改小时必须跟着变，
# 否则就是把字面量当校验结果（2026-08-05 我自己的探针刚犯过）。
print(f'durable_keys={len(keys)}')
PY
)
printf '%s\n' "$DURABLE_SUMMARY"
DURABLE_COUNT=${DURABLE_SUMMARY#durable_keys=}

meta_file="$APP_ROOT/.deploy-meta.json"
[ -f "$meta_file" ] || fail "deploy meta missing"
python3 - "$meta_file" "$EXPECTED_COMMIT" <<'PY'
import json, sys

meta = json.load(open(sys.argv[1], encoding='utf-8'))
expected = sys.argv[2]
if meta.get('commit') != expected:
    raise SystemExit(f"deploy commit mismatch: {meta.get('commit')} != {expected}")
if meta.get('dirty') is not False:
    raise SystemExit('deploy meta must report dirty=false')
print('deploy_meta=clean')
PY

meta_check="$APP_ROOT/scripts/write-deploy-meta.mjs"
[ -f "$meta_check" ] || fail "deploy meta checker missing"
node "$meta_check" --root "$APP_ROOT" --check >/dev/null \
  || fail "deploy manifest check failed"

[ -S "$STATE_ROOT/runtime/runner-worker.sock" ] || fail "runner worker socket missing"
printf 'active-state=ready commit=%s durable=%s\n' "${EXPECTED_COMMIT:0:12}" "$DURABLE_COUNT"
