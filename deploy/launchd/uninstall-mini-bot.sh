#!/bin/sh
set -eu

PROJECT_ROOT=${PROJECT_ROOT:-"$HOME/local/h-platform-mini-bot"}
UID_VALUE=$(id -u)
for label in com.hplatform.mini-bot.bridge com.hplatform.mini-bot.runner; do
  launchctl bootout "gui/$UID_VALUE/$label" >/dev/null 2>&1 || true
  rm -f "$HOME/Library/LaunchAgents/$label.plist"
done
for plist in "$HOME"/Library/LaunchAgents/com.hplatform.memory.*.plist; do
  [ -f "$plist" ] || continue
  label=$(basename "$plist" .plist)
  launchctl bootout "gui/$UID_VALUE/$label" >/dev/null 2>&1 || true
  rm -f "$plist"
done
rm -f "$PROJECT_ROOT/workspace/.runner-worker/worker.sock"
echo "Mini Bot and memory services stopped; users, memory data, task state and logs retained for rollback evidence"
