#!/usr/bin/env bash
# 安全重启（2026-08-14，孤儿根因修复 · 方案 3：流程约束）
#
# 为什么需要它：bridge 每次重启若有在途任务，那些任务会永久卡在 running，
# 用户端表现为"发了消息机器人再也没反应"。历史 295 次重启里有 9 次撞上在途，
# 制造了 8 个静默丢失的用户任务。
#
# 与 drain-before-stop.sh（ExecStop 自动 drain）的分工：
#   drain  = 兜底，任何路径触发的停机都会跑，但它没法阻止停机
#   本脚本 = 闸门，在途不为零时**拒绝重启**，把决定权交回人
# 两者共用 ops/inflight-count.py 这一个探针，避免两套判据各自漂移。
#
# 用法：
#   ops/safe-restart.sh                 # 在途非零则中止
#   ops/safe-restart.sh --force         # 明知有在途仍要重启（会警告并记录）
set -u

UNIT="${H_UNIT:-feishu-grok-bridge}"
HEALTH="${H_HEALTH_URL:-http://127.0.0.1:18765/healthz}"
PROBE="${H_DRAIN_PROBE:-$HOME/feishu-grok-bridge/ops/inflight-count.py}"
FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

probe() { curl -s --max-time 8 "$HEALTH" 2>/dev/null | python3 "$PROBE" 2>/dev/null; }

echo "=== 1/4 重启前在途检查 ==="
busy="$(probe)"
if [ -z "$busy" ] || [ "$busy" = "unreachable" ]; then
  echo "❌ healthz 不可达（busy='${busy}'）——无法确认在途状态。"
  echo "   服务可能已停；若确认要重启，人工确认后再操作。"
  exit 2
fi
echo "在途项合计：${busy}"
if [ "$busy" -ne 0 ]; then
  if [ "$FORCE" -eq 0 ]; then
    echo "❌ 有 ${busy} 项在途，重启会让它们永久卡在 running（用户侧＝任务石沉大海）。"
    echo "   等它跑完，或确认可牺牲后用 --force。"
    exit 1
  fi
  echo "⚠️ --force：明知有 ${busy} 项在途仍继续，本次预计产生孤儿。"
fi

echo
echo "=== 2/4 记录基线 ==="
curl -s --max-time 8 "$HEALTH" | python3 -c "
import json, sys
d = json.load(sys.stdin)
p = d.get('parallelPolicy') or {}
print('  maxParallel   =', d.get('maxParallel'))
print('  parallelPolicy=', json.dumps(p, ensure_ascii=False))
print('  appCount      =', d.get('appCount'), ' connected =', d.get('connected'))
print('  runnerRpc     =', json.dumps(d.get('runnerRpc'), ensure_ascii=False))
"

echo
echo "=== 3/4 重启 $UNIT ==="
systemctl --user daemon-reload || exit 3
systemctl --user restart "$UNIT" || exit 3
echo "restart 已发出，等待服务就绪…"

for i in $(seq 1 12); do
  sleep 5
  out="$(curl -s --max-time 5 "$HEALTH" 2>/dev/null)"
  [ -n "$out" ] && break
  echo "  等待中（${i}/12）…"
done

echo
echo "=== 4/4 重启后验证 ==="
curl -s --max-time 8 "$HEALTH" | python3 -c "
import json, sys
d = json.load(sys.stdin)
p = d.get('parallelPolicy') or {}
ok = bool(d.get('ok')) and bool(d.get('connected'))
print('  ok =', d.get('ok'), ' connected =', d.get('connected'), ' uptimeSec =', d.get('uptimeSec'))
print('  appCount =', d.get('appCount'))
print('  maxParallel =', d.get('maxParallel'))
print('  parallelPolicy =', json.dumps(p, ensure_ascii=False))
rw = d.get('runnerWorker') or {}
print('  runnerWorker.connected =', rw.get('connected'), ' registeredApps =', rw.get('registeredApps'))
print()
print('  结果:', '✅ 服务正常' if ok else '❌ 服务异常，请立即检查')
sys.exit(0 if ok else 1)
"
rc=$?
echo
echo "提示：孤儿数请在控制面「恢复」页核对，重启不应新增。"
exit "$rc"
