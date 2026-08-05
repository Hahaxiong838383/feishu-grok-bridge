#!/usr/bin/env bash
set -euo pipefail

INSTANCE=${H_B2_LIMA_INSTANCE:-h-b2}
LIMACTL=${LIMACTL:-/opt/homebrew/bin/limactl}
CURL_BIN=${CURL_BIN:-curl}
UNAME_BIN=${UNAME_BIN:-uname}
STATE_ROOT=${H_B2_STATE_ROOT:-/srv/h-platform}
APP_ROOT=${H_B2_APP_ROOT:-/opt/h-platform/app}
NATIVE_ROOT=${H_B2_NATIVE_ROOT:-"$HOME/local/h-platform-mini-bot"}
HEALTH_URL=${H_B2_HEALTH_URL:-http://127.0.0.1:18775/healthz}
SOURCE_ROOT=$(cd "$(dirname "$0")/../.." && pwd -P)
EXPECTED_COMMIT=''
EXPECTED_CONTRACT=''
UID_VALUE=''
TASK_ID=''
AFTER=''
TMP=$(mktemp -d "${TMPDIR:-/tmp}/h-mini-b2-active.XXXXXX")
trap 'rm -rf "$TMP"' EXIT INT TERM

fail() { echo "Mini B2 active verification failed: $*" >&2; exit 1; }
usage() {
  echo "usage: $0 --expected-commit SHA --expected-contract VERSION --uid UID --after ISO [--task-id ID]" >&2
  exit 2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --expected-commit) EXPECTED_COMMIT=${2:-}; shift 2 ;;
    --expected-contract) EXPECTED_CONTRACT=${2:-}; shift 2 ;;
    --uid) UID_VALUE=${2:-}; shift 2 ;;
    --task-id) TASK_ID=${2:-}; shift 2 ;;
    --after) AFTER=${2:-}; shift 2 ;;
    *) usage ;;
  esac
done

[[ "$EXPECTED_COMMIT" =~ ^[0-9a-fA-F]{40}$ ]] || fail "--expected-commit requires a full SHA"
[[ "$EXPECTED_CONTRACT" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] || fail "--expected-contract is invalid"
[[ "$UID_VALUE" =~ ^[A-Za-z0-9_.-]{1,64}$ ]] || fail "--uid is invalid"
[ -z "$TASK_ID" ] || [[ "$TASK_ID" =~ ^[A-Za-z0-9_.:-]{1,128}$ ]] || fail "--task-id is invalid"
python3 - "$AFTER" <<'PY' || fail "--after must be a valid ISO timestamp"
import datetime, sys
value = sys.argv[1]
if not value:
    raise SystemExit(1)
datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
PY
[ "$($UNAME_BIN -s)" = Darwin ] || fail "run on Mini macOS"
[ -x "$LIMACTL" ] || fail "limactl missing"

"$LIMACTL" shell "$INSTANCE" -- bash -s -- \
  "$EXPECTED_COMMIT" "$STATE_ROOT" "$NATIVE_ROOT" "$APP_ROOT" \
  < "$SOURCE_ROOT/deploy/lima/assert-mini-b2-active-state.sh" \
  > "$TMP/active-state.txt"

"$CURL_BIN" -fsS --max-time 5 --noproxy 127.0.0.1 "$HEALTH_URL" > "$TMP/health.json"
python3 - "$TMP/health.json" "$EXPECTED_COMMIT" "$EXPECTED_CONTRACT" "$UID_VALUE" \
  > "$TMP/health-checks.json" <<'PY'
import json, sys

health = json.load(open(sys.argv[1], encoding='utf-8'))
expected_commit, expected_contract, uid = sys.argv[2:]
deploy = health.get('deploy') or {}
outbox = health.get('deliveryOutbox') or {}
runner = health.get('runnerWorker') or {}
orphan = health.get('orphanRecovery') or {}
apps = health.get('apps') or {}
matches = [app for app in apps.values() if app.get('uid') == uid]
checks = {
    'ok': health.get('ok') is True,
    'connected': health.get('connected') is True,
    'site': health.get('executionSite') == 'mini',
    'contract': health.get('behaviorContractVersion') == expected_contract,
    'deploy_commit': deploy.get('commit') == expected_commit,
    'deploy_clean': deploy.get('dirty') is False,
    'queue_idle': health.get('queueDepthTotal', 0) == 0 and health.get('activeSessions', 0) == 0,
    'outbox_idle': outbox.get('pending', 0) == 0 and outbox.get('retrying', 0) == 0,
    'runner_connected': runner.get('connected') is True and runner.get('registeredApps', 0) >= 1,
    'runner_idle': runner.get('pending', 0) == 0 and runner.get('active', 0) == 0 and runner.get('children', 0) == 0,
    'orphan_empty': orphan.get('total', 0) == 0,
    'target_unique': len(matches) == 1,
    'target_connected': len(matches) == 1 and matches[0].get('connected') is True,
    'target_clean': len(matches) == 1 and not matches[0].get('lastError'),
    'target_site': len(matches) == 1 and matches[0].get('executionSite') == 'mini',
    'target_contract': len(matches) == 1 and matches[0].get('behaviorContractVersion') == expected_contract,
}
failed = [name for name, ok in checks.items() if not ok]
if failed:
    raise SystemExit('health checks failed: ' + ','.join(failed))
print(json.dumps({'ok': True, 'checks': checks}, ensure_ascii=False))
PY

b3_args=(
  --uid "$UID_VALUE"
  --after "$AFTER"
  --users-root "$STATE_ROOT/users"
  --users-file "$STATE_ROOT/config/users.json"
  --outbox-root "$STATE_ROOT/workspace/.delivery-outbox"
  --threshold-ms 120000
)
[ -z "$TASK_ID" ] || b3_args+=(--task-id "$TASK_ID")
"$LIMACTL" shell "$INSTANCE" -- bash -lc \
  'cd "$1"; shift; exec node scripts/verify-b3-long-task.mjs "$@"' \
  _ "$APP_ROOT" "${b3_args[@]}" > "$TMP/long-task.json"

python3 - "$TMP/health.json" "$TMP/health-checks.json" "$TMP/long-task.json" "$EXPECTED_COMMIT" <<'PY'
import json, sys

health = json.load(open(sys.argv[1], encoding='utf-8'))
health_checks = json.load(open(sys.argv[2], encoding='utf-8'))
long_task = json.load(open(sys.argv[3], encoding='utf-8'))
if long_task.get('ok') is not True:
    raise SystemExit('long task verification failed')
commit = sys.argv[4]
result = {
    'ok': True,
    'schemaVersion': 1,
    'commitRef': commit[:12],
    'executionSite': health.get('executionSite'),
    'behaviorContractVersion': health.get('behaviorContractVersion'),
    'healthChecks': health_checks.get('checks') or {},
    'longTask': long_task,
}
print(json.dumps(result, ensure_ascii=False, indent=2))
PY
