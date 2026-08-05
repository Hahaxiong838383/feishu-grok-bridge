#!/usr/bin/env bash
set -u -o pipefail

INSTANCE=${H_B2_LIMA_INSTANCE:-h-b2}
LIMACTL=${LIMACTL:-/opt/homebrew/bin/limactl}
CURL_BIN=${CURL_BIN:-curl}
UNAME_BIN=${UNAME_BIN:-uname}
STATE_ROOT=${H_B2_STATE_ROOT:-/srv/h-platform}
APP_ROOT=${H_B2_APP_ROOT:-/opt/h-platform/app}
HEALTH_URL=${H_B2_HEALTH_URL:-http://127.0.0.1:18775/healthz}
NODE_BIN=${H_B2_NODE_BIN:-}
EXPECTED_COMMIT=''
TARGET_APP_ID=''
TARGET_UID=''
OWNER_APP_ID=''
TARGET_SOURCE_ROOT=''
TMP=$(mktemp -d "${TMPDIR:-/tmp}/h-mini-b2-preflight.XXXXXX")
trap 'rm -rf "$TMP"' EXIT INT TERM

fail() { echo "Mini B2 upgrade preflight failed: $*" >&2; exit 1; }
usage() {
  echo "usage: $0 --expected-commit SHA --target-app-id APP --target-uid UID --owner-app-id APP --target-source-root DIR" >&2
  exit 2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --expected-commit) EXPECTED_COMMIT=${2:-}; shift 2 ;;
    --target-app-id) TARGET_APP_ID=${2:-}; shift 2 ;;
    --target-uid) TARGET_UID=${2:-}; shift 2 ;;
    --owner-app-id) OWNER_APP_ID=${2:-}; shift 2 ;;
    --target-source-root) TARGET_SOURCE_ROOT=${2:-}; shift 2 ;;
    *) usage ;;
  esac
done

[[ "$EXPECTED_COMMIT" =~ ^[0-9a-fA-F]{40}$ ]] || fail "--expected-commit requires a full SHA"
[[ "$TARGET_APP_ID" =~ ^[A-Za-z0-9_.-]{1,128}$ ]] || fail "--target-app-id is invalid"
[[ "$TARGET_UID" =~ ^[A-Za-z0-9_.-]{1,64}$ ]] || fail "--target-uid is invalid"
[[ "$OWNER_APP_ID" =~ ^[A-Za-z0-9_.-]{1,128}$ ]] || fail "--owner-app-id is invalid"
[ -n "$TARGET_SOURCE_ROOT" ] || fail "--target-source-root is required"
TARGET_RENDERER="$TARGET_SOURCE_ROOT/deploy/lima/render-mini-b2-env.mjs"
# 持久键的双源对撞必须拿【升级目标】的 renderer 比，不能拿活动 VM 里那份——活动版正是
# 要被替换掉的版本。2026-08-05 首次真机 dry-run 就栽在这里：VM 的 1d5ccc5 renderer 只有
# 25 个 override、一个持久键都不钉，于是 rendererCount=0、checkerOnly=全部 17 个键，
# 这条判据在升级前必然红，守不了它本该守的那次升级。
[ -f "$TARGET_RENDERER" ] || fail "target renderer missing: $TARGET_RENDERER"
[ "$($UNAME_BIN -s)" = Darwin ] || fail "run on Mini macOS"
[ -x "$LIMACTL" ] || fail "limactl missing"

# 非交互 ssh 的 PATH 里通常没有 node（skill 铁律 9 在 dev198 上记过同一个坑，Mini 一样）。
# 先按显式配置，再按当前 PATH，最后退到登录 shell；三条都拿不到就 fail-loud，不静默跳过。
if [ -z "$NODE_BIN" ]; then NODE_BIN=$(command -v node 2>/dev/null || true); fi
if [ -z "$NODE_BIN" ]; then NODE_BIN=$(bash -lc 'command -v node' 2>/dev/null || true); fi
[ -n "$NODE_BIN" ] && [ -x "$NODE_BIN" ] || fail "node not found; set H_B2_NODE_BIN"

