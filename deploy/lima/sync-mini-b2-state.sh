#!/usr/bin/env bash
set -euo pipefail

MODE=${1:-shadow}
INSTANCE=${H_B2_LIMA_INSTANCE:-h-b2}
LIMACTL=${LIMACTL:-/opt/homebrew/bin/limactl}
NATIVE_ROOT=${H_B2_NATIVE_ROOT:-"$HOME/local/h-platform-mini-bot"}
STATE_ROOT=${H_B2_STATE_ROOT:-/srv/h-platform}
REMOTE_ARCHIVE="/tmp/h-mini-b2-state.$$.tar.gz"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/h-mini-b2-state.XXXXXX")
cleanup() {
  rm -rf "$TMP"
  "$LIMACTL" shell "$INSTANCE" -- rm -f "$REMOTE_ARCHIVE" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

fail() { echo "Mini B2 state sync failed: $*" >&2; exit 1; }
case "$MODE" in shadow|quiesced|--check-only) ;; *) fail "usage: $0 [shadow|quiesced|--check-only]" ;; esac
[ "$(uname -s)" = Darwin ] || fail "run on Mini macOS"
[ -x "$LIMACTL" ] || fail "limactl missing"
[ -d "$NATIVE_ROOT/data/users" ] || fail "native users root missing"
[ -f "$NATIVE_ROOT/data/users.json" ] || fail "native users.json missing"
command -v rsync >/dev/null 2>&1 || fail "rsync missing"
command -v tar >/dev/null 2>&1 || fail "tar missing"

if [ "$MODE" = quiesced ]; then
  uid=$(id -u)
  for label in com.hplatform.mini-bot.bridge com.hplatform.mini-bot.runner; do
    ! launchctl print "gui/$uid/$label" >/dev/null 2>&1 || fail "$label must be stopped before quiesced sync"
  done
  ! curl -fsS --max-time 1 --noproxy 127.0.0.1 http://127.0.0.1:18775/healthz >/dev/null 2>&1 \
    || fail "native health port must be down before quiesced sync"
fi

mkdir -p "$TMP/state/config" "$TMP/state/users" "$TMP/state/memory" \
  "$TMP/state/shared" "$TMP/state/orgs" "$TMP/state/workspace"
rsync -a "$NATIVE_ROOT/data/users/" "$TMP/state/users/" \
  || fail "native users snapshot unavailable"
for file in users.json accounts.json; do
  [ -f "$NATIVE_ROOT/data/$file" ] && cp -p "$NATIVE_ROOT/data/$file" "$TMP/state/config/$file"
done
for directory in memory shared orgs workspace; do
  [ -d "$NATIVE_ROOT/$directory" ] || continue
  rsync -a --exclude '/.logs/' --exclude '/.runner-worker/*.sock' \
    "$NATIVE_ROOT/$directory/" "$TMP/state/$directory/" \
    || fail "native $directory snapshot unavailable"
done

COPYFILE_DISABLE=1 tar -C "$TMP/state" -czf "$TMP/state.tar.gz" .
"$LIMACTL" copy "$TMP/state.tar.gz" "$INSTANCE:$REMOTE_ARCHIVE"
"$LIMACTL" shell "$INSTANCE" -- bash -s -- "$MODE" "$STATE_ROOT" "$REMOTE_ARCHIVE" <<'GUEST'
set -euo pipefail
mode=$1
state_root=$2
archive=$3
destination=$state_root
if [ "$mode" = --check-only ]; then
  destination=$(mktemp -d)
  trap 'rm -rf "$destination" "$archive"' EXIT INT TERM
else
  mkdir -p "$destination"
fi
tar --touch --no-same-owner --no-same-permissions -xzf "$archive" -C "$destination"
rm -f "$archive"
for required in config/users.json users memory shared orgs workspace; do
  [ -e "$destination/$required" ] || {
    echo "state archive missing required item: $required" >&2
    exit 1
  }
done
chmod 700 "$destination/config" "$destination/users" "$destination/memory" \
  "$destination/shared" "$destination/orgs" "$destination/workspace"
find "$destination/memory" -type f -name 'config.mini.toml' -print0 | while IFS= read -r -d '' file; do
  target="${file%/config.mini.toml}/config.toml"
  cp "$file" "$target"
  sed -i \
    -e 's#http://127.0.0.1:11434#http://host.lima.internal:11434#g' \
    -e 's#http://192.168.61.66:11434#http://host.lima.internal:11434#g' \
    "$target"
  chmod 600 "$target"
done
if [ "$mode" = --check-only ]; then
  printf 'state-sync-preflight=ready\n'
fi
GUEST
if [ "$MODE" = --check-only ]; then
  echo "Mini B2 state sync preflight ready; no runtime state has been changed"
else
  echo "Mini B2 state sync complete mode=$MODE"
fi
