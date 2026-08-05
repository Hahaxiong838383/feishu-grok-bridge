#!/bin/sh
set -eu

VERSION=${AI_MEMORY_VERSION:-1.14.0}
INSTANCE=${H_B2_LIMA_INSTANCE:-h-b2}
LIMACTL=${LIMACTL:-/opt/homebrew/bin/limactl}
PROJECT_ROOT=${PROJECT_ROOT:-"$HOME/local/h-platform-mini-bot"}
FETCH="$PROJECT_ROOT/scripts/mini-github-fetch.sh"
ASSET=ai-memory-linux-aarch64.tar.gz
BASE="https://github.com/akitaonrails/ai-memory/releases/download/v$VERSION"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/h-mini-b2-memory.XXXXXX")
trap 'rm -rf "$TMP"' EXIT INT TERM

[ "$(uname -s)" = Darwin ] || { echo "run this installer on Mini macOS" >&2; exit 2; }
[ -x "$LIMACTL" ] || { echo "limactl missing" >&2; exit 1; }
[ -x "$FETCH" ] || { echo "Mini GitHub Xray fetch wrapper missing" >&2; exit 1; }

"$FETCH" "$BASE/$ASSET" "$TMP/$ASSET"
"$FETCH" "$BASE/$ASSET.sha256" "$TMP/$ASSET.sha256"
(cd "$TMP" && shasum -a 256 -c "$ASSET.sha256")
"$LIMACTL" copy "$TMP/$ASSET" "$INSTANCE:/tmp/$ASSET"
"$LIMACTL" shell "$INSTANCE" -- bash -lc "
  set -euo pipefail
  tmp=\$(mktemp -d)
  trap 'rm -rf \"\$tmp\" /tmp/$ASSET' EXIT
  tar -xzf /tmp/$ASSET -C \"\$tmp\"
  src=\$(find \"\$tmp\" -type f -name ai-memory -perm -111 | head -1)
  test -n \"\$src\"
  install -d -m 700 \"\$HOME/.local/bin\"
  candidate=\"\$HOME/.local/bin/.ai-memory.candidate.\$\$\"
  trap 'rm -rf \"\$tmp\" /tmp/$ASSET; rm -f \"\$candidate\"' EXIT
  install -m 755 \"\$src\" \"\$candidate\"
  \"\$candidate\" --version | grep -q 'ai-memory $VERSION' || {
    echo 'downloaded ai-memory version mismatch; existing install unchanged' >&2
    exit 1
  }
  mv \"\$candidate\" \"\$HOME/.local/bin/ai-memory\"
"
echo "ai-memory $VERSION installed in $INSTANCE"