"$CURL_BIN" -fsS --max-time 5 --noproxy 127.0.0.1 \
  -H 'Cache-Control: no-cache' "$HEALTH_URL" > "$TMP/mini-health.json" 2> "$TMP/mini-health.err"
MINI_HEALTH_STATUS=$?

"$LIMACTL" shell "$INSTANCE" -- bash -s -- \
  "$EXPECTED_COMMIT" "$TARGET_APP_ID" "$TARGET_UID" "$STATE_ROOT" "$APP_ROOT" \
  > "$TMP/guest.jsonl" 2> "$TMP/guest.err" <<'GUEST'
set -euo pipefail

EXPECTED_COMMIT=$1
TARGET_APP_ID=$2
TARGET_UID=$3
STATE_ROOT=$4
APP_ROOT=$5
ENV_FILE="$STATE_ROOT/config/mini-b2.env"
META_FILE="$APP_ROOT/.deploy-meta.json"

python3 - "$ENV_FILE" "$META_FILE" "$STATE_ROOT/workspace" "$EXPECTED_COMMIT" <<'PY'
import json, os, sys

env_file, meta_file, workspace_root, expected_commit = sys.argv[1:]
keys = [
    'GROK_CWD', 'GROK_SESSION_MAP', 'GROK_MSG_DEDUPE', 'H_GREETING_STATE',
    'ROLE_STICKY_FILE', 'EVOLVE_ROOT', 'H_SQLITE_STATE_FILE', 'H_SQLITE_BACKUP_DIR',
    'H_SQLITE_MAINT_STATUS_FILE', 'H_DELIVERY_OUTBOX_ROOT', 'H_FOLLOW_UP_ROOT',
    'H_RUNNER_RPC_ROOT', 'H_BASE_INTAKE_STATE_FILE',
    'H_PROACTIVE_ACCEPTANCE_REQUEST_FILE', 'H_PROACTIVE_ACCEPTANCE_RESULT_FILE',
    'H_EVOLVE_CARD_ACCEPTANCE_REQUEST_FILE', 'H_EVOLVE_CARD_ACCEPTANCE_RESULT_FILE',
]
values = {}
if os.path.isfile(env_file):
    for raw in open(env_file, encoding='utf-8'):
        if '=' not in raw or raw.lstrip().startswith('#'):
            continue
        key, value = raw.rstrip('\n').split('=', 1)
        if key in keys:
            values[key] = value.strip().strip('"').strip("'")
missing = [key for key in keys if key not in values]
outside = [key for key, value in values.items() if not value.startswith(workspace_root)]
mode = format(os.stat(env_file).st_mode & 0o777, '04o') if os.path.isfile(env_file) else None
try:
    meta = json.load(open(meta_file, encoding='utf-8'))
except Exception:
    meta = None
print(json.dumps({
    'kind': 'guest',
    'deployMeta': {
        'present': isinstance(meta, dict),
        'commit': meta.get('commit') if isinstance(meta, dict) else None,
        'dirty': meta.get('dirty') if isinstance(meta, dict) else None,
        'matchesExpected': isinstance(meta, dict) and meta.get('commit') == expected_commit,
    },
    'durableState': {
        'envPresent': os.path.isfile(env_file),
        'envMode': mode,
        'checkerKeys': keys,
        'presentCount': len(values),
        'missing': missing,
        'outsideWorkspace': sorted(outside),
    },
}, ensure_ascii=False))
PY

