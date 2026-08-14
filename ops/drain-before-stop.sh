#!/usr/bin/env bash
# 停机前 drain（2026-08-14，孤儿根因修复 · 方案 1）
#
# 根因：bridge 的 inflight 是内存态 Map，SIGTERM 时 shutdown() 直接 force-close
# WS 和 runnerWorkerClient，不等在途任务（bridge.mjs 的 shutdown 函数）。而
# request.status='running' 持久化在 SQLite —— 两者一分离，记录永远停在 running，
# 变成人工事故台里的孤儿，用户那边则是任务石沉大海。
#
# 实证：9 条历史孤儿里 8 条在任务开始后 0.1~6.9 分钟内撞上重启，而随机时刻
# 后 40 分钟内撞上重启的先验概率只有 29%（295 次重启 / 28.3 天）。
#
# 本脚本挂 ExecStop：systemd 先跑完它才发 SIGTERM，在途任务因此有机会收口。
# ⚠️ 局限：此时 bridge 仍在接新任务（没有"停止接单"接口），所以必须有超时兜底，
# 否则高峰期会一直等下去。超时后照常放行 —— 宁可产生孤儿也不能卡死停机流程。
set -u

HEALTH="${H_HEALTH_URL:-http://127.0.0.1:18765/healthz}"
MAX_WAIT="${H_DRAIN_MAX_WAIT_SEC:-300}"
INTERVAL="${H_DRAIN_INTERVAL_SEC:-5}"
LOG="${H_DRAIN_LOG:-$HOME/feishu-grok-bridge/logs/drain.log}"
PROBE="${H_DRAIN_PROBE:-$HOME/feishu-grok-bridge/ops/inflight-count.py}"

# 日志落不下去时必须退到 stderr（systemd 会收进 journal），绝不能静默丢：
# 这个脚本唯一能证明「我真的跑过」的证据就是这行日志。若 H_DRAIN_LOG 指向
# 不存在的目录（各站点路径不同，默认值只对 dev198 成立），写入失败而脚本
# 仍 exit 0 —— 停机看起来一切正常，实际无从判断 drain 是否执行过。
mkdir -p "$(dirname "$LOG")" 2>/dev/null || true
log() {
  # date -Is 是 GNU 专有，BSD/macOS 会报 invalid argument。生产两站都是 Linux，
  # 但这脚本会被人在 Air 上试跑，用显式格式两边都对。
  local ts
  ts="$(date +%Y-%m-%dT%H:%M:%S%z)"
  # 重定向失败是 shell 报的错，不受命令级 2>/dev/null 管辖，必须把重定向
  # 本身包进被抑制的复合命令里，否则每行日志都会多吐一条噪声。
  { printf '[%s] drain: %s\n' "$ts" "$*" >> "$LOG"; } 2>/dev/null ||
    printf '[%s] drain(日志写入失败,转 stderr): %s\n' "$ts" "$*" >&2
}

elapsed=0
log "开始 drain，上限 ${MAX_WAIT}s"
while [ "$elapsed" -lt "$MAX_WAIT" ]; do
  busy="$(curl -s --max-time 5 "$HEALTH" 2>/dev/null | python3 "$PROBE" 2>/dev/null)"

  if [ -z "$busy" ] || [ "$busy" = "unreachable" ]; then
    log "healthz 不可达或探针失败（busy='${busy}'），放行"
    exit 0
  fi
  if [ "$busy" -eq 0 ] 2>/dev/null; then
    log "在途归零（耗时 ${elapsed}s），安全停机"
    exit 0
  fi
  log "仍有 ${busy} 项在途，已等待 ${elapsed}s"
  sleep "$INTERVAL"
  elapsed=$((elapsed + INTERVAL))
done

log "⚠️ 等待超时（${MAX_WAIT}s）仍有在途，放行停机 —— 本次可能产生孤儿"
exit 0
