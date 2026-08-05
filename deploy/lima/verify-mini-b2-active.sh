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
SKIP_LONG_TASK=0
TMP=$(mktemp -d "${TMPDIR:-/tmp}/h-mini-b2-active.XXXXXX")
trap 'rm -rf "$TMP"' EXIT INT TERM

fail() { echo "Mini B2 active verification failed: $*" >&2; exit 1; }
usage() {
  echo "usage: $0 --expected-commit SHA --expected-contract VERSION --uid UID [--after ISO] [--task-id ID] [--skip-long-task]" >&2
  exit 2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --expected-commit) EXPECTED_COMMIT=${2:-}; shift 2 ;;
    --expected-contract) EXPECTED_CONTRACT=${2:-}; shift 2 ;;
    --uid) UID_VALUE=${2:-}; shift 2 ;;
    --task-id) TASK_ID=${2:-}; shift 2 ;;
    --after) AFTER=${2:-}; shift 2 ;;
    --skip-long-task) SKIP_LONG_TASK=1; shift ;;
    *) usage ;;
  esac
done

[[ "$EXPECTED_COMMIT" =~ ^[0-9a-fA-F]{40}$ ]] || fail "--expected-commit requires a full SHA"
[[ "$EXPECTED_CONTRACT" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] || fail "--expected-contract is invalid"
[[ "$UID_VALUE" =~ ^[A-Za-z0-9_.-]{1,64}$ ]] || fail "--uid is invalid"
[ -z "$TASK_ID" ] || [[ "$TASK_ID" =~ ^[A-Za-z0-9_.:-]{1,128}$ ]] || fail "--task-id is invalid"
if [ "$SKIP_LONG_TASK" = 1 ] && [ -n "$TASK_ID" ]; then
  fail "--task-id cannot be used with --skip-long-task"
fi
if [ "$SKIP_LONG_TASK" = 0 ]; then
  python3 - "$AFTER" <<'PY' || fail "--after must be a valid ISO timestamp"
import datetime, sys
value = sys.argv[1]
if not value:
    raise SystemExit(1)
datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
PY
fi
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

missing = []
sentinel = object()

def required(obj, key, path):
    if not isinstance(obj, dict) or key not in obj:
        missing.append(path)
        return sentinel
    return obj[key]

ok_value = required(health, 'ok', 'ok')
connected = required(health, 'connected', 'connected')
execution_site = required(health, 'executionSite', 'executionSite')
contract = required(health, 'behaviorContractVersion', 'behaviorContractVersion')
queue_depth = required(health, 'queueDepthTotal', 'queueDepthTotal')
active_sessions = required(health, 'activeSessions', 'activeSessions')
live_sessions = required(health, 'liveGrokSessions', 'liveGrokSessions')
deploy = required(health, 'deploy', 'deploy')
outbox = required(health, 'deliveryOutbox', 'deliveryOutbox')
runner = required(health, 'runnerWorker', 'runnerWorker')
orphan = required(health, 'orphanRecovery', 'orphanRecovery')
apps = required(health, 'apps', 'apps')

deploy_commit = required(deploy, 'commit', 'deploy.commit')
deploy_dirty = required(deploy, 'dirty', 'deploy.dirty')
outbox_pending = required(outbox, 'pending', 'deliveryOutbox.pending')
outbox_retrying = required(outbox, 'retrying', 'deliveryOutbox.retrying')
runner_connected = required(runner, 'connected', 'runnerWorker.connected')
runner_registered = required(runner, 'registeredApps', 'runnerWorker.registeredApps')
runner_pending = required(runner, 'pending', 'runnerWorker.pending')
runner_active = required(runner, 'active', 'runnerWorker.active')
runner_children = required(runner, 'children', 'runnerWorker.children')
runner_leases = required(runner, 'leases', 'runnerWorker.leases')
orphan_total = required(orphan, 'total', 'orphanRecovery.total')

matches = [] if apps is sentinel or not isinstance(apps, dict) else [
    (app_id, app) for app_id, app in apps.items() if isinstance(app, dict) and app.get('uid') == uid
]
target = matches[0][1] if len(matches) == 1 else {}
target_prefix = f"apps.{matches[0][0]}" if len(matches) == 1 else 'apps.<target>'
target_connected = required(target, 'connected', f'{target_prefix}.connected') if len(matches) == 1 else sentinel
target_error = required(target, 'lastError', f'{target_prefix}.lastError') if len(matches) == 1 else sentinel
target_site = required(target, 'executionSite', f'{target_prefix}.executionSite') if len(matches) == 1 else sentinel
target_contract = required(target, 'behaviorContractVersion', f'{target_prefix}.behaviorContractVersion') if len(matches) == 1 else sentinel

if missing:
    raise SystemExit('missing health keys: ' + ','.join(missing))

checks = {
    'ok': ok_value is True,
    'connected': connected is True,
    'site': execution_site == 'mini',
    'contract': contract == expected_contract,
    'deploy_commit': deploy_commit == expected_commit,
    'deploy_clean': deploy_dirty is False,
    'queue_idle': queue_depth == 0 and active_sessions == 0 and live_sessions == 0,
    'outbox_idle': outbox_pending == 0 and outbox_retrying == 0,
    'runner_connected': runner_connected is True and isinstance(runner_registered, (int, float)) and runner_registered >= 1,
    'runner_idle': runner_pending == 0 and runner_active == 0 and runner_children == 0 and runner_leases == 0,
    'orphan_empty': orphan_total == 0,
    'target_unique': len(matches) == 1,
    'target_connected': len(matches) == 1 and target_connected is True,
    'target_clean': len(matches) == 1 and target_error is None,
    'target_site': len(matches) == 1 and target_site == 'mini',
    'target_contract': len(matches) == 1 and target_contract == expected_contract,
}
failed = [name for name, ok in checks.items() if not ok]
if failed:
    raise SystemExit('health values invalid: ' + ','.join(failed))
print(json.dumps({'ok': True, 'checks': checks}, ensure_ascii=False))
PY

if [ "$SKIP_LONG_TASK" = 1 ]; then
  cat > "$TMP/long-task.json" <<'JSON'
{"skipped":true,"reason":"explicit --skip-long-task; active-state and health layers only"}
JSON
else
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
fi

python3 - "$TMP/health.json" "$TMP/health-checks.json" "$TMP/long-task.json" "$EXPECTED_COMMIT" <<'PY'
import json, sys

health = json.load(open(sys.argv[1], encoding='utf-8'))
health_checks = json.load(open(sys.argv[2], encoding='utf-8'))
long_task = json.load(open(sys.argv[3], encoding='utf-8'))
skipped = long_task.get('skipped') is True
if not skipped and long_task.get('ok') is not True:
    raise SystemExit('long task verification failed')
commit = sys.argv[4]
result = {
    'ok': False if skipped else True,
    'status': 'partial' if skipped else 'complete',
    'schemaVersion': 1,
    'commitRef': commit[:12],
    'executionSite': health.get('executionSite'),
    'behaviorContractVersion': health.get('behaviorContractVersion'),
    'healthChecks': health_checks.get('checks') or {},
    'layersVerified': {
        'activeState': True,
        'health': True,
        'longTask': not skipped,
    },
    'longTask': long_task,
}
print(json.dumps(result, ensure_ascii=False, indent=2))
PY
