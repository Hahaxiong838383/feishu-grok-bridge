#!/bin/sh
# H 平台 · macOS Mini 每用户独立 ai-memory 实例（幂等）。
# 数据、token、端口和 LaunchAgent 均按 uid 隔离；token 不进入 plist 或命令行。
set -eu

UID_ARG=${1:-}
MODE=${2:-}
case "$UID_ARG" in
  ''|*[!A-Za-z0-9_.-]*) echo "用法: $0 <uid> [--print]" >&2; exit 2 ;;
esac
[ ${#UID_ARG} -le 64 ] || { echo "uid 不合法" >&2; exit 2; }
[ "$(uname -s)" = Darwin ] || { echo "本脚本只支持 macOS" >&2; exit 2; }

BIN=${H_AI_MEMORY_BIN:-"$HOME/.local/bin/ai-memory"}
ROOT=${H_MEMORY_ROOT:-"$HOME/local/h-platform-mini-bot/memory"}
case "$ROOT" in
  "$HOME"/*) ;;
  *) echo "H_MEMORY_ROOT 必须位于当前用户 HOME 下" >&2; exit 2 ;;
esac
[ -x "$BIN" ] || { echo "ai-memory 不存在或不可执行: $BIN" >&2; exit 1; }

DIR="$ROOT/$UID_ARG"
CFG="$DIR/config.mini.toml"
TOKEN_FILE="$DIR/auth.token"
PORTS="$ROOT/ports.json"
LOCK="$ROOT/.ports.lock"
LABEL="com.hplatform.memory.$UID_ARG"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_DIR="$DIR/logs"
PORT_BASE=${H_MEMORY_PORT_BASE:-49500}
PORT_MAX=${H_MEMORY_PORT_MAX:-49599}

mkdir -p "$ROOT" "$DIR" "$LOG_DIR" "$HOME/Library/LaunchAgents"
chmod 700 "$ROOT" "$DIR" "$LOG_DIR"
[ -f "$PORTS" ] || printf '{}\n' > "$PORTS"
chmod 600 "$PORTS"

lock_ports() {
  i=0
  while ! mkdir "$LOCK" 2>/dev/null; do
    i=$((i + 1))
    [ "$i" -lt 100 ] || { echo "端口注册表锁超时" >&2; exit 1; }
    sleep 0.05
  done
  trap 'rmdir "$LOCK" 2>/dev/null || true' EXIT INT TERM
}

lock_ports
PORT=$(python3 - "$PORTS" "$UID_ARG" "$PORT_BASE" "$PORT_MAX" <<'PY'
import json, os, socket, sys, tempfile
file_name, uid, base, maximum = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
try:
    data = json.load(open(file_name))
except Exception:
    data = {}
if uid in data:
    print(int(data[uid]))
    raise SystemExit
used = {int(value) for value in data.values()}
for port in range(base, maximum + 1):
    if port in used:
        continue
    sock = socket.socket()
    sock.settimeout(0.05)
    try:
        occupied = sock.connect_ex(('127.0.0.1', port)) == 0
    finally:
        sock.close()
    if occupied:
        continue
    data[uid] = port
    directory = os.path.dirname(file_name)
    fd, temp_name = tempfile.mkstemp(prefix='.ports.', dir=directory, text=True)
    try:
        with os.fdopen(fd, 'w') as handle:
            json.dump(data, handle, indent=2, sort_keys=True)
            handle.write('\n')
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temp_name, 0o600)
        os.replace(temp_name, file_name)
    finally:
        if os.path.exists(temp_name):
            os.unlink(temp_name)
    print(port)
    raise SystemExit
raise SystemExit('端口池耗尽')
PY
)
rmdir "$LOCK"
trap - EXIT INT TERM

if [ "$MODE" = "--print" ]; then
  echo "port=$PORT"
  echo "token_file=$TOKEN_FILE"
  echo "data_dir=$DIR"
  exit 0
fi

if [ ! -s "$TOKEN_FILE" ]; then
  umask 077
  "$BIN" generate-auth-token 2>/dev/null | tr -d '\n' > "$TOKEN_FILE"
fi
chmod 600 "$TOKEN_FILE"

TMP_CFG="$CFG.tmp.$$"
cat > "$TMP_CFG" <<EOF
# H 平台 · Mini 用户 $UID_ARG 的独立 ai-memory 配置（平台托管）
bind = "127.0.0.1:$PORT"
allowed_hosts = ["localhost", "127.0.0.1", "::1"]
log_level = "info"

embedding_provider = "openai"
embedding_model = "${H_MEMORY_EMBED_MODEL:-qwen3-embedding:0.6b}"
embedding_dim = ${H_MEMORY_EMBED_DIM:-1024}
embedding_base_url = "${H_MEMORY_EMBED_BASE_URL:-http://127.0.0.1:11434/v1}"

llm_provider = "openai-compat"
llm_model = "${H_MEMORY_LLM_MODEL:-qwen3:4b}"
llm_base_url = "${H_MEMORY_LLM_URL:-http://127.0.0.1:11434/v1}"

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
chmod 600 "$TMP_CFG"
CFG_CHANGED=0
if [ ! -f "$CFG" ] || ! cmp -s "$TMP_CFG" "$CFG"; then
  mv "$TMP_CFG" "$CFG"
  CFG_CHANGED=1
else
  rm -f "$TMP_CFG"
fi

if [ ! -f "$DIR/db/memory.sqlite" ]; then
  AI_MEMORY_AUTH_TOKEN="$(cat "$TOKEN_FILE")" \
  OPENAI_API_KEY=ollama-local LLM_API_KEY=ollama-local \
    "$BIN" --data-dir "$DIR" --config "$CFG" init >/dev/null
fi

PLIST_CHANGED=$(python3 - "$PLIST" "$LABEL" "$BIN" "$DIR" "$CFG" "$TOKEN_FILE" "$LOG_DIR" <<'PY'
import os, plistlib, shlex, sys, tempfile
plist_file, label, binary, data_dir, config, token, logs = sys.argv[1:]
command = (
    f'AI_MEMORY_AUTH_TOKEN="$(cat {shlex.quote(token)})" '
    f'exec {shlex.quote(binary)} --data-dir {shlex.quote(data_dir)} '
    f'--config {shlex.quote(config)} serve --transport http --enable-web'
)
payload = {
    'Label': label,
    'ProgramArguments': ['/bin/sh', '-c', command],
    'WorkingDirectory': data_dir,
    'EnvironmentVariables': {
        'PATH': f"{os.path.expanduser('~')}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
        'AI_MEMORY_DATA_DIR': data_dir,
        'OPENAI_API_KEY': 'ollama-local',
        'LLM_API_KEY': 'ollama-local',
    },
    'RunAtLoad': True,
    'KeepAlive': True,
    'ProcessType': 'Background',
    'ThrottleInterval': 5,
    'StandardOutPath': os.path.join(logs, 'ai-memory.out.log'),
    'StandardErrorPath': os.path.join(logs, 'ai-memory.err.log'),
}
body = plistlib.dumps(payload, fmt=plistlib.FMT_XML, sort_keys=True)
old = open(plist_file, 'rb').read() if os.path.exists(plist_file) else None
if old == body:
    print(0)
    raise SystemExit
directory = os.path.dirname(plist_file)
fd, temp_name = tempfile.mkstemp(prefix='.memory-plist.', dir=directory)
try:
    with os.fdopen(fd, 'wb') as handle:
        handle.write(body)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temp_name, plist_file)
finally:
    if os.path.exists(temp_name):
        os.unlink(temp_name)
print(1)
PY
)
plutil -lint "$PLIST" >/dev/null

TARGET="gui/$(id -u)/$LABEL"
bootstrap_job() {
  error_file="$LOG_DIR/launchctl-bootstrap.log"
  i=0
  while [ "$i" -lt 20 ]; do
    i=$((i + 1))
    if launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>"$error_file"; then
      rm -f "$error_file"
      return 0
    fi
    sleep 0.25
  done
  cat "$error_file" >&2 2>/dev/null || true
  echo "ai-memory launchd bootstrap failed: $LABEL" >&2
  exit 1
}

launchctl enable "$TARGET"
if launchctl print "$TARGET" >/dev/null 2>&1; then
  if [ "$CFG_CHANGED" = 1 ] || [ "$PLIST_CHANGED" = 1 ]; then
    launchctl kickstart -k "$TARGET"
  else
    launchctl kickstart "$TARGET"
  fi
else
  bootstrap_job
  launchctl kickstart -k "$TARGET"
fi

code=000
i=0
while [ "$i" -lt 20 ]; do
  i=$((i + 1))
  code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 2 \
    -H "Authorization: Bearer $(cat "$TOKEN_FILE")" \
    "http://127.0.0.1:$PORT/api/v1/projects" 2>/dev/null || echo 000)
  [ "$code" = 200 ] && break
  sleep 0.5
done

if [ "$code" = 200 ]; then
  echo "✓ uid=$UID_ARG port=$PORT 实例就绪（/api/v1/projects 200）"
else
  echo "✗ uid=$UID_ARG port=$PORT 未就绪（HTTP $code）" >&2
  tail -20 "$LOG_DIR/ai-memory.err.log" >&2 2>/dev/null || true
  exit 1
fi