node --env-file="$ENV_FILE" --input-type=module - "$TARGET_APP_ID" "$TARGET_UID" <<'NODE'
const appId = process.argv[2]
const expectedUid = process.argv[3]
const base = String(process.env.H_CONTROL_URL || '').replace(/\/$/, '')
const token = String(process.env.H_CONTROL_TOKEN || '')
if (!base || !token) {
  console.log(JSON.stringify({ kind: 'control', ok: false, error: 'configuration_missing' }))
} else {
  try {
    const headers = { Authorization: `Bearer ${token}`, 'Cache-Control': 'no-cache' }
    const [placementResponse, usersResponse] = await Promise.all([
      fetch(`${base}/internal/app-placement?appId=${encodeURIComponent(appId)}`, {
        headers,
        signal: AbortSignal.timeout(15_000),
      }),
      fetch(`${base}/internal/users`, {
        headers,
        signal: AbortSignal.timeout(15_000),
      }),
    ])
    const [placementData, usersData] = await Promise.all([
      placementResponse.json().catch(() => null),
      usersResponse.json().catch(() => null),
    ])
    if (!placementResponse.ok || !placementData?.ok || !usersResponse.ok || !usersData?.ok) {
      console.log(JSON.stringify({
        kind: 'control',
        ok: false,
        error: 'response_not_ok',
        placementStatus: placementResponse.status,
        usersStatus: usersResponse.status,
      }))
    } else {
      const lease = placementData.lease && typeof placementData.lease === 'object'
        ? {
            appId: placementData.lease.appId || null,
            site: placementData.lease.site || null,
            expiresAt: placementData.lease.expiresAt || null,
          }
        : null
      const users = Array.isArray(usersData.users)
        ? usersData.users.map((user) => ({
            appId: String(user?.appId || ''),
            active: user?.active === true,
            executionSite: String(user?.executionSite || ''),
          }))
        : []
      console.log(JSON.stringify({
        kind: 'control',
        ok: true,
        expectedUid,
        placement: {
          uid: placementData.uid || null,
          site: placementData.site || null,
          lease,
        },
        users,
      }))
    }
  } catch {
    console.log(JSON.stringify({ kind: 'control', ok: false, error: 'fetch_failed' }))
  }
}
NODE
GUEST
GUEST_STATUS=$?

# 目标版本的 renderer 在宿主上跑：它对 /dev/null 输入只做纯路径计算，不读 VM 文件系统，
# 所以宿主 macOS 与 Guest Linux 产出逐字相同；而目标源目录只存在于宿主。
"$NODE_BIN" "$TARGET_RENDERER" \
  --input /dev/null \
  --output "$TMP/target-render.env" \
  --source-root /nonexistent-h-mini-b2-source \
  --app-root "$APP_ROOT" \
  --state-root "$STATE_ROOT" \
  --guest-home /home/lima \
  > "$TMP/target-render.log" 2> "$TMP/target-render.err"
TARGET_RENDER_STATUS=$?
if [ "$TARGET_RENDER_STATUS" -eq 0 ]; then
  python3 - "$TMP/target-render.env" "$STATE_ROOT/workspace" > "$TMP/renderer.json" <<'PY'
import json, sys

env_file, workspace_root = sys.argv[1:]
keys = []
for raw in open(env_file, encoding='utf-8'):
    if '=' not in raw or raw.lstrip().startswith('#'):
        continue
    key, value = raw.rstrip('\n').split('=', 1)
    value = value.strip().strip('"').strip("'")
    if value.startswith(workspace_root):
        keys.append(key)
print(json.dumps({'kind': 'renderer', 'workspaceKeys': sorted(keys)}, ensure_ascii=False))
PY
  TARGET_RENDER_STATUS=$?
fi

python3 - \
  "$TMP/mini-health.json" "$TMP/guest.jsonl" "$TMP/renderer.json" \
  "$MINI_HEALTH_STATUS" "$GUEST_STATUS" "$TARGET_RENDER_STATUS" \
  "$EXPECTED_COMMIT" "$TARGET_APP_ID" "$TARGET_UID" "$OWNER_APP_ID" <<'PY'
import datetime, json, sys

mini_file, guest_file, renderer_file = sys.argv[1:4]
mini_status, guest_status, target_render_status = map(int, sys.argv[4:7])
expected_commit, target_app_id, target_uid, owner_app_id = sys.argv[7:11]

def load_json(path):
    try:
        value = json.load(open(path, encoding='utf-8'))
        return value if isinstance(value, dict) else None
    except Exception:
        return None

def load_guest(path):
    result = {}
    try:
        for raw in open(path, encoding='utf-8'):
            if not raw.strip():
                continue
            value = json.loads(raw)
            if isinstance(value, dict) and value.get('kind'):
                result[value['kind']] = value
    except Exception:
        pass
    return result

