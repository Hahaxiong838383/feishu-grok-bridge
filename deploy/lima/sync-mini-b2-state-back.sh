#!/usr/bin/env bash
set -euo pipefail

INSTANCE=${H_B2_LIMA_INSTANCE:-h-b2}
MODE=${1:-apply}
LIMACTL=${LIMACTL:-/opt/homebrew/bin/limactl}
NATIVE_ROOT=${H_B2_NATIVE_ROOT:-"$HOME/local/h-platform-mini-bot"}
STATE_ROOT=${H_B2_STATE_ROOT:-/srv/h-platform}
ROLLBACK_DIR=${H_B2_ROLLBACK_DIR:-}
SOURCE_ROOT=$(cd "$(dirname "$0")/../.." && pwd -P)
REMOTE_ARCHIVE="/tmp/h-mini-b2-state-back.$$.tar.gz"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/h-mini-b2-state-back.XXXXXX")

cleanup() {
  rm -rf "$TMP"
  "$LIMACTL" shell "$INSTANCE" -- rm -f "$REMOTE_ARCHIVE" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

fail() { echo "Mini B2 reverse state sync failed: $*" >&2; exit 1; }
canonical_path() { python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$1"; }

case "$MODE" in apply|--check-only) ;; *) fail "usage: $0 [--check-only]" ;; esac
[ "$(uname -s)" = Darwin ] || fail "run on Mini macOS"
[ -x "$LIMACTL" ] || fail "limactl missing"
[ -d "$NATIVE_ROOT/data/users" ] || fail "native users root missing"
command -v rsync >/dev/null 2>&1 || fail "rsync missing"
command -v tar >/dev/null 2>&1 || fail "tar missing"
command -v shasum >/dev/null 2>&1 || fail "shasum missing"
[ -n "$ROLLBACK_DIR" ] || fail "H_B2_ROLLBACK_DIR is required"
SOURCE_ROOT_REAL=$(canonical_path "$SOURCE_ROOT")
NATIVE_ROOT_REAL=$(canonical_path "$NATIVE_ROOT")
ROLLBACK_DIR_REAL=$(canonical_path "$ROLLBACK_DIR")
case "$ROLLBACK_DIR_REAL/" in "$NATIVE_ROOT_REAL/"*) fail "rollback dir must stay outside native deploy root" ;; esac
case "$ROLLBACK_DIR_REAL/" in "$SOURCE_ROOT_REAL/"*) fail "rollback dir must stay outside source root" ;; esac
[ -d "$ROLLBACK_DIR/evidence" ] || fail "rollback evidence dir missing"

"$LIMACTL" shell "$INSTANCE" -- bash -s -- "$MODE" "$STATE_ROOT" "$REMOTE_ARCHIVE" <<'GUEST'
set -euo pipefail
mode=$1
state_root=$2
archive=$3
if [ "$mode" = apply ]; then
  for unit in h-mini-b2-bridge.service h-mini-b2-runner.service; do
    if systemctl --user is-active --quiet "$unit"; then
      echo "$unit must be stopped before reverse sync" >&2
      exit 1
    fi
  done
  if systemctl --user list-units --type=service --state=active --no-legend 'h-memory@*' | grep -q .; then
    echo "ai-memory services must be stopped before reverse sync" >&2
    exit 1
  fi
fi
[ -f "$state_root/config/users.json" ] || {
  echo "VM users.json missing before reverse sync: $state_root/config/users.json" >&2
  exit 1
}
items=(config/users.json users memory shared orgs workspace)
[ ! -f "$state_root/config/accounts.json" ] || items+=(config/accounts.json)
tar -C "$state_root" -czf "$archive" "${items[@]}"
GUEST

"$LIMACTL" copy "$INSTANCE:$REMOTE_ARCHIVE" "$TMP/state.tar.gz"
mkdir -p "$TMP/state"
tar -xzf "$TMP/state.tar.gz" -C "$TMP/state"
[ -f "$TMP/state/config/users.json" ] || fail "VM users.json missing from archive"
for directory in users memory shared orgs workspace; do
  [ -d "$TMP/state/$directory" ] || fail "VM state directory missing: $directory"
done

[ -w "$NATIVE_ROOT/data" ] || fail "native data root is not writable"
rsync -an --delete "$TMP/state/users/" "$NATIVE_ROOT/data/users/" >/dev/null \
  || fail "native users dry-run validation failed"
for directory in memory shared orgs workspace; do
  [ -d "$NATIVE_ROOT/$directory" ] || fail "native target directory missing: $directory"
  [ -w "$NATIVE_ROOT/$directory" ] || fail "native target directory is not writable: $directory"
  rsync -an --delete --exclude '/.logs/' --exclude '/.runner-worker/*.sock' \
    "$TMP/state/$directory/" "$NATIVE_ROOT/$directory/" >/dev/null \
    || fail "native $directory dry-run validation failed"
done

if [ "$MODE" = --check-only ]; then
  echo "Mini B2 reverse state sync preflight ready; no runtime state has been changed"
  exit 0
fi

mkdir -p "$ROLLBACK_DIR/state"
chmod 700 "$ROLLBACK_DIR/state"
cp "$TMP/state.tar.gz" "$ROLLBACK_DIR/state/vm-state-pre-rollback.tar.gz"
chmod 600 "$ROLLBACK_DIR/state/vm-state-pre-rollback.tar.gz"
shasum -a 256 "$ROLLBACK_DIR/state/vm-state-pre-rollback.tar.gz" \
  > "$ROLLBACK_DIR/evidence/vm-state-pre-rollback.sha256"
chmod 600 "$ROLLBACK_DIR/evidence/vm-state-pre-rollback.sha256"

rsync -a --delete "$TMP/state/users/" "$NATIVE_ROOT/data/users/"
install -m 600 "$TMP/state/config/users.json" "$NATIVE_ROOT/data/users.json"
if [ -f "$TMP/state/config/accounts.json" ]; then
  install -m 600 "$TMP/state/config/accounts.json" "$NATIVE_ROOT/data/accounts.json"
fi
for directory in memory shared orgs workspace; do
  mkdir -p "$NATIVE_ROOT/$directory"
  rsync -a --delete --exclude '/.logs/' --exclude '/.runner-worker/*.sock' \
    "$TMP/state/$directory/" "$NATIVE_ROOT/$directory/"
done

find "$NATIVE_ROOT/memory" -type f -name 'config.mini.toml' -print0 | while IFS= read -r -d '' file; do
  target="${file%/config.mini.toml}/config.toml"
  cp "$file" "$target"
  chmod 600 "$target"
done

date -u +%FT%TZ > "$ROLLBACK_DIR/evidence/reverse-sync-completed-at.txt"
chmod 600 "$ROLLBACK_DIR/evidence/reverse-sync-completed-at.txt"
echo "Mini B2 reverse state sync complete"
