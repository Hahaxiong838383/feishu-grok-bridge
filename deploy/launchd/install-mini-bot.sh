#!/bin/sh
set -eu

PROJECT_ROOT=${PROJECT_ROOT:-"$HOME/local/h-platform-mini-bot"}
ENV_FILE=${H_ENV_FILE:-"$PROJECT_ROOT/.env"}
MODE=${1:-}
NODE_RESOLVER=${H_B2_NODE_RESOLVER:-"$PROJECT_ROOT/deploy/lima/resolve-node-bin.sh"}
BRIDGE_LABEL=com.hplatform.mini-bot.bridge
RUNNER_LABEL=com.hplatform.mini-bot.runner
LAUNCH_DIR="$HOME/Library/LaunchAgents"
LOG_DIR="$PROJECT_ROOT/workspace/.logs"
UID_VALUE=$(id -u)

fail() {
  echo "Mini Bot install failed: $*" >&2
  exit 1
}

env_value() {
  key=$1
  sed -n "s/^${key}=//p" "$ENV_FILE" | tail -1 | tr -d "'\""
}

case "$MODE" in ''|--check-only) ;; *) fail "usage: $0 [--check-only]" ;; esac
[ -f "$NODE_RESOLVER" ] && [ -x "$NODE_RESOLVER" ] \
  || fail "missing node resolver: $NODE_RESOLVER"
NODE_BIN=$(H_B2_NODE_BIN="${H_B2_NODE_BIN:-${NODE_BIN:-}}" "$NODE_RESOLVER") \
  || fail "node resolution failed"
[ -f "$NODE_BIN" ] && [ -x "$NODE_BIN" ] \
  || fail "node executable not found; set H_B2_NODE_BIN"
command -v plutil >/dev/null 2>&1 || fail "plutil unavailable"
command -v launchctl >/dev/null 2>&1 || fail "launchctl unavailable"
command -v curl >/dev/null 2>&1 || fail "curl unavailable"
[ -f "$PROJECT_ROOT/bridge.mjs" ] || fail "missing bridge.mjs at PROJECT_ROOT"
[ -f "$PROJECT_ROOT/runner-worker.mjs" ] || fail "missing runner-worker.mjs at PROJECT_ROOT"
[ -f "$PROJECT_ROOT/scripts/run-entry-with-env.mjs" ] || fail "missing env-first entry loader"
[ -f "$PROJECT_ROOT/scripts/write-deploy-meta.mjs" ] || fail "missing deploy metadata writer"
[ -f "$PROJECT_ROOT/node_modules/@larksuiteoapi/node-sdk/package.json" ] || fail "dependencies missing; run npm ci in PROJECT_ROOT"
[ -f "$ENV_FILE" ] || fail "missing 0600 .env"
[ "$(stat -f '%Lp' "$ENV_FILE")" = "600" ] || fail ".env must be mode 0600"
[ "$(env_value H_EXECUTION_SITE)" = "mini" ] || fail "H_EXECUTION_SITE must be mini"
[ "$(env_value H_APP_PLACEMENT_ENFORCE)" = "1" ] || fail "H_APP_PLACEMENT_ENFORCE must be 1"
[ "$(env_value H_USER_SANDBOX_MODE)" = "native" ] || fail "H_USER_SANDBOX_MODE must be native for this macOS POC"
[ "$(env_value H_OWNER_EXECUTION_SITE)" = "dev198" ] || fail "owner must remain fixed on dev198"