mini = load_json(mini_file)
guest_parts = load_guest(guest_file)
guest = guest_parts.get('guest')
control = guest_parts.get('control')
renderer = load_json(renderer_file)

def read(obj, path, errors, source):
    node = obj
    for part in path.split('.'):
        if not isinstance(node, dict) or part not in node:
            errors.append(f'missing {source} key: {path}')
            return None
        node = node[part]
    return node

def mismatch(errors, label, actual, expected):
    if actual != expected:
        errors.append(f'{label} expected {expected!r} got {actual!r}')

def item(current, errors):
    return {'ok': not errors, 'current': current, 'errors': errors}

criteria = {}

errors = []
if mini_status != 0 or mini is None:
    errors.append(f'mini health snapshot unavailable: exit {mini_status}')
    mini_ok = mini_connected = mini_site = None
else:
    mini_ok = read(mini, 'ok', errors, 'mini health')
    mini_connected = read(mini, 'connected', errors, 'mini health')
    mini_site = read(mini, 'executionSite', errors, 'mini health')
    mismatch(errors, 'mini health ok', mini_ok, True)
    mismatch(errors, 'mini health connected', mini_connected, True)
    mismatch(errors, 'mini health executionSite', mini_site, 'mini')
criteria['criterion01_mini_health'] = item(
    {'ok': mini_ok, 'connected': mini_connected, 'executionSite': mini_site}, errors)

errors = []
apps = read(mini, 'apps', errors, 'mini health')
target = apps.get(target_app_id) if isinstance(apps, dict) else None
if not isinstance(target, dict):
    errors.append(f'missing target app: {target_app_id}')
target_uid_value = read(target, 'uid', errors, f'mini health apps.{target_app_id}')
target_connected = read(target, 'connected', errors, f'mini health apps.{target_app_id}')
target_error = read(target, 'lastError', errors, f'mini health apps.{target_app_id}')
uid_matches = [app_id for app_id, app in (apps or {}).items() if isinstance(app, dict) and app.get('uid') == target_uid] if isinstance(apps, dict) else []
mismatch(errors, 'target uid', target_uid_value, target_uid)
mismatch(errors, 'target connected', target_connected, True)
mismatch(errors, 'target lastError', target_error, None)
mismatch(errors, 'target uid match count', len(uid_matches), 1)
owner_present = isinstance(apps, dict) and owner_app_id in apps
mismatch(errors, 'owner present on Mini', owner_present, False)
criteria['criterion02_target_bot_unique'] = item({
    'targetAppId': target_app_id,
    'uidMatches': uid_matches,
    'connected': target_connected,
    'lastErrorPresent': target_error not in (None, ''),
    'ownerPresent': owner_present,
}, errors)

errors = []
queue_depth = read(mini, 'queueDepthTotal', errors, 'mini health')
active_sessions = read(mini, 'activeSessions', errors, 'mini health')
live_sessions = read(mini, 'liveGrokSessions', errors, 'mini health')
for label, value in [('queueDepthTotal', queue_depth), ('activeSessions', active_sessions), ('liveGrokSessions', live_sessions)]:
    mismatch(errors, label, value, 0)
criteria['criterion03_execution_idle'] = item({
    'queueDepthTotal': queue_depth, 'activeSessions': active_sessions, 'liveGrokSessions': live_sessions,
}, errors)

errors = []
outbox_pending = read(mini, 'deliveryOutbox.pending', errors, 'mini health')
outbox_retrying = read(mini, 'deliveryOutbox.retrying', errors, 'mini health')
mismatch(errors, 'deliveryOutbox.pending', outbox_pending, 0)
mismatch(errors, 'deliveryOutbox.retrying', outbox_retrying, 0)
criteria['criterion04_delivery_outbox_idle'] = item(
    {'pending': outbox_pending, 'retrying': outbox_retrying}, errors)

