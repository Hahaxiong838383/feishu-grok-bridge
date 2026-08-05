#!/bin/sh
# 安装与 dev198 对齐的 macOS ai-memory 原生二进制；校验官方 release SHA-256。
set -eu

VERSION=${AI_MEMORY_VERSION:-1.14.0}
ARCH=$(uname -m)
case "$ARCH" in
  arm64) ASSET=ai-memory-macos-aarch64.tar.gz ;;
  x86_64) ASSET=ai-memory-macos-x86_64.tar.gz ;;
  *) echo "不支持的 macOS 架构: $ARCH" >&2; exit 2 ;;
esac

DEST=${H_AI_MEMORY_BIN:-"$HOME/.local/bin/ai-memory"}
CANDIDATE="$DEST.tmp.$$"
BASE="https://github.com/akitaonrails/ai-memory/releases/download/v$VERSION"
TMP=${TMPDIR:-/tmp}/h-ai-memory-install.$$
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
GITHUB_FETCH="$SCRIPT_DIR/../../scripts/mini-github-fetch.sh"
mkdir -p "$TMP" "$(dirname "$DEST")"
chmod 700 "$TMP" "$(dirname "$DEST")"
trap 'rm -rf "$TMP"; rm -f "$CANDIDATE"' EXIT INT TERM

if [ -n "${AI_MEMORY_RELEASE_DIR:-}" ]; then
  cp "$AI_MEMORY_RELEASE_DIR/$ASSET" "$TMP/$ASSET"
  cp "$AI_MEMORY_RELEASE_DIR/$ASSET.sha256" "$TMP/$ASSET.sha256"
else
  [ -x "$GITHUB_FETCH" ] || { echo "缺少 Mini GitHub Xray 下载入口" >&2; exit 1; }
  "$GITHUB_FETCH" "$BASE/$ASSET" "$TMP/$ASSET"
  "$GITHUB_FETCH" "$BASE/$ASSET.sha256" "$TMP/$ASSET.sha256"
fi
(
  cd "$TMP"
  shasum -a 256 -c "$ASSET.sha256"
  tar -xzf "$ASSET"
)

SOURCE=$(find "$TMP" -type f -name ai-memory -perm -111 | head -1)
[ -n "$SOURCE" ] || { echo "release 中没有 ai-memory 可执行文件" >&2; exit 1; }
cp "$SOURCE" "$CANDIDATE"
chmod 755 "$CANDIDATE"
"$CANDIDATE" --version | grep -q "ai-memory $VERSION" || {
  echo "release 中 ai-memory 版本不匹配，现有安装未修改" >&2
  exit 1
}
mv "$CANDIDATE" "$DEST"
"$DEST" --version
