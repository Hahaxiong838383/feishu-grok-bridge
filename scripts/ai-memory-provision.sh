#!/usr/bin/env bash
# H 平台 · 为单个用户开一个独立的 ai-memory 实例（幂等）。
#
# 为什么每用户一实例（2026-07-25 阶段 0 门控实测）：
#   ai-memory 的多用户是**归属标注**不是隔离边界 —— 实测新建用户的 token 能
#   `GET /api/v1/projects` 拿到全部 project、能 search 到 owner 的私有内容。
#   所以隔离必须落到进程 + data-dir 层面。
#
# 隔离要点：
#   data-dir 放 /srv/h-platform/memory/<uid>/ —— **在 bwrap 沙箱挂载之外**，
#   用户 agent 只能经 MCP 访问自己的记忆，碰不到 SQLite 与 token 文件本身。
#   （沙箱挂的是 /srv/h-platform/users/<uid>，两者刻意分开。）
#
# 用法： ai-memory-provision.sh <uid>          幂等，可重复跑
#        ai-memory-provision.sh <uid> --print  只输出 port/token 路径，不改动
set -euo pipefail

UID_ARG="${1:-}"
MODE="${2:-}"
[ -n "$UID_ARG" ] || { echo "用法: $0 <uid> [--print]" >&2; exit 2; }
echo "$UID_ARG" | grep -qE '^[A-Za-z0-9_.-]{1,64}$' || { echo "uid 不合法: $UID_ARG" >&2; exit 2; }

BIN="$HOME/.local/bin/ai-memory"
ROOT=/srv/h-platform/memory
DIR="$ROOT/$UID_ARG"
CFG="$DIR/config.toml"
TOKEN_FILE="$DIR/auth.token"
PORTS="$ROOT/ports.json"
UNIT="h-memory@$UID_ARG"

PORT_BASE=49400
PORT_MAX=49499

# ── 端口分配：注册表持久化，同一 uid 永远拿同一个端口 ────────────────
alloc_port() {
  mkdir -p "$ROOT"
  [ -f "$PORTS" ] || echo '{}' > "$PORTS"
  python3 - "$PORTS" "$UID_ARG" "$PORT_BASE" "$PORT_MAX" <<'PY'
import json,sys
f,uid,base,mx=sys.argv[1],sys.argv[2],int(sys.argv[3]),int(sys.argv[4])
d=json.load(open(f))
if uid in d:
    print(d[uid]); raise SystemExit
used=set(d.values())
for p in range(base,mx+1):
    if p not in used:
        d[uid]=p
        json.dump(d,open(f,'w'),indent=1,sort_keys=True)
        print(p); raise SystemExit
raise SystemExit("端口池耗尽")
PY
}

PORT=$(alloc_port)

if [ "$MODE" = "--print" ]; then
  echo "port=$PORT"
  echo "token_file=$TOKEN_FILE"
  echo "data_dir=$DIR"
  exit 0
fi

mkdir -p "$DIR"
chmod 700 "$DIR"

# ── token：只生成一次 ───────────────────────────────────────────────
if [ ! -s "$TOKEN_FILE" ]; then
  "$BIN" generate-auth-token 2>/dev/null | tr -d '\n' > "$TOKEN_FILE"
  chmod 600 "$TOKEN_FILE"
  echo "  token 已生成（仅此一次）"
fi

# ── 配置：只写一次，之后人工可改不被覆盖 ────────────────────────────
if [ ! -f "$CFG" ]; then
  cat > "$CFG" <<EOF
# H 平台 · 用户 $UID_ARG 的独立 ai-memory 实例（由 ai-memory-provision.sh 生成）
bind = "127.0.0.1:$PORT"
allowed_hosts = ["localhost", "127.0.0.1", "::1"]
log_level = "info"

