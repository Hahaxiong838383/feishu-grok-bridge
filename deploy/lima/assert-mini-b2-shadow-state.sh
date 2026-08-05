#!/usr/bin/env bash
set -euo pipefail

MODE=${1:-}
STATE_ROOT=${2:-}
NATIVE_ROOT=${3:-}

fail() { echo "Mini B2 shadow state invalid: $*" >&2; exit 1; }

case "$MODE" in
  preflight|ready) ;;
  *) fail "usage: $0 preflight|ready STATE_ROOT NATIVE_ROOT" ;;
esac
[ -n "$STATE_ROOT" ] || fail "STATE_ROOT is required"
[ -n "$NATIVE_ROOT" ] || fail "NATIVE_ROOT is required"

if [ -e "$STATE_ROOT/config/mini-b2-enabled" ]; then
  fail "mini-b2-enabled marker must be absent before shadow install or verification"
fi

for unit in h-mini-b2-runner.service h-mini-b2-bridge.service; do
  if systemctl --user is-active --quiet "$unit"; then
    fail "$unit must be stopped before shadow install or verification"
  fi
done

if [ "$MODE" = ready ]; then
  env_file="$STATE_ROOT/config/mini-b2.env"
  [ -f "$env_file" ] || fail "mini-b2.env missing"
  if grep -Fq "$NATIVE_ROOT" "$env_file"; then
    fail "native deploy root leaked into mini-b2.env"
  fi
fi
