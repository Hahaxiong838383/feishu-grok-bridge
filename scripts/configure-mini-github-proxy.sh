#!/bin/sh
# 将 Mini 的 GitHub HTTPS 访问固定到本机 Xray；Xray 不可用时 GitHub 操作必须失败。
set -eu

PROXY=${H_MINI_XRAY_PROXY:-socks5h://127.0.0.1:10808}
case "$PROXY" in
  socks5h://127.0.0.1:*|http://127.0.0.1:*|https://127.0.0.1:*) ;;
  *) echo "Mini GitHub 代理必须指向本机 Xray loopback" >&2; exit 2 ;;
esac

BACKUP_DIR=${H_MINI_GITCONFIG_BACKUP_DIR:-"$HOME/local/h-mini-gitconfig-backups"}
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
if [ -f "$HOME/.gitconfig" ]; then
  backup="$BACKUP_DIR/gitconfig.$(date +%Y%m%d-%H%M%S)"
  cp "$HOME/.gitconfig" "$backup"
  chmod 600 "$backup"
fi

curl --proxy "$PROXY" --noproxy '' -fsS \
  --connect-timeout 5 --max-time 15 \
  -o /dev/null https://github.com/robots.txt

for host in \
  github.com \
  api.github.com \
  raw.githubusercontent.com \
  codeload.github.com \
  objects.githubusercontent.com \
  objects-origin.githubusercontent.com \
  github-releases.githubusercontent.com \
  release-assets.githubusercontent.com
do
  git config --global "http.https://$host.proxy" "$PROXY"
done

actual=$(git config --global --get http.https://github.com.proxy || true)
[ "$actual" = "$PROXY" ] || { echo "Mini GitHub Git 代理配置未生效" >&2; exit 1; }

HTTP_PROXY=$PROXY HTTPS_PROXY=$PROXY ALL_PROXY=$PROXY NO_PROXY='' \
  git -c http.proxy="$PROXY" ls-remote https://github.com/git/git.git HEAD >/dev/null

echo "Mini GitHub access is locked to local Xray"
