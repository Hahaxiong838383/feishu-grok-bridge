#!/bin/sh
set -eu

PROJECT_ROOT=${PROJECT_ROOT:-"$HOME/local/h-platform-mini-bot"}
UID_VALUE=$(id -u)
for label in com.hplatform.mini-bot.bridge com.hplatform.mini-bot.runner; do
  launchctl bootout "gui/$UID_VALUE/$label" >/dev/null 2>&1 || true
  rm -f "$HOME/Library/LaunchAgents/$label.plist"
done
rm -f "$PROJECT_ROOT/workspace/.runner-worker/worker.sock"
echo "Mini Bot stopped; users, accounts, task state and logs retained for rollback evidence"