# 检索：本机 ollama 向量（实测热调用 114ms，比火山 doubao 快 2.5 倍且不计费）
# ⚠️ dim 必须与模型一致；换模型要重跑 ai-memory embed 全量重算
embedding_provider = "openai"
embedding_model = "qwen3-embedding:0.6b"
embedding_dim = 1024
embedding_base_url = "http://127.0.0.1:11434/v1"

# 巩固用 LLM：走 owner 那套主备代理（Studio ollama 主 → 火山方舟备）
llm_provider = "openai-compat"
llm_model = "proxy"
llm_base_url = "http://127.0.0.1:18241/v1"

[decay]
lambda = 0.02
sigma = 0.6
mu = 0.04
salience_default = 1.0
cold_threshold = 0.20
hard_delete_after_days = 180

[auto_improve]
require_approval = false
min_observations = 8
min_session_duration_secs = 120

[auto_improve.scheduler]
enabled = true
interval_secs = 3600
max_sessions_per_tick = 1
min_session_age_secs = 600
EOF
  chmod 600 "$CFG"
  echo "  配置已写入"
fi

# ── 初始化数据目录（幂等；init 会补上 token_pepper）────────────────
if [ ! -f "$DIR/db/memory.sqlite" ]; then
  AI_MEMORY_AUTH_TOKEN="$(cat "$TOKEN_FILE")" \
    "$BIN" --data-dir "$DIR" --config "$CFG" init 2>&1 | grep -v INFO | tail -2 || true
fi

# ── systemd 模板单元 ───────────────────────────────────────────────
TPL="$HOME/.config/systemd/user/h-memory@.service"
if [ ! -f "$TPL" ]; then
  mkdir -p "$(dirname "$TPL")"
  cat > "$TPL" <<'EOF'
[Unit]
Description=H platform per-user ai-memory instance (%i)
After=network.target
# 向量与巩固依赖本机 ollama；起不来时 ai-memory 会退化为 FTS-only，不阻塞启动

[Service]
Type=simple
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
Environment=AI_MEMORY_DATA_DIR=/srv/h-platform/memory/%i
# ai-memory 强制要求这两个非空，即使 provider 是本机 ollama（ollama 不校验 key）。
# 真正的上游凭据在 LLM 代理 :18241 自己的 env 里，不经过这里。
Environment=OPENAI_API_KEY=ollama-local
Environment=LLM_API_KEY=proxy-local
# token 从文件读入环境（文件 600，在沙箱挂载之外）
ExecStartPre=/bin/sh -c 'test -s /srv/h-platform/memory/%i/auth.token'
ExecStart=/bin/sh -c 'AI_MEMORY_AUTH_TOKEN="$(cat /srv/h-platform/memory/%i/auth.token)" exec %h/.local/bin/ai-memory --data-dir /srv/h-platform/memory/%i --config /srv/h-platform/memory/%i/config.toml serve --transport http --enable-web'
Restart=on-failure
RestartSec=5s
NoNewPrivileges=true
PrivateTmp=true
MemoryMax=300M

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  echo "  模板单元已安装 h-memory@.service"
fi

systemctl --user enable --now "$UNIT" >/dev/null 2>&1 || systemctl --user restart "$UNIT" >/dev/null 2>&1 || true

# ── 验活 ───────────────────────────────────────────────────────────
for i in 1 2 3 4 5 6 7 8; do
  sleep 1
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $(cat "$TOKEN_FILE")" \
    "http://127.0.0.1:$PORT/api/v1/projects" 2>/dev/null || echo 000)
  [ "$code" = "200" ] && break
done

if [ "${code:-000}" = "200" ]; then
  echo "✓ uid=$UID_ARG  port=$PORT  实例就绪（/api/v1/projects 200）"
else
  echo "✗ uid=$UID_ARG  port=$PORT  未就绪（最后 HTTP ${code:-000}）"
  systemctl --user status "$UNIT" --no-pager -n 8 2>&1 | tail -8
  exit 1
fi
