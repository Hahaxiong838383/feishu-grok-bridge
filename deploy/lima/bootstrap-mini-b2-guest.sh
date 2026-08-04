#!/usr/bin/env bash
set -euo pipefail

GROK_VERSION=${GROK_VERSION:-0.2.118}
LARK_CLI_VERSION=${LARK_CLI_VERSION:-1.0.71}
APP_ROOT=${H_B2_APP_ROOT:-/opt/h-platform/app}
STATE_ROOT=${H_B2_STATE_ROOT:-/srv/h-platform}
PROXY=${H_B2_PROXY:-http://host.lima.internal:10808}

fail() { echo "Mini B2 guest bootstrap failed: $*" >&2; exit 1; }

[ "$(uname -s)" = Linux ] || fail "Linux guest required"
case "$(uname -m)" in aarch64|arm64) ;; *) fail "ARM64 guest required" ;; esac
sudo -n true >/dev/null 2>&1 || fail "passwordless sudo required"

sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
  bubblewrap ca-certificates curl jq nodejs npm rsync socat >/dev/null

node_major=$(node -p 'Number(process.versions.node.split(".")[0])')
[ "$node_major" -ge 20 ] || fail "Node >=20 required"
bwrap --version | grep -q 'bubblewrap' || fail "bubblewrap missing"

mkdir -p "$HOME/.local/node/bin" "$HOME/.local/node/lib" "$HOME/.grok/bin"
ln -sfn "$(command -v node)" "$HOME/.local/node/bin/node"
ln -sfn "$(command -v npm)" "$HOME/.local/node/bin/npm"
ln -sfn "$(command -v npx)" "$HOME/.local/node/bin/npx"

HTTPS_PROXY="$PROXY" HTTP_PROXY="$PROXY" \
  npm install -g --prefix "$HOME/.local/node" "@larksuite/cli@$LARK_CLI_VERSION" >/dev/null

grok_current=$({ "$HOME/.grok/bin/grok" --version 2>/dev/null || true; } | awk '{print $2}')
if [ "$grok_current" != "$GROK_VERSION" ]; then
  installer=$(mktemp)
  trap 'rm -f "$installer"' EXIT
  curl -fsS --proxy "$PROXY" --noproxy '' --retry 3 --connect-timeout 10 --max-time 120 \
    -o "$installer" https://x.ai/cli/install.sh
  HTTPS_PROXY="$PROXY" HTTP_PROXY="$PROXY" ALL_PROXY="$PROXY" bash "$installer" >/dev/null
  rm -f "$installer"
  trap - EXIT
fi

"$HOME/.grok/bin/grok" --version | grep -q "grok $GROK_VERSION " || fail "unexpected Grok version"
node -e "const p=require(process.env.HOME+'/.local/node/lib/node_modules/@larksuite/cli/package.json'); if(p.version!=='$LARK_CLI_VERSION') process.exit(1)" \
  || fail "unexpected lark-cli version"

sudo install -d -o "$USER" -g "$USER" -m 0755 /opt/h-platform
sudo install -d -o "$USER" -g "$USER" -m 0755 "$APP_ROOT"
sudo install -d -o "$USER" -g "$USER" -m 0755 "$STATE_ROOT"
for directory in config users memory shared orgs workspace runtime audit audit/lark-cli rollback; do
  sudo install -d -o "$USER" -g "$USER" -m 0700 "$STATE_ROOT/$directory"
done
sudo loginctl enable-linger "$USER" >/dev/null
mkdir -p "$HOME/.config/systemd/user"

cat > "$HOME/.config/systemd/user/h-mini-b2-runner.service" <<EOF
[Unit]
Description=H Mini B2 Runner Worker (Lima + bwrap)
After=network-online.target
Wants=network-online.target
ConditionPathExists=$STATE_ROOT/config/mini-b2-enabled

[Service]
Type=simple
WorkingDirectory=$APP_ROOT
Environment=H_ENV_FILE=$STATE_ROOT/config/mini-b2.env
Environment=PATH=$HOME/.grok/bin:$HOME/.local/node/bin:$HOME/.local/bin:/usr/bin:/bin
ExecStart=$HOME/.local/node/bin/node $APP_ROOT/scripts/run-entry-with-env.mjs $APP_ROOT/runner-worker.mjs
Restart=always
RestartSec=2
KillMode=control-group
TimeoutStopSec=10
NoNewPrivileges=true

[Install]
WantedBy=default.target
EOF

cat > "$HOME/.config/systemd/user/h-mini-b2-bridge.service" <<EOF
[Unit]
Description=H Mini B2 Bridge (Lima execution site)
After=network-online.target h-mini-b2-runner.service
Wants=network-online.target h-mini-b2-runner.service
ConditionPathExists=$STATE_ROOT/config/mini-b2-enabled

[Service]
Type=simple
WorkingDirectory=$APP_ROOT
Environment=H_ENV_FILE=$STATE_ROOT/config/mini-b2.env
Environment=PATH=$HOME/.grok/bin:$HOME/.local/node/bin:$HOME/.local/bin:/usr/bin:/bin
ExecStart=$HOME/.local/node/bin/node $APP_ROOT/scripts/run-entry-with-env.mjs $APP_ROOT/bridge.mjs
Restart=on-failure
RestartSec=5
KillMode=control-group
TimeoutStopSec=15
NoNewPrivileges=true

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable h-mini-b2-runner.service h-mini-b2-bridge.service >/dev/null
systemctl --user stop h-mini-b2-bridge.service h-mini-b2-runner.service >/dev/null 2>&1 || true
rm -f "$STATE_ROOT/config/mini-b2-enabled"

printf 'node=%s\n' "$(node --version)"
printf 'grok=%s\n' "$("$HOME/.grok/bin/grok" --version)"
printf 'bwrap=%s\n' "$(bwrap --version)"
printf 'lark_cli=%s\n' "$LARK_CLI_VERSION"
printf 'services=disabled-shadow\n'
