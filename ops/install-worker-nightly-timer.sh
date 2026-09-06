#!/usr/bin/env bash
# 在执行机（dev198）上安装/更新夜间 worker 重启 timer（user 级 systemd）。幂等。
set -eu
ROOT="${H_BRIDGE_ROOT:-$HOME/feishu-grok-bridge}"
DST="$HOME/.config/systemd/user"
mkdir -p "$DST"
install -m 0644 "$ROOT/ops/systemd/feishu-grok-worker-nightly.service" "$DST/"
install -m 0644 "$ROOT/ops/systemd/feishu-grok-worker-nightly.timer" "$DST/"
systemctl --user daemon-reload
systemctl --user enable --now feishu-grok-worker-nightly.timer
systemctl --user list-timers --no-pager | grep -E "NEXT|worker-nightly" || true