if [ "$(env_value H_USER_MEMORY)" != "0" ]; then
  MEMORY_BIN=$(env_value H_AI_MEMORY_BIN)
  MEMORY_BIN=${MEMORY_BIN:-"$HOME/.local/bin/ai-memory"}
  [ -f "$MEMORY_BIN" ] && [ -x "$MEMORY_BIN" ] \
    || fail "H_USER_MEMORY requires executable ai-memory at $MEMORY_BIN"
  [ -x "$PROJECT_ROOT/scripts/ai-memory-provision-macos.sh" ] || fail "missing macOS ai-memory provisioner"
  MEMORY_ROOT=$(env_value H_MEMORY_ROOT)
  [ -n "$MEMORY_ROOT" ] || fail "H_USER_MEMORY requires H_MEMORY_ROOT"
  case "$MEMORY_ROOT" in
    "$HOME"/*) ;;
    *) fail "H_MEMORY_ROOT must stay under the Mini user HOME" ;;
  esac
fi

if [ "$MODE" = "--check-only" ]; then
  [ -f "$PROJECT_ROOT/.deploy-meta.json" ] || fail "missing deploy metadata for check-only"
  "$NODE_BIN" "$PROJECT_ROOT/scripts/write-deploy-meta.mjs" --root "$PROJECT_ROOT" --check >/dev/null
  printf 'install-preflight=ready node=%s\n' "$NODE_BIN"
  exit 0
fi

if [ -n "${H_DEPLOY_COMMIT:-}" ]; then
  set -- "$NODE_BIN" "$PROJECT_ROOT/scripts/write-deploy-meta.mjs" \
    --root "$PROJECT_ROOT" \
    --commit "$H_DEPLOY_COMMIT" \
    --branch "${H_DEPLOY_BRANCH:-unknown}" \
    --source-host "${H_DEPLOY_SOURCE_HOST:-$(hostname -s)}"
  [ "${H_DEPLOY_DIRTY:-0}" = "1" ] && set -- "$@" --dirty
  "$@" >/dev/null
elif [ -f "$PROJECT_ROOT/.deploy-meta.json" ]; then
  "$NODE_BIN" "$PROJECT_ROOT/scripts/write-deploy-meta.mjs" --root "$PROJECT_ROOT" --check >/dev/null
elif git -C "$PROJECT_ROOT" rev-parse HEAD >/dev/null 2>&1; then
  "$NODE_BIN" "$PROJECT_ROOT/scripts/write-deploy-meta.mjs" \
    --root "$PROJECT_ROOT" \
    --commit "$(git -C "$PROJECT_ROOT" rev-parse HEAD)" \
    --branch "$(git -C "$PROJECT_ROOT" branch --show-current)" \
    --source-host "$(hostname -s)" >/dev/null
else
  fail "missing deploy metadata; set H_DEPLOY_COMMIT/H_DEPLOY_BRANCH/H_DEPLOY_SOURCE_HOST"
fi

HEALTH_PORT=$(env_value HEALTH_PORT)
HEALTH_PORT=${HEALTH_PORT:-18775}
RUNNER_SOCKET=$(env_value H_RUNNER_WORKER_SOCKET)
RUNNER_SOCKET=${RUNNER_SOCKET:-"$PROJECT_ROOT/workspace/.runner-worker/worker.sock"}

mkdir -p "$LAUNCH_DIR" "$LOG_DIR" "$(dirname "$RUNNER_SOCKET")"
chmod 700 "$LOG_DIR" "$(dirname "$RUNNER_SOCKET")"

write_plist() {
  label=$1
  entry=$2
  out=$3
  err=$4
  plist="$LAUNCH_DIR/$label.plist"
  candidate="$plist.tmp.$$"
  cat > "$candidate" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$PROJECT_ROOT/scripts/run-entry-with-env.mjs</string>
    <string>$PROJECT_ROOT/$entry</string>
  </array>
  <key>WorkingDirectory</key><string>$PROJECT_ROOT</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$HOME/.grok/bin:$(dirname "$NODE_BIN"):$HOME/.local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>$LOG_DIR/$out</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/$err</string>
</dict>
</plist>
PLIST
  if ! plutil -lint "$candidate" >/dev/null; then
    rm -f "$candidate"
    fail "generated plist is invalid: $label"
  fi
  mv "$candidate" "$plist"
}

write_plist "$RUNNER_LABEL" runner-worker.mjs runner.out.log runner.err.log
write_plist "$BRIDGE_LABEL" bridge.mjs bridge.out.log bridge.err.log

wait_unloaded() {
  label=$1
  for attempt in $(seq 1 40); do
    if ! launchctl print "gui/$UID_VALUE/$label" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.25
  done
  fail "launchd job did not unload: $label"
}

bootstrap_job() {
  label=$1
  plist=$2
  error_file="$LOG_DIR/launchctl-bootstrap-$label.log"
  for attempt in $(seq 1 20); do
    if launchctl bootstrap "gui/$UID_VALUE" "$plist" 2>"$error_file"; then
      rm -f "$error_file"
      return 0
    fi
    sleep 0.25
  done
  cat "$error_file" >&2 || true
  fail "launchd bootstrap failed: $label"
}

for label in "$BRIDGE_LABEL" "$RUNNER_LABEL"; do
  launchctl bootout "gui/$UID_VALUE/$label" >/dev/null 2>&1 || true
  wait_unloaded "$label"
done
launchctl enable "gui/$UID_VALUE/$RUNNER_LABEL"
bootstrap_job "$RUNNER_LABEL" "$LAUNCH_DIR/$RUNNER_LABEL.plist"
launchctl kickstart -k "gui/$UID_VALUE/$RUNNER_LABEL"

for attempt in $(seq 1 40); do
  [ -S "$RUNNER_SOCKET" ] && break
  sleep 0.25
done
[ -S "$RUNNER_SOCKET" ] || fail "runner worker socket not ready"

launchctl enable "gui/$UID_VALUE/$BRIDGE_LABEL"
bootstrap_job "$BRIDGE_LABEL" "$LAUNCH_DIR/$BRIDGE_LABEL.plist"
launchctl kickstart -k "gui/$UID_VALUE/$BRIDGE_LABEL"

for attempt in $(seq 1 80); do
  if curl -fsS "http://127.0.0.1:$HEALTH_PORT/healthz" >/dev/null 2>&1; then
    echo "Mini Bot ready on local health port $HEALTH_PORT"
    exit 0
  fi
  sleep 0.25
done

echo "Mini Bot failed to become healthy" >&2
tail -80 "$LOG_DIR/runner.err.log" >&2 || true
tail -80 "$LOG_DIR/bridge.err.log" >&2 || true
exit 1
