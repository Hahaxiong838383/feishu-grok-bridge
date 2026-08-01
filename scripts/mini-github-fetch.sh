#!/bin/sh
# Mini 访问 GitHub 的唯一下载入口：强制走本机 Xray，不允许直连或静默回退。
set -eu

URL=${1:-}
DEST=${2:-}
[ -n "$URL" ] && [ -n "$DEST" ] || { echo "usage: $0 <github-url> <dest>" >&2; exit 2; }
case "$URL" in
  https://github.com/*|https://api.github.com/*|https://raw.githubusercontent.com/*|https://codeload.github.com/*|https://objects.githubusercontent.com/*|https://objects-origin.githubusercontent.com/*|https://github-releases.githubusercontent.com/*|https://release-assets.githubusercontent.com/*) ;;
  *) echo "只允许访问 GitHub 官方域名" >&2; exit 2 ;;
esac

PROXY=${H_MINI_XRAY_PROXY:-socks5h://127.0.0.1:10808}
case "$PROXY" in
  socks5h://127.0.0.1:*|http://127.0.0.1:*|https://127.0.0.1:*) ;;
  *) echo "Mini GitHub 代理必须指向本机 Xray loopback" >&2; exit 2 ;;
esac

curl --proxy "$PROXY" --noproxy '' -sS \
  -fL --retry 3 --connect-timeout 10 --max-time 120 \
  -o "$DEST" "$URL"