errors = []
runner_connected = read(mini, 'runnerWorker.connected', errors, 'mini health')
runner_pending = read(mini, 'runnerWorker.pending', errors, 'mini health')
runner_active = read(mini, 'runnerWorker.active', errors, 'mini health')
runner_children = read(mini, 'runnerWorker.children', errors, 'mini health')
runner_leases = read(mini, 'runnerWorker.leases', errors, 'mini health')
mismatch(errors, 'runnerWorker.connected', runner_connected, True)
for label, value in [('pending', runner_pending), ('active', runner_active), ('children', runner_children), ('leases', runner_leases)]:
    mismatch(errors, f'runnerWorker.{label}', value, 0)
criteria['criterion05_runner_idle'] = item({
    'connected': runner_connected, 'pending': runner_pending, 'active': runner_active,
    'children': runner_children, 'leases': runner_leases,
}, errors)

errors = []
orphan_total = read(mini, 'orphanRecovery.total', errors, 'mini health')
mismatch(errors, 'orphanRecovery.total', orphan_total, 0)
criteria['criterion06_orphan_recovery_empty'] = item({'total': orphan_total}, errors)

errors = []
if guest_status != 0 or control is None:
    errors.append(f'control snapshot unavailable: guest exit {guest_status}')
control_ok = read(control, 'ok', errors, 'control')
control_error = control.get('error') if isinstance(control, dict) else None
if control_ok is not True:
    errors.append(f'control snapshot unavailable: {control_error or "response_not_ok"}')
control_users = read(control, 'users', errors, 'control') if control_ok is True else []
if not isinstance(control_users, list):
    control_users = []
placement_uid = read(control, 'placement.uid', errors, 'control') if control_ok is True else None
placement_site = read(control, 'placement.site', errors, 'control') if control_ok is True else None
lease_app = read(control, 'placement.lease.appId', errors, 'control') if control_ok is True else None
lease_site = read(control, 'placement.lease.site', errors, 'control') if control_ok is True else None
mini_app_ids = sorted(apps.keys()) if isinstance(apps, dict) else []
control_mini_ids = sorted({
    str(user.get('appId') or '') for user in control_users
    if isinstance(user, dict) and user.get('active') is True and user.get('executionSite') == 'mini' and user.get('appId')
})
control_dev198_ids = sorted({
    str(user.get('appId') or '') for user in control_users
    if isinstance(user, dict) and user.get('active') is True and user.get('executionSite') == 'dev198' and user.get('appId')
})
overlap = sorted(set(control_mini_ids).intersection(control_dev198_ids))
mismatch(errors, 'control ok', control_ok, True)
mismatch(errors, 'placement uid', placement_uid, target_uid)
mismatch(errors, 'placement site', placement_site, 'mini')
mismatch(errors, 'placement lease appId', lease_app, target_app_id)
mismatch(errors, 'placement lease site', lease_site, 'mini')
mismatch(errors, 'Mini health apps vs control mini apps', mini_app_ids, control_mini_ids)
mismatch(errors, 'control mini/dev198 app overlap', overlap, [])
mismatch(errors, 'target app registered on Mini', target_app_id in control_mini_ids, True)
mismatch(errors, 'owner present in control Mini set', owner_app_id in control_mini_ids, False)
criteria['criterion07_placement_unique'] = item({
    'uid': placement_uid, 'site': placement_site, 'leaseAppId': lease_app,
    'leaseSite': lease_site, 'miniHealthApps': mini_app_ids,
    'controlMiniApps': control_mini_ids, 'controlDev198Apps': control_dev198_ids,
    'miniDev198Overlap': overlap, 'ownerPresent': owner_app_id in control_mini_ids,
}, errors)

errors = []
if guest_status != 0 or guest is None:
    errors.append(f'guest state snapshot unavailable: exit {guest_status}')
guest_commit = read(guest, 'deployMeta.commit', errors, 'guest state')
guest_dirty = read(guest, 'deployMeta.dirty', errors, 'guest state')
health_commit = read(mini, 'deploy.commit', errors, 'mini health')
health_dirty = read(mini, 'deploy.dirty', errors, 'mini health')
mismatch(errors, 'guest deploy commit', guest_commit, expected_commit)
mismatch(errors, 'guest deploy dirty', guest_dirty, False)
mismatch(errors, 'health deploy commit', health_commit, expected_commit)
mismatch(errors, 'health deploy dirty', health_dirty, False)
criteria['criterion08_deploy_meta_truth'] = item({
    'guestCommit': guest_commit, 'guestDirty': guest_dirty,
    'healthCommit': health_commit, 'healthDirty': health_dirty,
}, errors)

