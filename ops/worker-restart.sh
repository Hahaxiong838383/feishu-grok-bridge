#!/usr/bin/env bash
# 安全重启 runner-worker（2026-09-06 重启机制 Phase 0 第 4 项）。**重启 worker 只准走这里。**
#
# 为什么：worker 单元 KillMode=control-group、TimeoutStopSec=8、无 drain——裸 restart 等于 8 s 内
# SIGKILL 所有在途 grok 子进程（09-05 杨平晨报被杀）。此前没再出事靠的是「worker 重启恰好落在
# bridge 断连窗口里」这种巧合。本脚本把它变成机制：
#   1. 等 healthz 可达（bridge 可能正在重启，最多等 HEALTH_WAIT 秒）
#   2. 落「派发保持」文件 —— bridge（4b）看到它就只收消息、不派新任务（用户照样收到开始卡）
#   3. 等 worker 侧在途归零（ops/worker-busy.py：worker active/children + 已 ack 未完成；派发保持里排队的不算），最多 --max-wait 秒；等不到就撤保持、放弃
#   4. systemctl --user restart worker → 等 healthz 报 runnerWorker.connected=true
#   5. 撤保持，记 workspace/.state/worker-deployed-commit，清 pending 标记
# 用法：ops/worker-restart.sh --reason "<why>" [--commit <sha>] [--max-wait 300] [--force]
#   --force：在途不为零也重启（明知会杀任务时用，日志会大写标出）
# 退出码：0 成功；2 healthz 不可达；3 等在途超时；4 restart 失败；5 worker 没连回来
set -u
ROOT="${H_BRIDGE_ROOT:-$HOME/feishu-grok-bridge}"
HEALTH="${H_HEALTH_URL:-http://127.0.0.1:18765/healthz}"
UNIT="${H_WORKER_UNIT:-feishu-grok-runner-worker}"
STATE="$ROOT/workspace/.state"
HOLD="$STATE/runner-dispatch-hold.json"
DEPLOYED="$STATE/worker-deployed-commit"
LOG="${H_WORKER_RESTART_LOG:-$ROOT/logs/worker-restart.log}"
HEALTH_WAIT="${H_WORKER_HEALTH_WAIT_SEC:-40}"
reason="manual"; commit=""; max_wait=300; force=0
while [ $# -gt 0 ]; do
  case "$1" in
    --reason) reason="${2:-manual}"; shift 2 ;;
    --commit) commit="${2:-}"; shift 2 ;;
    --max-wait) max_wait="${2:-300}"; shift 2 ;;
    --force) force=1; shift ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done
mkdir -p "$(dirname "$LOG")" "$STATE" 2>/dev/null || true
log() { { printf '[%s] worker-restart: %s\n' "$(date +%Y-%m-%dT%H:%M:%S%z)" "$*" >> "$LOG"; } 2>/dev/null; printf 'worker-restart: %s\n' "$*" >&2; }
# 闸门只看 worker 侧在途（ops/worker-busy.py）：派发保持里排队的请求还没到 worker，不该把重启卡死
probe() { curl -s --max-time 8 --noproxy '*' "$HEALTH" 2>/dev/null | python3 "$ROOT/ops/worker-busy.py" 2>/dev/null; }
worker_connected() {
  curl -s --max-time 8 --noproxy '*' "$HEALTH" 2>/dev/null | python3 -c 'import json,sys
d=json.load(sys.stdin); w=d.get("runnerWorker") or {}
print("yes" if w.get("connected") else "no")' 2>/dev/null
}
hold_on() {
  python3 - "$HOLD" "$reason" "$1" <<'PY'
import json, sys, datetime, os
file, reason, secs = sys.argv[1], sys.argv[2], int(sys.argv[3])
now = datetime.datetime.now(datetime.timezone.utc)
rec = {"reason": reason, "createdAt": now.isoformat(), "until": (now + datetime.timedelta(seconds=secs)).isoformat()}
tmp = file + ".tmp"
with open(tmp, "w", encoding="utf-8") as f: json.dump(rec, f)
os.replace(tmp, file)
PY
}
hold_off() { rm -f "$HOLD"; }

log "开始 reason=${reason} commit=${commit:-HEAD} max_wait=${max_wait}s force=${force}"
# 1. healthz 可达
elapsed=0; busy="$(probe)"
while [ -z "$busy" ] || [ "$busy" = unreachable ]; do
  if [ "$elapsed" -ge "$HEALTH_WAIT" ]; then log "healthz 不可达 ${HEALTH_WAIT}s，放弃"; exit 2; fi
  sleep 2; elapsed=$((elapsed + 2)); busy="$(probe)"
done
# 2. 派发保持（有效期 = 等待上限 + 90 s，bridge 侧过期自动忽略，脚本被杀也不会永久卡住派发）
hold_on $((max_wait + 90))
log "派发保持已落（${HOLD}）"
# 3. 等在途归零
elapsed=0
while [ "$busy" != 0 ]; do
  if [ "$force" = 1 ]; then log "!!! FORCE：在途=${busy} 仍重启，这些任务会被杀"; break; fi
  if [ "$elapsed" -ge "$max_wait" ]; then hold_off; log "等在途归零超时（${max_wait}s，仍 ${busy}），撤保持，放弃"; exit 3; fi
  log "在途=${busy}，已等 ${elapsed}s"
  sleep 5; elapsed=$((elapsed + 5)); busy="$(probe)"
  if [ -z "$busy" ] || [ "$busy" = unreachable ]; then hold_off; log "等待期间 healthz 失联，撤保持，放弃"; exit 2; fi
done
# 4. 重启 + 等连回
if ! systemctl --user restart "$UNIT"; then hold_off; log "systemctl restart ${UNIT} 失败"; exit 4; fi
elapsed=0
while [ "$(worker_connected)" != yes ]; do
  if [ "$elapsed" -ge 60 ]; then hold_off; log "worker 60s 内没连回 bridge（保持已撤，避免卡住派发）"; exit 5; fi
  sleep 2; elapsed=$((elapsed + 2))
done
# 5. 收尾
hold_off
if [ -z "$commit" ]; then commit="$(cd "$ROOT" && git rev-parse HEAD 2>/dev/null || echo unknown)"; fi
printf '%s\n' "$commit" > "$DEPLOYED.tmp" && mv "$DEPLOYED.tmp" "$DEPLOYED"
"$ROOT/ops/worker-pending.sh" clear >/dev/null 2>&1 || true
log "完成：worker 已重启并连回，deployed-commit=${commit}，保持已撤"
exit 0
