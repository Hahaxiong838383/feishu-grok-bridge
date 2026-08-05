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
HEALTH_PORT=${H_B2_HEALTH_PORT:-18775}
LIMA_DIR=${LIMA_DIR:-"$HOME/.lima/$INSTANCE"}
SSH_BIN=${SSH_BIN:-/usr/bin/ssh}

canonical_path() { python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$1"; }
health_port_is_free() {
  python3 - "$HEALTH_PORT" <<'PY'
import socket,sys
sock=socket.socket()
# SO_REUSEADDR 让探针忽略 TIME_WAIT 残留：健康隧道被关掉后，之前经它 accept 的连接
# 会在本地端口留下 TIME_WAIT，时长 2*MSL（macOS net.inet.tcp.msl=15000 → 30s），
# 远长于下面 10s 的重试窗口，裸 bind 会因此假报「端口仍被占用」。
# 加了它仍会被真实 LISTEN 拒绝（macOS 实测 errno 48），所以不会漏放。
sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
try:
    sock.bind(('127.0.0.1', int(sys.argv[1])))
except OSError:
    raise SystemExit(1)
finally:
    sock.close()
PY
}
stop_health_forward() {
  launchctl bootout "gui/$UID_VALUE/$HEALTH_LABEL" >/dev/null 2>&1 || true
  launchctl disable "gui/$UID_VALUE/$HEALTH_LABEL"
  if [ -f "$LIMA_DIR/ssh.config" ]; then
    "$SSH_BIN" -F "$LIMA_DIR/ssh.config" -O cancel \
      -L "127.0.0.1:$HEALTH_PORT:127.0.0.1:$HEALTH_PORT" "lima-$INSTANCE" \
      >/dev/null 2>&1 || true
  fi
  for attempt in $(seq 1 40); do
    health_port_is_free && return 0
    sleep 0.25
  done
  echo "Mini B2 rollback failed: health port $HEALTH_PORT is still occupied after tunnel shutdown" >&2
  /usr/sbin/lsof -nP -iTCP:"$HEALTH_PORT" -sTCP:LISTEN >&2 2>/dev/null || true
  # lsof 看不到无属主的 socket（TIME_WAIT/CLOSE_WAIT 一律 0 行），只打 lsof 会在事故现场
  # 给出「端口被占用」+ 空白进程列表的自相矛盾诊断。netstat 才能显示真实状态。
  netstat -an -p tcp 2>/dev/null | grep "\.$HEALTH_PORT " >&2 || true
  exit 1
}

[ -n "$SOURCE_ROOT" ] || { echo "Mini B2 rollback failed: PROJECT_ROOT is required" >&2; exit 1; }
[ -x "$LIMACTL" ] || { echo "Mini B2 rollback failed: limactl missing; no runtime state has been changed" >&2; exit 1; }
[ -x "$SOURCE_ROOT/deploy/launchd/install-mini-bot.sh" ] \
  || { echo "Mini B2 rollback failed: recovery installer missing" >&2; exit 1; }
[ -x "$SOURCE_ROOT/scripts/ai-memory-provision-macos.sh" ] \
  || { echo "Mini B2 rollback failed: memory provisioner missing" >&2; exit 1; }
[ -x "$SOURCE_ROOT/deploy/lima/sync-mini-b2-state-back.sh" ] \
  || { echo "Mini B2 rollback failed: reverse state sync missing" >&2; exit 1; }
[ -n "$ROLLBACK_DIR" ] || { echo "Mini B2 rollback failed: H_B2_ROLLBACK_DIR is required" >&2; exit 1; }
SOURCE_ROOT_REAL=$(canonical_path "$SOURCE_ROOT")
NATIVE_ROOT_REAL=$(canonical_path "$NATIVE_ROOT")
ROLLBACK_DIR_REAL=$(canonical_path "$ROLLBACK_DIR")
case "$ROLLBACK_DIR_REAL/" in "$NATIVE_ROOT_REAL/"*) echo "Mini B2 rollback failed: rollback dir must stay outside native deploy root" >&2; exit 1 ;; esac
case "$ROLLBACK_DIR_REAL/" in "$SOURCE_ROOT_REAL/"*) echo "Mini B2 rollback failed: rollback dir must stay outside source root" >&2; exit 1 ;; esac
[ -d "$ROLLBACK_DIR/evidence" ] || { echo "Mini B2 rollback failed: rollback evidence dir missing" >&2; exit 1; }

WINDOW_ENV_CHECK="$SOURCE_ROOT/deploy/lima/assert-mini-b2-window-env.sh"
[ -x "$WINDOW_ENV_CHECK" ] \
  || { echo "Mini B2 rollback failed: window environment checker missing; no runtime state has been changed" >&2; exit 1; }
if ! NODE_BIN=$("$WINDOW_ENV_CHECK" "$SOURCE_ROOT" "$NATIVE_ROOT" rollback); then
  echo "Mini B2 rollback failed: window environment preflight failed; no runtime state has been changed" >&2
  exit 1
fi
export H_B2_NODE_BIN="$NODE_BIN"

stop_health_forward
"$LIMACTL" shell "$INSTANCE" -- bash -lc "
  set -euo pipefail
  systemctl --user stop h-mini-b2-bridge.service h-mini-b2-runner.service || true
  systemctl --user stop 'h-memory@*' || true
  rm -f '$STATE_ROOT/config/mini-b2-enabled'
"

"$SOURCE_ROOT/deploy/lima/sync-mini-b2-state-back.sh"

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
PROJECT_ROOT="$NATIVE_ROOT" \
  H_B2_NODE_RESOLVER="$SOURCE_ROOT/deploy/lima/resolve-node-bin.sh" \
  NODE_BIN="$NODE_BIN" \
  "$SOURCE_ROOT/deploy/launchd/install-mini-bot.sh"

curl -fsS --noproxy 127.0.0.1 "http://127.0.0.1:$HEALTH_PORT/healthz" | python3 -c '
import json,sys
d=json.load(sys.stdin)
assert d.get("ok") and d.get("connected") and d.get("executionSite")=="mini"
' >/dev/null
echo "Mini native runtime restored"
