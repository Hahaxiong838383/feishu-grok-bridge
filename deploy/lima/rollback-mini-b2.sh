#!/usr/bin/env bash
set -euo pipefail

[ "${1:-}" = "--confirm-rollback" ] || { echo "usage: $0 --confirm-rollback" >&2; exit 2; }
INSTANCE=${H_B2_LIMA_INSTANCE:-h-b2}
LIMACTL=${LIMACTL:-/opt/homebrew/bin/limactl}
SOURCE_ROOT=${PROJECT_ROOT:-}
NATIVE_ROOT=${H_B2_NATIVE_ROOT:-"$HOME/local/h-platform-mini-bot"}
STATE_ROOT=${H_B2_STATE_ROOT:-/srv/h-platform}
ROLLBACK_DIR=${H_B2_ROLLBACK_DIR:-}
UID_VALUE=$(id -u)
HEALTH_LABEL=com.hplatform.mini-b2-health

[ -n "$SOURCE_ROOT" ] || { echo "Mini B2 rollback failed: PROJECT_ROOT is required" >&2; exit 1; }
[ -x "$SOURCE_ROOT/deploy/launchd/install-mini-bot.sh" ] \
  || { echo "Mini B2 rollback failed: recovery installer missing" >&2; exit 1; }
[ -x "$SOURCE_ROOT/scripts/ai-memory-provision-macos.sh" ] \
  || { echo "Mini B2 rollback failed: memory provisioner missing" >&2; exit 1; }
[ -x "$SOURCE_ROOT/deploy/lima/sync-mini-b2-state-back.sh" ] \
  || { echo "Mini B2 rollback failed: reverse state sync missing" >&2; exit 1; }
[ -n "$ROLLBACK_DIR" ] || { echo "Mini B2 rollback failed: H_B2_ROLLBACK_DIR is required" >&2; exit 1; }
case "$ROLLBACK_DIR" in "$NATIVE_ROOT"/*) echo "Mini B2 rollback failed: rollback dir must stay outside native deploy root" >&2; exit 1 ;; esac
[ -d "$ROLLBACK_DIR/evidence" ] || { echo "Mini B2 rollback failed: rollback evidence dir missing" >&2; exit 1; }

launchctl bootout "gui/$UID_VALUE/$HEALTH_LABEL" >/dev/null 2>&1 || true
launchctl disable "gui/$UID_VALUE/$HEALTH_LABEL"
"$LIMACTL" shell "$INSTANCE" -- bash -lc "
  set -euo pipefail
  systemctl --user stop h-mini-b2-bridge.service h-mini-b2-runner.service || true
  systemctl --user stop 'h-memory@*' || true
  rm -f '$STATE_ROOT/config/mini-b2-enabled'
"

"$SOURCE_ROOT/deploy/lima/sync-mini-b2-state-back.sh"

PROJECT_ROOT="$NATIVE_ROOT" "$SOURCE_ROOT/deploy/launchd/install-mini-bot.sh"
if [ -f "$NATIVE_ROOT/data/users.json" ]; then
  python3 - "$NATIVE_ROOT/data/users.json" <<'PY' | while IFS= read -r uid; do
import json,sys
for user in json.load(open(sys.argv[1])).get('users',[]):
    uid=str(user.get('uid',''))
    if uid: print(uid)
PY
    H_MEMORY_ROOT="$NATIVE_ROOT/memory" H_AI_MEMORY_BIN="$HOME/.local/bin/ai-memory" \
      "$SOURCE_ROOT/scripts/ai-memory-provision-macos.sh" "$uid"
  done
fi

curl -fsS --noproxy 127.0.0.1 http://127.0.0.1:18775/healthz | python3 -c '
import json,sys
d=json.load(sys.stdin)
assert d.get("ok") and d.get("connected") and d.get("executionSite")=="mini"
' >/dev/null
echo "Mini native runtime restored"
