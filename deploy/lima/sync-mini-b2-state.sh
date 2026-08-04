#!/usr/bin/env bash
set -euo pipefail

MODE=${1:-shadow}
INSTANCE=${H_B2_LIMA_INSTANCE:-h-b2}
LIMACTL=${LIMACTL:-/opt/homebrew/bin/limactl}
NATIVE_ROOT=${H_B2_NATIVE_ROOT:-"$HOME/local/h-platform-mini-bot"}
STATE_ROOT=${H_B2_STATE_ROOT:-/srv/h-platform}
TMP=$(mktemp -d "${TMPDIR:-/tmp}/h-mini-b2-state.XXXXXX")
trap 'rm -rf "$TMP"' EXIT INT TERM

fail() { echo "Mini B2 state sync failed: $*" >&2; exit 1; }
case "$MODE" in shadow|quiesced) ;; *) fail "usage: $0 [shadow|quiesced]" ;; esac
[ "$(uname -s)" = Darwin ] || fail "run on Mini macOS"
[ -x "$LIMACTL" ] || fail "limactl missing"
[ -d "$NATIVE_ROOT/data/users" ] || fail "native users root missing"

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
rsync -a "$NATIVE_ROOT/data/users/" "$TMP/state/users/"
for file in users.json accounts.json; do
  [ -f "$NATIVE_ROOT/data/$file" ] && cp -p "$NATIVE_ROOT/data/$file" "$TMP/state/config/$file"
done
for directory in memory shared orgs workspace; do
  [ -d "$NATIVE_ROOT/$directory" ] || continue
  rsync -a --exclude '/.logs/' --exclude '/.runner-worker/*.sock' \
    "$NATIVE_ROOT/$directory/" "$TMP/state/$directory/"
done

COPYFILE_DISABLE=1 tar -C "$TMP/state" -czf "$TMP/state.tar.gz" .
"$LIMACTL" copy "$TMP/state.tar.gz" "$INSTANCE:/tmp/h-mini-b2-state.tar.gz"
"$LIMACTL" shell "$INSTANCE" -- bash -lc "
  set -euo pipefail
  mkdir -p '$STATE_ROOT'
  tar --touch --no-same-owner --no-same-permissions -xzf /tmp/h-mini-b2-state.tar.gz -C '$STATE_ROOT'
  rm -f /tmp/h-mini-b2-state.tar.gz
  chmod 700 '$STATE_ROOT/config' '$STATE_ROOT/users' '$STATE_ROOT/memory' \
    '$STATE_ROOT/shared' '$STATE_ROOT/orgs' '$STATE_ROOT/workspace'
  find '$STATE_ROOT/memory' -type f -name 'config.mini.toml' -print0 | while IFS= read -r -d '' file; do
    target=\"\${file%/config.mini.toml}/config.toml\"
    cp \"\$file\" \"\$target\"
    sed -i \
      -e 's#http://127.0.0.1:11434#http://host.lima.internal:11434#g' \
      -e 's#http://192.168.61.66:11434#http://host.lima.internal:11434#g' \
      \"\$target\"
    chmod 600 \"\$target\"
  done
"
echo "Mini B2 state sync complete mode=$MODE"