errors = []
env_present = read(guest, 'durableState.envPresent', errors, 'guest state')
env_mode = read(guest, 'durableState.envMode', errors, 'guest state')
checker_keys = read(guest, 'durableState.checkerKeys', errors, 'guest state')
present_count = read(guest, 'durableState.presentCount', errors, 'guest state')
missing_keys = read(guest, 'durableState.missing', errors, 'guest state')
outside_keys = read(guest, 'durableState.outsideWorkspace', errors, 'guest state')
checker_set = set(checker_keys) if isinstance(checker_keys, list) else set()
# 取不到目标 renderer 与两源键表不一致是两件事，必须分开报：空的 renderer_set 会让
# checkerOnly 变成全部 17 个键，读起来像「目标版本一个键都不钉」，而真相可能只是 node
# 没跑起来。同一轮 criterion01 已经踩过「快照不可用被写成业务判据」。
if target_render_status != 0 or renderer is None:
    errors.append(f'target renderer snapshot unavailable: exit {target_render_status}')
    renderer_set = set()
    checker_only = []
    renderer_only = []
else:
    renderer_keys = read(renderer, 'workspaceKeys', errors, 'renderer')
    renderer_set = set(renderer_keys) if isinstance(renderer_keys, list) else set()
    checker_only = sorted(checker_set - renderer_set)
    renderer_only = sorted(renderer_set - checker_set)
    if checker_only or renderer_only:
        errors.append(
            'durable checker/renderer key mismatch: '
            + 'checkerOnly=' + ','.join(checker_only)
            + ' rendererOnly=' + ','.join(renderer_only)
        )
    mismatch(errors, 'durable key present count', present_count, len(renderer_set))
mismatch(errors, 'mini-b2.env present', env_present, True)
mismatch(errors, 'mini-b2.env mode', env_mode, '0600')
mismatch(errors, 'durable key missing list', missing_keys, [])
mismatch(errors, 'durable keys outside workspace', outside_keys, [])
criteria['criterion09_durable_state_paths'] = item({
    'envPresent': env_present, 'envMode': env_mode,
    'checkerCount': len(checker_set), 'rendererCount': len(renderer_set),
    'presentCount': present_count, 'missing': missing_keys, 'outsideWorkspace': outside_keys,
    'checkerOnly': checker_only, 'rendererOnly': renderer_only,
}, errors)

errors = []
pending_values = {
    'followUps.pending': read(mini, 'followUps.pending', errors, 'mini health'),
    'followUps.applied': read(mini, 'followUps.applied', errors, 'mini health'),
    'runnerRpc.running': read(mini, 'runnerRpc.running', errors, 'mini health'),
    'runnerRpc.inflight': read(mini, 'runnerRpc.inflight', errors, 'mini health'),
    'workConcurrency.active': read(mini, 'workConcurrency.active', errors, 'mini health'),
    'workConcurrency.waiting': read(mini, 'workConcurrency.waiting', errors, 'mini health'),
    'deliveryOutbox.pending': outbox_pending,
    'deliveryOutbox.retrying': outbox_retrying,
}
for label, value in pending_values.items():
    mismatch(errors, label, value, 0)
criteria['criterion10_no_pending_user_work'] = item(pending_values, errors)

payload = {
    'ok': all(entry['ok'] for entry in criteria.values()),
    'schemaVersion': 1,
    'checkedAt': datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00', 'Z'),
    'expectedCommit': expected_commit,
    'targetAppId': target_app_id,
    'targetUid': target_uid,
    'snapshotExitCodes': {
        'miniHealth': mini_status,
        'guestAndControl': guest_status,
        'targetRenderer': target_render_status,
    },
    'criteria': criteria,
}
print(json.dumps(payload, ensure_ascii=False, indent=2))
raise SystemExit(0 if payload['ok'] else 1)
PY
