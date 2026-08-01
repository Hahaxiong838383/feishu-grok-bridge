#!/usr/bin/env bash
#
# 双站部署（dev198 / Mini）。2026-08-01 起用它，别再手敲。
#
# 这个脚本存在的唯一理由：那天我手工部署，**同一批错犯了三次**——
#   1. 三次把 commit hash 手写成编的（前 12 位真、后 28 位瞎补，回读只打印
#      前 12 位所以看着"一致"）
#   2. 两次 `git merge ... >/dev/null 2>&1` 吞掉失败，meta 停在旧 commit，
#      healthz 版本号继续说谎
#   3. 一次 `write-deploy-meta ... && echo ok` 失败了，而我盯着同批输出里
#      别的结果，没发现少了 "ok" 那行
#
# 所以这三个值一律不经人手：commit 由 git rev-parse 取、失败一律 fail fast、
# meta 写完必须回读对撞。写进 skill 没用——那是执行习惯问题，得靠机制。
#
# 用法：
#   ops/deploy-sites.sh dev198            # 部署 dev198
#   ops/deploy-sites.sh mini              # 部署 Mini
#   ops/deploy-sites.sh both              # 两站都部署
#   ops/deploy-sites.sh both --check      # 只体检，不改任何东西
#   SKIP_RESTART=1 ops/deploy-sites.sh dev198   # 只改 ops/ 脚本时用（不影响 bridge 行为）
#
# 退出码：0=成功；非 0=任一环节失败（绝不"部分成功"地退 0）

set -euo pipefail

DEV_HOST=dev198
DEV_DIR=/home/chuan/feishu-grok-bridge
DEV_NODE=/home/chuan/.local/node/bin/node
DEV_HEALTH='http://127.0.0.1:18765/healthz'

MINI_HOST=mini-pub                       # Air 在外网，走公网别名；局域网内可换 192.168.61.66
# 相对 home 的路径：'~' 一旦进了引号就不展开，ssh 过去是字面量（体检时踩到）
MINI_DIR=local/h-platform-mini-bot        # 非 git 仓库，文件同步部署
MINI_NODE="\$HOME/.nvm/versions/node/v20.20.1/bin/node"   # 远端展开，别在本地展开
MINI_HEALTH='http://127.0.0.1:18775/healthz'

BRANCH=codex/h-mini-ab-poc
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

TARGET="${1:-}"
MODE="${2:-}"
CHECK_ONLY=0
[ "$MODE" = "--check" ] && CHECK_ONLY=1

die() { echo "❌ $*" >&2; exit 1; }
ok()  { echo "✅ $*"; }
step(){ echo; echo "── $* ──"; }

# 远端只负责取原文，JSON 解析放**本地**——三层引号嵌套是上一版语法错误的根源
jq_field() { python3 -c 'import sys,json;print(json.load(sys.stdin)[sys.argv[1]])' "$1"; }
health_version() { ssh "$1" "curl -fsS --noproxy 127.0.0.1 '$2'" | jq_field version; }
meta_commit()    { ssh "$1" "cat '$2/.deploy-meta.json'" | jq_field commit; }

[ -n "$TARGET" ] || die "用法：$0 <dev198|mini|both> [--check]"
case "$TARGET" in dev198|mini|both) ;; *) die "未知目标：$TARGET" ;; esac

