#!/usr/bin/env bash
set -euo pipefail

[ "${1:-}" = "--confirm-cutover" ] || { echo "usage: $0 --confirm-cutover" >&2; exit 2; }
INSTANCE=${H_B2_LIMA_INSTANCE:-h-b2}
LIMACTL=${LIMACTL:-/opt/homebrew/bin/limactl}
SOURCE_ROOT=${PROJECT_ROOT:-}
NATIVE_ROOT=${H_B2_NATIVE_ROOT:-"$HOME/local/h-platform-mini-bot"}
STATE_ROOT=${H_B2_STATE_ROOT:-/srv/h-platform}
ROLLBACK_DIR=${H_B2_ROLLBACK_DIR:-}
UID_VALUE=$(id -u)
HEALTH_LABEL=com.hplatform.mini-b2-health

fail() { echo "Mini B2 cutover failed: $*" >&2; exit 1; }
wait_launchd_unloaded() {
  label=$1
  for attempt in $(seq 1 40); do
    if ! launchctl print "gui/$UID_VALUE/$label" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.25
  done
  fail "launchd job did not unload: $label"
}
[ -n "$SOURCE_ROOT" ] || fail "PROJECT_ROOT is required"
[ -x "$SOURCE_ROOT/deploy/lima/verify-mini-b2-shadow.sh" ] || fail "verified shadow source missing"
[ -x "$SOURCE_ROOT/deploy/lima/sync-mini-b2-state.sh" ] || fail "state sync script missing"

# 就绪判据里的行为契约版本必须从【本次要割接的源码】里取，不能写字面量。
# 2026-08-06 实测：这里原本钉着 '2026-08-04.2'，而目标源码已是 '2026-08-05.3'，
# 于是就绪循环永远为假 —— 40 次重试后报「Lima health did not become ready」，
# 症状看起来像 VM 起不来，实际是判据过期了。钉死的期望值一定会腐烂，
# 换成新字面量只是把同一颗雷往后挪一轮。
CONTRACT_FILE="$SOURCE_ROOT/lib/bot-behavior-contract.mjs"
[ -f "$CONTRACT_FILE" ] || fail "behavior contract source missing: $CONTRACT_FILE"
EXPECTED_CONTRACT=$(sed -nE "s/^export const BOT_BEHAVIOR_CONTRACT_VERSION = '([^']+)'.*/\1/p" "$CONTRACT_FILE")
[ -n "$EXPECTED_CONTRACT" ] \
  || fail "cannot resolve BOT_BEHAVIOR_CONTRACT_VERSION from $CONTRACT_FILE"
[ "$(uname -s)" = Darwin ] || fail "run on Mini macOS"
[ -n "$ROLLBACK_DIR" ] || fail "H_B2_ROLLBACK_DIR is required"
case "$ROLLBACK_DIR" in "$NATIVE_ROOT"/*) fail "rollback dir must stay outside native deploy root" ;; esac
[ -d "$ROLLBACK_DIR" ] || fail "rollback dir missing"

WINDOW_ENV_CHECK="$SOURCE_ROOT/deploy/lima/assert-mini-b2-window-env.sh"
[ -x "$WINDOW_ENV_CHECK" ] \
  || fail "window environment checker missing; no runtime state has been changed"
if ! NODE_BIN=$("$WINDOW_ENV_CHECK" "$SOURCE_ROOT" "$NATIVE_ROOT" cutover); then
  fail "window environment preflight failed; no runtime state has been changed"
fi
export H_B2_NODE_BIN="$NODE_BIN"

"$SOURCE_ROOT/deploy/lima/verify-mini-b2-shadow.sh" >/dev/null
curl -fsS --noproxy 127.0.0.1 http://127.0.0.1:18775/healthz | python3 -c '
import json,sys
d=json.load(sys.stdin)
o=d.get("deliveryOutbox") or {}
r=d.get("runnerWorker") or {}
assert d.get("ok") and d.get("connected")
assert d.get("queueDepthTotal",0)==0 and d.get("activeSessions",0)==0
assert o.get("pending",0)==0 and o.get("retrying",0)==0
assert r.get("pending",0)==0 and r.get("active",0)==0 and r.get("children",0)==0
' || fail "native runtime is not idle"

date -u +%FT%TZ > "$ROLLBACK_DIR/evidence/cutover-started-at.txt"
for label in com.hplatform.mini-bot.bridge com.hplatform.mini-bot.runner; do
  launchctl disable "gui/$UID_VALUE/$label"
  launchctl bootout "gui/$UID_VALUE/$label" >/dev/null 2>&1 || true
  wait_launchd_unloaded "$label"
done
for plist in "$HOME"/Library/LaunchAgents/com.hplatform.memory.*.plist; do
  [ -f "$plist" ] || continue
  label=$(basename "$plist" .plist)
  launchctl disable "gui/$UID_VALUE/$label"
  launchctl bootout "gui/$UID_VALUE/$label" >/dev/null 2>&1 || true
  wait_launchd_unloaded "$label"
done

for attempt in $(seq 1 20); do
  ! curl -fsS --max-time 1 --noproxy 127.0.0.1 http://127.0.0.1:18775/healthz >/dev/null 2>&1 && break
  sleep 0.5
done
! curl -fsS --max-time 1 --noproxy 127.0.0.1 http://127.0.0.1:18775/healthz >/dev/null 2>&1 \
  || fail "native health port did not stop"

"$SOURCE_ROOT/deploy/lima/sync-mini-b2-state.sh" quiesced
"$LIMACTL" shell "$INSTANCE" -- bash -lc "
  set -euo pipefail
  cd /opt/h-platform/app
  mapfile -t uids < <(python3 - <<'PY'
import json
d=json.load(open('$STATE_ROOT/config/users.json'))
for u in d.get('users',[]):
  uid=str(u.get('uid',''))
  if uid: print(uid)
PY
  )
  for uid in \"\${uids[@]}\"; do scripts/ai-memory-provision.sh \"\$uid\"; done
  touch '$STATE_ROOT/config/mini-b2-enabled'
  systemctl --user start h-mini-b2-runner.service
  for i in \$(seq 1 40); do test -S '$STATE_ROOT/runtime/runner-worker.sock' && break; sleep 0.25; done
  test -S '$STATE_ROOT/runtime/runner-worker.sock'
  systemctl --user start h-mini-b2-bridge.service
"

launchctl enable "gui/$UID_VALUE/$HEALTH_LABEL"
launchctl bootstrap "gui/$UID_VALUE" "$HOME/Library/LaunchAgents/$HEALTH_LABEL.plist"
for attempt in $(seq 1 40); do
  sleep 3
  if curl -fsS --noproxy 127.0.0.1 http://127.0.0.1:18775/healthz \
    | H_B2_EXPECTED_CONTRACT="$EXPECTED_CONTRACT" python3 -c '
import json,os,sys
d=json.load(sys.stdin)
assert d.get("ok") and d.get("connected") and d.get("executionSite")=="mini"
got=d.get("behaviorContractVersion")
expected=os.environ["H_B2_EXPECTED_CONTRACT"]
assert got==expected, "behaviorContractVersion %s != %s" % (got, expected)
' >/dev/null 2>&1; then
    echo "Mini B2 cutover ready"
    exit 0
  fi
done
fail "Lima health did not become ready; run rollback-mini-b2.sh immediately"
