#!/bin/sh
set -eu

SOURCE_ROOT=${1:-}
NATIVE_ROOT=${2:-}
MODE=${3:-}

fail() {
  echo "Mini B2 window environment invalid: $*; no runtime state has been changed" >&2
  exit 1
}

[ -n "$SOURCE_ROOT" ] || fail "SOURCE_ROOT is required"
[ -n "$NATIVE_ROOT" ] || fail "NATIVE_ROOT is required"
case "$MODE" in cutover|rollback) ;; *) fail "mode must be cutover or rollback" ;; esac

resolver="$SOURCE_ROOT/deploy/lima/resolve-node-bin.sh"
installer="$SOURCE_ROOT/deploy/launchd/install-mini-bot.sh"
memory_provisioner="$SOURCE_ROOT/scripts/ai-memory-provision-macos.sh"
reverse_sync=${H_B2_REVERSE_SYNC:-"$SOURCE_ROOT/deploy/lima/sync-mini-b2-state-back.sh"}
forward_sync=${H_B2_FORWARD_SYNC:-"$SOURCE_ROOT/deploy/lima/sync-mini-b2-state.sh"}
shadow_verifier="$SOURCE_ROOT/deploy/lima/verify-mini-b2-shadow.sh"

for required in \
  "$resolver" \
  "$installer" \
  "$memory_provisioner" \
  "$reverse_sync" \
  "$forward_sync" \
  "$shadow_verifier"; do
  [ -f "$required" ] && [ -x "$required" ] \
    || fail "required executable missing: $required"
done

if ! resolved_node=$(H_B2_NODE_BIN="${H_B2_NODE_BIN:-${NODE_BIN:-}}" "$resolver"); then
  fail "node resolution failed"
fi
[ -f "$resolved_node" ] && [ -x "$resolved_node" ] \
  || fail "resolved NODE_BIN is not executable: $resolved_node"

memory_bin=${H_AI_MEMORY_BIN:-"$HOME/.local/bin/ai-memory"}
[ -f "$memory_bin" ] && [ -x "$memory_bin" ] \
  || fail "ai-memory executable missing: $memory_bin"

if ! PROJECT_ROOT="$NATIVE_ROOT" \
  H_B2_NODE_RESOLVER="$resolver" \
  H_B2_NODE_BIN="$resolved_node" \
  NODE_BIN="$resolved_node" \
  "$installer" --check-only >/dev/null; then
  fail "native installer preflight failed"
fi

if [ "$MODE" = cutover ]; then
  if ! H_B2_NATIVE_ROOT="$NATIVE_ROOT" "$forward_sync" --check-only >/dev/null; then
    fail "forward state sync preflight failed"
  fi
else
  if ! H_B2_NATIVE_ROOT="$NATIVE_ROOT" "$reverse_sync" --check-only >/dev/null; then
    fail "reverse state sync preflight failed"
  fi
fi

printf '%s\n' "$resolved_node"