# ── commit 真值：整个脚本只在这里取一次，任何地方都不许手写 ──
cd "$REPO_ROOT"
COMMIT="$(git rev-parse HEAD)"
[ ${#COMMIT} -eq 40 ] || die "git rev-parse 返回的不是 40 位 hash：$COMMIT"
SHORT="${COMMIT:0:12}"
echo "本地 HEAD：$COMMIT"

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "⚠️  本地有未提交改动，部署的是 HEAD 而不是工作区："
  git status --short --untracked-files=no | sed 's/^/    /'
fi

# 未推送的提交部署上去也拉不到，先拦住
if ! git merge-base --is-ancestor HEAD "origin/$BRANCH" 2>/dev/null; then
  die "HEAD 尚未推送到 origin/$BRANCH——远端拉不到这个 commit，先 git push"
fi
ok "HEAD 已在 origin/$BRANCH 上"

# ══════════════════════════ dev198 ══════════════════════════
deploy_dev198() {
  step "dev198（git 仓库 · systemd）"

  if [ "$CHECK_ONLY" = 1 ]; then
    echo "  HEAD:    $(ssh "$DEV_HOST" "cd $DEV_DIR && git rev-parse --short=12 HEAD")"
    echo "  meta:    $(meta_commit "$DEV_HOST" "$DEV_DIR" | cut -c1-12)"
    echo "  healthz: $(health_version "$DEV_HOST" "$DEV_HEALTH")"
    return 0
  fi

  # 工作区脏 → 只有"内容与远端完全一致"才敢丢弃；否则停下让人看
  # （那天我 scp 过 ops 文件把工作区弄脏，ff-only 直接失败）
  local dirty
  dirty="$(ssh "$DEV_HOST" "cd $DEV_DIR && git status --porcelain --untracked-files=no | grep -v '^ M workspace/' || true")"
  if [ -n "$dirty" ]; then
    echo "  工作区有改动："; echo "$dirty" | sed 's/^/    /'
    local files; files="$(echo "$dirty" | awk '{print $2}')"
    for f in $files; do
      # ⚠️ workspace/** 是 owner 活文件，永不触碰（也已被上面 grep 排除）
      case "$f" in workspace/*) die "拒绝处理 workspace/ 下的改动：$f" ;; esac
      local same
      same="$(ssh "$DEV_HOST" "cd $DEV_DIR && git fetch -q origin && git diff --quiet origin/$BRANCH -- '$f' && echo same || echo diff")"
      [ "$same" = same ] || die "$f 与远端内容不同，可能是未提交的改动——请人工确认，脚本不替你丢弃"
      ssh "$DEV_HOST" "cd $DEV_DIR && git checkout -- '$f'"
      echo "    丢弃 $f（内容与远端一致，安全）"
    done
  fi

  # merge：**不吞错误**
  ssh "$DEV_HOST" "cd $DEV_DIR && git fetch -q origin && git merge --ff-only origin/$BRANCH" \
    || die "dev198 merge 失败（上面是真实原因，不要忽略）"

  local remote_head
  remote_head="$(ssh "$DEV_HOST" "cd $DEV_DIR && git rev-parse HEAD")"
  [ "$remote_head" = "$COMMIT" ] || die "dev198 HEAD=$remote_head ≠ 本地 $COMMIT"
  ok "dev198 HEAD 与本地一致"

  # meta：commit 传的是取来的真值；写完立刻回读对撞
  ssh "$DEV_HOST" "cd $DEV_DIR && $DEV_NODE scripts/write-deploy-meta.mjs --root . \
    --commit '$COMMIT' --branch '$BRANCH' --source-host \$(hostname) >/dev/null" \
    || die "dev198 写 meta 失败"
  local meta
  meta="$(meta_commit "$DEV_HOST" "$DEV_DIR")"
  [ "$meta" = "$COMMIT" ] || die "dev198 meta=$meta ≠ $COMMIT（写入没生效）"
  ok "dev198 meta 回读对撞一致"

  if [ "${SKIP_RESTART:-0}" = 1 ]; then
    echo "  SKIP_RESTART=1 → 不重启（healthz 版本号会滞后，这是预期）"
    return 0
  fi

  # 改了 lib/bridge 必须**双重启**：只重启一个会静默跑旧代码
  ssh "$DEV_HOST" "systemctl --user restart feishu-grok-bridge feishu-grok-runner-worker"
  echo "  等待全部 App 连接（起 11 个 App 约 60s，中途未连接是正常中间态）…"
  # 用 heredoc 传脚本：引号不必层层转义（上一版就是在这炸的）
  ssh "$DEV_HOST" bash -s <<'REMOTE' || die "dev198 重启后未能全部连接"
for i in $(seq 1 24); do
  sleep 10
  r=$(curl -s --noproxy '*' http://127.0.0.1:18765/healthz 2>/dev/null) || continue
  [ -z "$r" ] && continue
  read -r n v <<<"$(printf '%s' "$r" | python3 -c 'import sys,json;d=json.load(sys.stdin);print(len([k for k,v in d["apps"].items() if not v.get("connected")]), d["version"])' 2>/dev/null)"
  [ -z "$n" ] && continue
  if [ "$n" = 0 ]; then echo "    version=$v 全部已连接"; exit 0; fi
done
echo '    超时：仍有 App 未连接'
exit 1
REMOTE

  local hv
  hv="$(health_version "$DEV_HOST" "$DEV_HEALTH")"
  [ "$hv" = "$SHORT" ] || die "dev198 healthz version=$hv ≠ $SHORT（进程没加载新代码）"
  ok "dev198 healthz version=$hv"
}

# ══════════════════════════ Mini ══════════════════════════
deploy_mini() {
  step "Mini（非 git · launchd）"

  if [ "$CHECK_ONLY" = 1 ]; then
    echo "  meta:    $(meta_commit "$MINI_HOST" "$MINI_DIR" | cut -c1-12)"
    echo "  healthz: $(health_version "$MINI_HOST" "$MINI_HEALTH")"
    return 0
  fi

  # 传哪些文件：与上一个已部署 commit 的差异（Mini 非 git，只能按清单拷）
  local prev files
  prev="$(meta_commit "$MINI_HOST" "$MINI_DIR" 2>/dev/null || echo '')"
  if [ -n "$prev" ] && git cat-file -e "$prev^{commit}" 2>/dev/null; then
    files="$(git diff --name-only "$prev" "$COMMIT" -- bridge.mjs lib ops scripts test package.json)"
    echo "  自 ${prev:0:12} 起变更 $(echo "$files" | grep -c . || true) 个文件"
  else
    files="$(git ls-files bridge.mjs lib ops scripts test package.json)"
    echo "  Mini 上无可用基线，全量同步"
  fi
  [ -n "$files" ] || { echo "  无文件变更，跳过拷贝"; }

  # ⚠️ 先拷文件，再 kickstart：KeepAlive=true 会在 4 秒内拉起进程，
  #    顺序反了会用旧代码起来，healthz 一切正常而你以为部署成功了
  local n=0
  for f in $files; do
    ssh "$MINI_HOST" "mkdir -p $MINI_DIR/\$(dirname '$f')"
    scp -q "$REPO_ROOT/$f" "$MINI_HOST:$MINI_DIR/$f" || die "拷贝 $f 失败"
    n=$((n+1))
  done
  [ "$n" -gt 0 ] && ok "已同步 $n 个文件"

  ssh "$MINI_HOST" "cd $MINI_DIR && $MINI_NODE scripts/write-deploy-meta.mjs --root . \
    --commit '$COMMIT' --branch '$BRANCH' --source-host \$(hostname -s) >/dev/null" \
    || die "Mini 写 meta 失败"
  local meta
  meta="$(meta_commit "$MINI_HOST" "$MINI_DIR")"
  [ "$meta" = "$COMMIT" ] || die "Mini meta=$meta ≠ $COMMIT"
  ok "Mini meta 回读对撞一致"

  if [ "${SKIP_RESTART:-0}" = 1 ]; then
    echo "  SKIP_RESTART=1 → 不重启"
    return 0
  fi

  # 顺序固定：先 runner 后 bridge
  ssh "$MINI_HOST" "U=\$(id -u); launchctl kickstart -k gui/\$U/com.hplatform.mini-bot.runner; sleep 3; \
    launchctl kickstart -k gui/\$U/com.hplatform.mini-bot.bridge"
  ssh "$MINI_HOST" bash -s <<'REMOTE' || die "Mini 重启后 healthz 无响应（看 workspace/.logs/bridge.err.log）"
for i in $(seq 1 20); do
  sleep 6
  r=$(curl -fsS --noproxy 127.0.0.1 http://127.0.0.1:18775/healthz 2>/dev/null) || continue
  [ -z "$r" ] && continue
  printf '%s' "$r" | python3 -c 'import sys,json;d=json.load(sys.stdin);print("    version="+d["version"], "ok="+str(d["ok"]))'
  exit 0
done
echo '    超时：healthz 无响应'
exit 1
REMOTE

  local hv
  hv="$(health_version "$MINI_HOST" "$MINI_HEALTH")"
  [ "$hv" = "$SHORT" ] || die "Mini healthz version=$hv ≠ $SHORT"
  ok "Mini healthz version=$hv"
}

case "$TARGET" in
  dev198) deploy_dev198 ;;
  mini)   deploy_mini ;;
  both)   deploy_dev198; deploy_mini ;;
esac

echo
if [ "$CHECK_ONLY" = 1 ]; then
  echo "体检完成（未改动任何东西）"
else
  ok "部署完成：$SHORT"
  echo "⚠️  新增命令/分支还需**真机触发一次**才算验收——healthz 全绿证明不了它能跑。"
fi
