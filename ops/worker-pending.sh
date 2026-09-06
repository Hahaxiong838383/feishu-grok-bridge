#!/usr/bin/env bash
# worker 延后重启的待办标记（2026-09-06 Phase 0 第 4a 项）。
#   ops/worker-pending.sh set <commit> "<reason>" [files...]   记一笔「worker 有新代码等夜间重启」
#   ops/worker-pending.sh clear                                  清掉
#   ops/worker-pending.sh show                                   打印（无则 none）
set -u
ROOT="${H_BRIDGE_ROOT:-$HOME/feishu-grok-bridge}"
FILE="$ROOT/workspace/.state/worker-restart-pending.json"
case "${1:-show}" in
  set)
    commit="${2:-}"; reason="${3:-}"; shift 3 2>/dev/null || shift $#
    [ -n "$commit" ] || { echo "usage: $0 set <commit> <reason> [files...]" >&2; exit 2; }
    mkdir -p "$(dirname "$FILE")"
    python3 - "$FILE" "$commit" "$reason" "$@" <<'PY'
import json, sys, datetime, os
file, commit, reason, *files = sys.argv[1:]
rec = {"commit": commit, "reason": reason, "files": files, "requestedAt": datetime.datetime.now(datetime.timezone.utc).isoformat()}
tmp = file + ".tmp"
with open(tmp, "w", encoding="utf-8") as f: json.dump(rec, f, ensure_ascii=False)
os.replace(tmp, file)
print("pending set:", commit, reason)
PY
    ;;
  clear) rm -f "$FILE" && echo "pending cleared" ;;
  show) if [ -f "$FILE" ]; then cat "$FILE"; echo; else echo none; fi ;;
  *) echo "usage: $0 set|clear|show" >&2; exit 2 ;;
esac
