#!/bin/sh
# Mini 访问 GitHub 的唯一 Git 入口：强制走本机 Xray，不允许直连或静默回退。
set -eu

[ "$#" -gt 0 ] || { echo "usage: $0 <git-args...>" >&2; exit 2; }

PROXY=${H_MINI_XRAY_PROXY:-socks5h://127.0.0.1:10808}
case "$PROXY" in
  socks5h://127.0.0.1:*|http://127.0.0.1:*|https://127.0.0.1:*) ;;
  *) echo "Mini GitHub 代理必须指向本机 Xray loopback" >&2; exit 2 ;;
esac

for arg in "$@"; do
  case "$arg" in
    -c|--config-env|--config-env=*|http.proxy=*|http.*.proxy=*)
      echo "禁止覆盖 Mini GitHub Xray 代理配置" >&2
      exit 2
      ;;
  esac
done

HTTP_PROXY=$PROXY HTTPS_PROXY=$PROXY ALL_PROXY=$PROXY NO_PROXY='' \
  GIT_CONFIG_COUNT=2 \
  GIT_CONFIG_KEY_0=http.proxy \
  GIT_CONFIG_VALUE_0=$PROXY \
  GIT_CONFIG_KEY_1=http.https://github.com.proxy \
  GIT_CONFIG_VALUE_1=$PROXY \
  exec git "$@"
