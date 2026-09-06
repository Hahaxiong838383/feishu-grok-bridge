#!/usr/bin/env bash
# 夜间延后重启 worker（2026-09-06，川哥：「worker 重启时间改在凌晨 3–4 点，那样一般肯定没有任务」）。
# 近 30 天按小时统计 02–05 点零任务。systemd user timer 每天 03:30 触发；只有存在 pending 标记时才动手，
# 否则什么都不做。结果落 workspace/.state/worker-nightly-last.json（healthz.workerRestart 会带出来）。
set -u
ROOT="${H_BRIDGE_ROOT:-$HOME/feishu-grok-bridge}"
STATE="$ROOT/workspace/.state"
PENDING="$STATE/worker-restart-pending.json"
LAST="$STATE/worker-nightly-last.json"
LOG="${H_WORKER_RESTART_LOG:-$ROOT/logs/worker-restart.log}"
mkdir -p "$STATE" "$(dirname "$LOG")" 2>/dev/null || true
record() {
  python3 - "$LAST" "$1" "$2" "$3" <<'PY'
import json, sys, datetime, os
file, result, reason, commit = sys.argv[1:5]
rec = {"at": datetime.datetime.now(datetime.timezone.utc).isoformat(), "result": result, "reason": reason, "commit": commit}
tmp = file + ".tmp"
with open(tmp, "w", encoding="utf-8") as f: json.dump(rec, f, ensure_ascii=False)
os.replace(tmp, file)
PY
}
if [ ! -f "$PENDING" ]; then
  record "nothing-pending" "" ""
  printf '[%s] worker-nightly: 无 pending，跳过\n' "$(date +%Y-%m-%dT%H:%M:%S%z)" >> "$LOG" 2>/dev/null || true
  exit 0
fi
commit="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("commit",""))' "$PENDING" 2>/dev/null)"
reason="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("reason",""))' "$PENDING" 2>/dev/null)"
if "$ROOT/ops/worker-restart.sh" --reason "nightly: ${reason}" --commit "$commit" --max-wait "${H_WORKER_NIGHTLY_MAX_WAIT_SEC:-600}"; then
  record "ok" "$reason" "$commit"
  exit 0
fi
rc=$?
record "failed(rc=${rc})" "$reason" "$commit"
exit "$rc"
