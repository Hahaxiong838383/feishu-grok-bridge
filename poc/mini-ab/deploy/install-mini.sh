#!/bin/sh
set -eu

PROJECT_ROOT=${PROJECT_ROOT:-"$HOME/local/h-platform-mini-ab"}
RUNTIME_ROOT=${H_AB_RUNTIME_ROOT:-"$PROJECT_ROOT/poc/mini-ab/.runtime"}
LABEL=com.hplatform.mini-ab
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_VALUE=$(id -u)

if [ ! -f "$PROJECT_ROOT/poc/mini-ab/supervisor.mjs" ]; then
  echo "missing Mini AB project at $PROJECT_ROOT" >&2
  exit 1
fi

NODE_BIN=${NODE_BIN:-$(command -v node || true)}
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  echo "node executable not found; set NODE_BIN" >&2
  exit 1
fi

SQLITE_PLIST_ARG=
if ! "$NODE_BIN" -e 'import("node:sqlite")' >/dev/null 2>&1; then
  if "$NODE_BIN" --experimental-sqlite -e 'import("node:sqlite")' >/dev/null 2>&1; then
    SQLITE_PLIST_ARG='    <string>--experimental-sqlite</string>'
  else
    echo "this Node runtime does not provide node:sqlite" >&2
    exit 1
  fi
fi

mkdir -p "$HOME/Library/LaunchAgents" "$RUNTIME_ROOT/logs"
chmod 700 "$RUNTIME_ROOT" "$RUNTIME_ROOT/logs"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
$SQLITE_PLIST_ARG
    <string>$PROJECT_ROOT/poc/mini-ab/supervisor.mjs</string>
  </array>
  <key>WorkingDirectory</key><string>$PROJECT_ROOT</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>H_AB_RUNTIME_ROOT</key><string>$RUNTIME_ROOT</string>
    <key>H_AB_CANARY_PERCENT</key><string>0</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$RUNTIME_ROOT/logs/supervisor.out.log</string>
  <key>StandardErrorPath</key><string>$RUNTIME_ROOT/logs/supervisor.err.log</string>
</dict>
</plist>
EOF

plutil -lint "$PLIST"
launchctl bootout "gui/$UID_VALUE/$LABEL" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$UID_VALUE" "$PLIST"
launchctl enable "gui/$UID_VALUE/$LABEL"
launchctl kickstart -k "gui/$UID_VALUE/$LABEL"

for attempt in $(seq 1 60); do
  if "$NODE_BIN" "$PROJECT_ROOT/poc/mini-ab/status.mjs" >/dev/null 2>&1; then
    echo "Mini AB POC ready: http://127.0.0.1:18115/healthz"
    exit 0
  fi
  sleep 0.2
done

echo "Mini AB POC failed to become healthy" >&2
tail -80 "$RUNTIME_ROOT/logs/supervisor.err.log" >&2 || true
exit 1
