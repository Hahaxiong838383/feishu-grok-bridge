#!/bin/sh
set -eu

INSTANCE=${H_B2_LIMA_INSTANCE:-h-b2}
LIMACTL=${LIMACTL:-/opt/homebrew/bin/limactl}
SOURCE_ROOT=${PROJECT_ROOT:-"$HOME/local/h-platform-mini-bot"}
HOST_ROOT=${H_B2_HOST_ROOT:-"$HOME/local/h-mini-b2-host"}
LAUNCH_DIR="$HOME/Library/LaunchAgents"
UID_VALUE=$(id -u)
START_LABEL=com.hplatform.mini-b2-lima
HEALTH_LABEL=com.hplatform.mini-b2-health

[ "$(uname -s)" = Darwin ] || { echo "run on Mini macOS" >&2; exit 2; }
[ -x "$LIMACTL" ] || { echo "limactl missing" >&2; exit 1; }
[ -x "$SOURCE_ROOT/deploy/lima/mini-b2-health-forward.sh" ] || { echo "health forwarder missing" >&2; exit 1; }

mkdir -p "$HOST_ROOT" "$LAUNCH_DIR" "$HOST_ROOT/logs"
chmod 700 "$HOST_ROOT" "$HOST_ROOT/logs"
cp "$SOURCE_ROOT/deploy/lima/mini-b2-health-forward.sh" "$HOST_ROOT/mini-b2-health-forward.sh"
chmod 755 "$HOST_ROOT/mini-b2-health-forward.sh"

cat > "$LAUNCH_DIR/$START_LABEL.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$START_LABEL</string>
<key>ProgramArguments</key><array><string>$LIMACTL</string><string>start</string><string>$INSTANCE</string></array>
<key>RunAtLoad</key><true/>
<key>ProcessType</key><string>Background</string>
<key>StandardOutPath</key><string>$HOST_ROOT/logs/lima.out.log</string>
<key>StandardErrorPath</key><string>$HOST_ROOT/logs/lima.err.log</string>
</dict></plist>
EOF

cat > "$LAUNCH_DIR/$HEALTH_LABEL.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$HEALTH_LABEL</string>
<key>ProgramArguments</key><array><string>$HOST_ROOT/mini-b2-health-forward.sh</string></array>
<key>EnvironmentVariables</key><dict><key>H_B2_LIMA_INSTANCE</key><string>$INSTANCE</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>5</integer>
<key>ProcessType</key><string>Background</string>
<key>StandardOutPath</key><string>$HOST_ROOT/logs/health.out.log</string>
<key>StandardErrorPath</key><string>$HOST_ROOT/logs/health.err.log</string>
</dict></plist>
EOF

plutil -lint "$LAUNCH_DIR/$START_LABEL.plist" >/dev/null
plutil -lint "$LAUNCH_DIR/$HEALTH_LABEL.plist" >/dev/null
launchctl bootout "gui/$UID_VALUE/$START_LABEL" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$UID_VALUE" "$LAUNCH_DIR/$START_LABEL.plist"
launchctl enable "gui/$UID_VALUE/$START_LABEL"
launchctl bootout "gui/$UID_VALUE/$HEALTH_LABEL" >/dev/null 2>&1 || true
launchctl disable "gui/$UID_VALUE/$HEALTH_LABEL"
echo "Mini B2 host services installed; health tunnel remains disabled"
