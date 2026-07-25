#!/usr/bin/env bash
# H 平台开通事件记录器 —— 常驻 tail，把关键事件追加到一个小日志文件。
#
# 用途：等某人（如 Ryan）扫码时不用有人盯着；事后 cat 一眼就知道
# 「几点扫的码 / 派到哪个 uid / 姓名部门识别到没有 / 有没有报错」。
#
#   启动  ~/feishu-grok-bridge/scripts/h-onboard-watch.sh start
#   状态  ~/feishu-grok-bridge/scripts/h-onboard-watch.sh status
#   看日志 ~/feishu-grok-bridge/scripts/h-onboard-watch.sh log
#   停止  ~/feishu-grok-bridge/scripts/h-onboard-watch.sh stop
#
# 为什么用 PID 文件而不是 pgrep -f：pgrep -f 会匹配到**发起命令的那条命令行
# 自己**（ssh/bash -c 的 cmdline 里含脚本路径），导致「已在跑」的假阳性 —— 本
# 脚本第一版就栽在这，明明没起来却报已在跑（同族坑见记忆 ssh_pkill_suicide）。
set -u

ROOT="${HOME}/feishu-grok-bridge"
OUT="${ROOT}/logs/onboard-events.log"
PIDFILE="${ROOT}/logs/onboard-watch.pid"
UNIT="feishu-grok-bridge"

# 关注的事件：新用户上线 / 身份识别 / 权限卡片 / 热加载 / 崩溃 / 拒绝
PATTERN='auto-provision|identity resolved|union id|permission card|hot-reload|user-sync users.json updated|credential loaded|handler crash|deny openId|sendActionCard fallback|register flow'

alive() { [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE" 2>/dev/null)" 2>/dev/null; }

run_loop() {
  mkdir -p "$(dirname "$OUT")"
  echo $$ >"$PIDFILE"
  printf '[%s] ── watcher started (pid %s) ──\n' "$(date '+%F %T')" "$$" >>"$OUT"
  # stdbuf 保证 grep 逐行吐出；journalctl -f 会一直跑到被 kill
  journalctl --user -u "$UNIT" -f -n 0 --no-pager 2>/dev/null |
    grep -E --line-buffered "$PATTERN" |
    while IFS= read -r line; do
      # 去掉 journald 前缀噪音，只留「本地时间 + 正文」
      printf '[%s] %s\n' "$(date '+%F %T')" "${line#*node\[*\]: }" >>"$OUT"
    done
}

case "${1:-start}" in
  start)
    if alive; then echo "已在跑 pid=$(cat "$PIDFILE")"; exit 0; fi
    rm -f "$PIDFILE"
    setsid nohup "$0" __run >/dev/null 2>&1 </dev/null &
    for _ in 1 2 3 4 5; do sleep 1; alive && break; done
    if alive; then echo "已启动 pid=$(cat "$PIDFILE")  日志 $OUT"; else echo "启动失败"; exit 1; fi
    ;;
  __run) run_loop ;;
  status)
    if alive; then
      echo "运行中 pid=$(cat "$PIDFILE")  事件数=$(grep -c . "$OUT" 2>/dev/null || echo 0)"
    else
      echo "未运行"; exit 1
    fi
    ;;
  log) tail -n "${2:-40}" "$OUT" 2>/dev/null || echo "(暂无日志)" ;;
  stop)
    if alive; then kill "$(cat "$PIDFILE")" && rm -f "$PIDFILE" && echo 已停止; else echo "未运行"; fi
    ;;
  *) echo "用法: $0 {start|stop|status|log [行数]}"; exit 2 ;;
esac
