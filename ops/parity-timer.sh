#!/bin/sh
# 全租户能力对等巡检定时入口（2026-07-30 立）。
# 落后即写日志 + 置状态文件，供 healthz/人工查看；只读，绝不改动生产。
set -u
export PATH=/home/chuan/.local/node/bin:$PATH
cd /home/chuan/feishu-grok-bridge || exit 0
set -a; . ./.env; set +a
OUT=/srv/h-platform/audit/tenant-parity.json
LOG=/srv/h-platform/audit/tenant-parity.log
mkdir -p /srv/h-platform/audit 2>/dev/null || true
if node ops/tenant-parity-audit.mjs --json > "$OUT.tmp" 2>>"$LOG"; then
  mv "$OUT.tmp" "$OUT"
  printf '%s\tparity=ok\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$LOG"
else
  mv "$OUT.tmp" "$OUT" 2>/dev/null || true
  N=$(node -e 'try{const d=require("/srv/h-platform/audit/tenant-parity.json");console.log((d.platformLags||[]).length+(d.users||[]).filter(u=>u.lags.length).length)}catch(e){console.log("?")}' 2>/dev/null)
  printf '%s\tparity=LAG items=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$N" >> "$LOG"
fi
