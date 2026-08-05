#!/bin/sh
set -eu

fail() {
  echo "Mini B2 node resolver failed: $*" >&2
  exit 1
}

explicit=${H_B2_NODE_BIN:-${NODE_BIN:-}}
if [ -n "$explicit" ]; then
  [ -f "$explicit" ] && [ -x "$explicit" ] \
    || fail "explicit node path is not executable: $explicit"
  printf '%s\n' "$explicit"
  exit 0
fi

candidate=$(command -v node 2>/dev/null || true)
if [ -n "$candidate" ] && [ -f "$candidate" ] && [ -x "$candidate" ]; then
  printf '%s\n' "$candidate"
  exit 0
fi

login_shell=${H_B2_LOGIN_SHELL:-/bin/bash}
if [ -x "$login_shell" ]; then
  candidate=$("$login_shell" -lc 'command -v node' 2>/dev/null || true)
  if [ -n "$candidate" ] && [ -f "$candidate" ] && [ -x "$candidate" ]; then
    printf '%s\n' "$candidate"
    exit 0
  fi
fi

fail "node not found via H_B2_NODE_BIN, current PATH, or login shell"
