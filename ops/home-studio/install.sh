#!/usr/bin/env bash
# 把每日巡检探针装到 home-studio（Codeg Automation ID 4 的执行机）。
# 用法：ops/home-studio/install.sh [ssh别名，默认 home-studio-mesh]
# 只覆盖两个文件（先备份到 ~/.local/state/h-platform-daily-ops/backup-<时间>/），不动 systemd unit、不启动服务。
set -euo pipefail
HOST=${1:-home-studio-mesh}
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
python3 "$HERE/h-platform-daily-ops.py" --selftest >/dev/null || { echo "selftest 失败，拒绝安装" >&2; exit 1; }
bash -n "$HERE/daily-readonly-check"
STAMP=$(date +%Y%m%d-%H%M%S)
ssh -o ConnectTimeout=12 "$HOST" "set -e; mkdir -p ~/.local/libexec ~/.local/bin ~/.local/state/h-platform-daily-ops/backup-$STAMP; \
  cp -p ~/.local/libexec/h-platform-daily-ops.py ~/.local/state/h-platform-daily-ops/backup-$STAMP/ 2>/dev/null || true; \
  cp -p ~/.local/bin/daily-readonly-check ~/.local/state/h-platform-daily-ops/backup-$STAMP/ 2>/dev/null || true"
scp -q "$HERE/h-platform-daily-ops.py" "$HOST:~/.local/libexec/h-platform-daily-ops.py"
scp -q "$HERE/daily-readonly-check" "$HOST:~/.local/bin/daily-readonly-check"
ssh "$HOST" "chmod 755 ~/.local/libexec/h-platform-daily-ops.py ~/.local/bin/daily-readonly-check; \
  python3 ~/.local/libexec/h-platform-daily-ops.py --selftest >/dev/null && echo 'installed: selftest ok on remote'; \
  sha256sum ~/.local/libexec/h-platform-daily-ops.py ~/.local/bin/daily-readonly-check | cut -c1-16,66-"
echo "local:"
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$HERE/h-platform-daily-ops.py" "$HERE/daily-readonly-check" | cut -c1-16,66-
else
  shasum -a 256 "$HERE/h-platform-daily-ops.py" "$HERE/daily-readonly-check" | cut -c1-16,66-
fi
