#!/bin/sh
set -eu

PROJECT_ROOT=${PROJECT_ROOT:-"$HOME/local/h-platform-mini-bot"}
ENV_FILE=${H_ENV_FILE:-"$PROJECT_ROOT/.env"}
HEALTH_PORT=$(sed -n 's/^HEALTH_PORT=//p' "$ENV_FILE" 2>/dev/null | tail -1 | tr -d "'\"")
HEALTH_PORT=${HEALTH_PORT:-18775}
for label in com.hplatform.mini-bot.runner com.hplatform.mini-bot.bridge; do
  if launchctl print "gui/$(id -u)/$label" >/dev/null 2>&1; then
    echo "$label: loaded"
  else
    echo "$label: stopped"
  fi
done
curl -fsS "http://127.0.0.1:$HEALTH_PORT/healthz"
echo
