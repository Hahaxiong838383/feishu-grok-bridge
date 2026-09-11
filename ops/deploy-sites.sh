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
#   QUIET_SEC=60 QUIET_WAIT_SEC=600 ops/deploy-sites.sh dev198   # 等静默阈值/上限（默认值；2026-09-06 起默认等静默）
#   FORCE_RESTART=1 ops/deploy-sites.sh dev198   # 跳过在途与静默闸门（明知有伤害时用）
#   WORKER_RESTART_NOW=1 ops/deploy-sites.sh dev198    # worker 变更不等夜间窗口，立即安全重启（走 ops/worker-restart.sh）
#   FORCE_WORKER_RESTART=1 ops/deploy-sites.sh dev198  # 即使变更没碰 worker 依赖树也重启 worker
#
# 退出码：0=成功；非 0=任一环节失败（绝不"部分成功"地退 0）

set -euo pipefail

DEV_HOST=dev198
DEV_DIR=/home/chuan/feishu-grok-bridge
DEV_NODE=/home/chuan/.local/node/bin/node
DEV_HEALTH='http://127.0.0.1:18765/healthz'

MINI_HOST=mini-pub                       # Air 在外网，走公网别名；局域网内可换 192.168.61.66
# ⚠️ 2026-08-04 B2 割接之后，Mini 的部署目标是 Lima VM 里的 APP_ROOT，**不再是宿主目录**。
# 宿主的 local/h-platform-mini-bot 只是影子安装的源码树，launchd 作业
# com.hplatform.mini-bot.{bridge,runner} 早已注销、宿主无进程；
# assert-mini-b2-active-state.sh 甚至把它出现在 active env 里判定为泄漏。
# 拿它的 .deploy-meta.json 当"线上版本"会读到 B1 时代的快照。
# 相对 home 的路径：'~' 一旦进了引号就不展开，ssh 过去是字面量（体检时踩到）
MINI_NATIVE_DIR=local/h-platform-mini-bot   # B1 遗留源码树，只在体检里标注，禁止再写入
MINI_LIMACTL=/opt/homebrew/bin/limactl
MINI_INSTANCE=h-b2
MINI_APP_ROOT=/opt/h-platform/app           # VM 内真正在跑的那份
MINI_HEALTH='http://127.0.0.1:18775/healthz'

# 2026-08-07：原为 codex/h-mini-ab-poc。它早已不是 PoC 而是生产主线，
# 而 main 曾落后 70 个提交——两条分支唯一的作用是制造漂移。合并后统一走 main。
BRANCH=main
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
# Mini B2 的部署真值在 VM 里。ssh → limactl 只有两层且内层无引号，可以直接串；
# 一旦需要更复杂的远端命令，改成 scp 脚本文件过去（嵌套引号会被逐层吃掉）。
mini_vm_meta()   { ssh "$MINI_HOST" "$MINI_LIMACTL shell $MINI_INSTANCE cat $MINI_APP_ROOT/.deploy-meta.json" | jq_field commit; }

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

  # 2026-09-05 重启闸门（杨平 09:12 晨报被杀的直接教训）：
  #   - 裸 `restart A B` 是并行停机；worker 无 ExecStop、KillMode=control-group、
  #     TimeoutStopSec=8 → 在途 grok 任务 8s 内 SIGKILL，bridge 那侧的 drain 等多久都没用
  #   - 探针此前不数 runnerRpc.running（任务真跑起来后 inflight 归零、只有 running=1），
  #     healthz 明明显示在跑，探针照报 0
  # 口径与 safe-restart.sh / drain-before-stop.sh 同一份 inflight-count.py，别另写判据。
  # ── 2026-09-06 Phase 0 第 4a 项：worker 选择性 + 延后重启 ──
  # worker 单元 KillMode=control-group / 8 s SIGKILL，裸重启 = 杀在途；而近 30 天 93 个代码提交只有 22 个碰到
  # worker 依赖树。规则：没碰 → 不重启；碰到协议文件（ipc/rpc）→ 立即安全重启；其它 → 记 pending，
  # 夜间 03:30 timer 在零任务窗口重启（川哥 09-06：凌晨 3–4 点一般肯定没有任务；30 天统计 02–05 点零任务）。
  local worker_prev worker_deps changed_files worker_hit proto_hit worker_mode worker_reason
  worker_prev="$(ssh "$DEV_HOST" "cat $DEV_DIR/workspace/.state/worker-deployed-commit 2>/dev/null" | tr -d '[:space:]')"
  worker_deps="$(ssh "$DEV_HOST" "cd $DEV_DIR && $DEV_NODE scripts/worker-deps.mjs")" || die "worker 依赖树计算失败"
  if [ -z "$worker_prev" ] || ! ssh "$DEV_HOST" "cd $DEV_DIR && git cat-file -e ${worker_prev}^{commit}" 2>/dev/null; then
    worker_mode=now; worker_reason="没有 worker 已部署记录（首次）→ 立即安全重启并记录"
  else
    changed_files="$(ssh "$DEV_HOST" "cd $DEV_DIR && git diff --name-only $worker_prev $COMMIT")"
    # package.json / lock 单独看运行时字段（scripts.test 之类改动不算），其余文件按路径对撞
    worker_hit="$(LC_ALL=C comm -12 <(printf '%s\n' "$changed_files" | LC_ALL=C sort -u) <(printf '%s\n' "$worker_deps" | LC_ALL=C sort -u) | grep -v '^$' | grep -vE '^package(-lock)?\.json$' || true)"
    if printf '%s\n' "$changed_files" | grep -qE '^package(-lock)?\.json$'; then
      if [ "$(ssh "$DEV_HOST" "cd $DEV_DIR && $DEV_NODE scripts/worker-deps.mjs --package-changed $worker_prev $COMMIT")" = yes ]; then
        worker_hit="$(printf '%s\n%s' "$worker_hit" "package.json(runtime deps)" | grep -v '^$')"
      fi
    fi
    proto_hit="$(printf '%s\n' "$worker_hit" | grep -E '^(lib/runner-worker-ipc\.mjs|lib/runner-rpc\.mjs)$' || true)"
    if [ -z "$worker_hit" ]; then
      worker_mode=skip; worker_reason="变更未触及 worker 依赖树（worker 继续跑 ${worker_prev:0:12}）"
    elif [ -n "$proto_hit" ]; then
      worker_mode=now; worker_reason="触及协议文件 $(printf '%s' "$proto_hit" | tr '\n' ' ')→ 不能等夜间（版本错配）"
    else
      worker_mode=defer; worker_reason="触及 worker 依赖树 $(printf '%s\n' "$worker_hit" | grep -c .) 个文件 → 记 pending，03:30 夜间窗口重启"
    fi
  fi
  if [ "${WORKER_RESTART_NOW:-0}" = 1 ] && [ "$worker_mode" = defer ]; then worker_mode=now; worker_reason="WORKER_RESTART_NOW=1（$worker_reason）"; fi
  if [ "${FORCE_WORKER_RESTART:-0}" = 1 ]; then worker_mode=now; worker_reason="FORCE_WORKER_RESTART=1"; fi
  echo "  worker 策略：$worker_mode —— $worker_reason"
  local busy ago waited=0
  local quiet_sec="${QUIET_SEC:-60}" quiet_wait="${QUIET_WAIT_SEC:-600}"
  # 2026-09-06 重启机制 Phase 0：默认**等静默**再重启——在途=0 **且**最近 quiet_sec 秒无入站。
  # 近 30 天 67 次重启里 10 次在重启后 90 s 内就有用户消息到达；此前闸门只看在途，
  # 用户刚发完一句、任务还没起就被重启撞上的窗口完全没防。最多等 quiet_wait 秒，
  # 等不到就报错让人换时段；FORCE_RESTART=1 跳过全部等待（明知有伤害时用）。
  # 口径：在途 = inflight-count.py（与 safe-restart / drain 同一份）；入站 = quiet-check.py（apps[*].lastInboundAt）。
  # 2026-09-11：等静默可能长达几十分钟，期间一次 ssh 抖动（exit 255）就把整次部署掐死
  # （set -e 下命令替换失败即退出，2026-09-11 11:54 实撞，等了 2000 s 白等）。
  # 探针失败当瞬时故障重试，连续 3 次不可达才拒绝；重试时间照样计入 waited，不会无限等。
  probe_fail=0
  while :; do
    busy="$(ssh "$DEV_HOST" "curl -s --max-time 8 --noproxy '*' $DEV_HEALTH | python3 $DEV_DIR/ops/inflight-count.py" 2>/dev/null || true)"
    if [ -z "$busy" ] || [ "$busy" = "unreachable" ]; then
      probe_fail=$((probe_fail + 1))
      if [ "$probe_fail" -ge 3 ]; then
        die "dev198 healthz 连续 ${probe_fail} 次不可达（busy='${busy}'），无法确认在途 —— 拒绝重启"
      fi
      echo "  探针失败 ${probe_fail}/3（busy='${busy}'），10s 后重试"
      sleep 10
      waited=$((waited + 10))
      continue
    fi
    probe_fail=0
    ago="$(ssh "$DEV_HOST" "curl -s --max-time 8 --noproxy '*' $DEV_HEALTH | python3 $DEV_DIR/ops/quiet-check.py" 2>/dev/null || true)"
    if [ "${FORCE_RESTART:-0}" = 1 ]; then
      echo "  ⚠️ FORCE_RESTART=1：在途=${busy} 最近入站=${ago:-?}s 前，跳过等静默，本次可能产生孤儿/丢消息"
      break
    fi
    if [ "$busy" = 0 ] && { [ "$ago" = none ] || { [ "$ago" -eq "$ago" ] 2>/dev/null && [ "$ago" -ge "$quiet_sec" ]; }; }; then
      if [ "$ago" = none ]; then echo "  静默：在途=0，本进程尚无入站"; else echo "  静默：在途=0，最近入站 ${ago}s 前（≥${quiet_sec}s）"; fi
      break
    fi
    if [ "$waited" -ge "$quiet_wait" ]; then
      die "等静默超时（${quiet_wait}s）：在途=${busy} 最近入站=${ago}s 前 —— 换个时段，或确认可牺牲后 FORCE_RESTART=1"
    fi
    echo "  等静默：在途=${busy} 最近入站=${ago}s 前（已等 ${waited}s / ${quiet_wait}s）"
    sleep 10
    waited=$((waited + 10))
  done
  # 改了 lib/bridge 必须**双重启**：只重启一个会静默跑旧代码。
  # 串行：先 bridge（ExecStop 的 drain 兜底还能等一等），再 worker（它没有任何 drain）。
  ssh "$DEV_HOST" "systemctl --user restart feishu-grok-bridge" || die "dev198 bridge 重启失败"
  case "$worker_mode" in
    now)
      # 走安全重启脚本：等 healthz 可达 → 派发保持 → 等在途归零 → restart → 等连回 → 记 deployed-commit
      # 2026-09-11：FORCE_RESTART=1 的语义是「明知在途也重启」，必须同样传给 worker——否则 bridge 已重启、
      # worker 在 --max-wait 内等不到在途归零而失败，留下 bridge 新代码 / worker 旧代码的版本错配。
      worker_force=""
      if [ "${FORCE_RESTART:-0}" = 1 ]; then worker_force="--force"; echo "  ⚠️ FORCE_RESTART=1：worker 也走 --force，在途任务会被杀（事后靠孤儿恢复重跑）"; fi
      ssh "$DEV_HOST" "cd $DEV_DIR && H_BRIDGE_ROOT=$DEV_DIR ops/worker-restart.sh --reason 'deploy:$SHORT' --commit $COMMIT --max-wait ${WORKER_WAIT_SEC:-180} $worker_force" \
        || die "dev198 worker 安全重启失败（看 dev198 logs/worker-restart.log）"
      ;;
    defer)
      ssh "$DEV_HOST" "cd $DEV_DIR && H_BRIDGE_ROOT=$DEV_DIR ops/worker-pending.sh set $COMMIT 'deploy:$SHORT' $(printf '%s' "$worker_hit" | tr '\n' ' ')" \
        || die "dev198 写 worker pending 标记失败"
      echo "  ⚠️ worker 新代码要到 03:30 夜间窗口才生效（healthz.workerRestart.pending 可见）；急用 WORKER_RESTART_NOW=1 重跑"
      ;;
    skip) echo "  worker 未重启" ;;
  esac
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

  local wconn
  wconn="$(ssh "$DEV_HOST" "curl -fsS --noproxy 127.0.0.1 '$DEV_HEALTH'" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("yes" if (d.get("runnerWorker") or {}).get("connected") else "no")' 2>/dev/null)"
  [ "$wconn" = yes ] || die "dev198 runnerWorker 未连接（worker 策略=$worker_mode）——任务会全部失败，先查 worker 单元"
  ok "dev198 runnerWorker 已连接（策略=$worker_mode）"
  local hv
  hv="$(health_version "$DEV_HOST" "$DEV_HEALTH")"
  [ "$hv" = "$SHORT" ] || die "dev198 healthz version=$hv ≠ $SHORT（进程没加载新代码）"
  ok "dev198 healthz version=$hv"
}

# ── Mini 运维脚本漂移检查（2026-08-14）────────────────────────────────
# /srv/h-platform/ops/ 的三个脚本（停机 drain + 重启闸门）不在任何流程管辖内：
#   · 不能放 app/ops/ —— Mini 的 /opt/h-platform/app 是 git archive 解出的，
#     .deploy-meta.json 带 fileCount 与 manifestSha256，塞文件会被
#     assert/verify-mini-b2-* 判脏
#   · guest 安装器虽然拿到 STATE_ROOT，但只处理 config/（env 的候选与回滚）
# 于是仓库改了、dev198 下次部署自动跟上，而 Mini 永远停在安装那天那一版，
# 且 healthz、体检、监控都不读这个文件 —— 漂移完全隐形。
#
# 这里只让漂移**可见**，不做同步：同步要改 guest 安装器并走一次影子割接。
# 也刻意不改退出码 —— 与本函数其它体检项一致，只报告不判定，避免把一个
# 「提示级」事实变成挡住部署的硬失败。
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

check_mini_ops_drift() {
  local drift=0 f want have
  echo "  ── /srv/h-platform/ops/ 运维脚本一致性（不在部署流程内，需人工同步）──"
  for f in drain-before-stop.sh inflight-count.py safe-restart.sh; do
    if [ ! -f "$REPO_ROOT/ops/$f" ]; then
      echo "    ⚠️  ops/$f：仓库里没有这个文件"
      drift=1
      continue
    fi
    want="$(sha256_of "$REPO_ROOT/ops/$f")"
    # 内层不带引号，两层嵌套内可直接串（见文件头的引号教训）
    have="$(ssh "$MINI_HOST" "$MINI_LIMACTL shell $MINI_INSTANCE sha256sum /srv/h-platform/ops/$f" 2>/dev/null | cut -d' ' -f1 || true)"
    if [ -z "$have" ]; then
      echo "    ⚠️  ops/$f：Mini 上不存在或读不到"
      drift=1
    elif [ "$want" != "$have" ]; then
      echo "    ⚠️  ops/$f：与仓库不一致（仓库 ${want:0:12} ≠ Mini ${have:0:12}）"
      drift=1
    # 只比 hash 会漏掉可执行位：内容一模一样但被 chmod -x 之后，hash 照样相等、
    # 检查照样绿，而 ExecStop 直接失败。判据必须覆盖「能不能跑」而不只是「是不是同一份」。
    elif [ "${f##*.}" = "sh" ] &&
         ! ssh "$MINI_HOST" "$MINI_LIMACTL shell $MINI_INSTANCE test -x /srv/h-platform/ops/$f" 2>/dev/null; then
      echo "    ⚠️  ops/$f：内容一致但缺可执行位（ExecStop 会失败）→ chmod +x 修复"
      drift=1
    else
      echo "    ✅ ops/$f 一致（${want:0:12}）"
    fi
  done
  if [ "$drift" != 0 ]; then
    echo "    → 已漂移。同步命令（Air 上执行）："
    echo "      scp ops/{drain-before-stop.sh,inflight-count.py,safe-restart.sh} $MINI_HOST:/tmp/"
    echo "      ssh $MINI_HOST 'for f in drain-before-stop.sh inflight-count.py safe-restart.sh; do $MINI_LIMACTL copy /tmp/\$f $MINI_INSTANCE:/srv/h-platform/ops/\$f; done'"
  fi
}

# ══════════════════════════ Mini ══════════════════════════
deploy_mini() {
  step "Mini B2（Lima VM · systemd --user）"

  if [ "$CHECK_ONLY" = 1 ]; then
    echo "  VM meta: $(mini_vm_meta | cut -c1-12)"
    echo "  healthz: $(health_version "$MINI_HOST" "$MINI_HEALTH")"
    # 遗留目录只做提示，**不参与任何判定**——它常年停在 B1 时代的 commit 上，
    # 谁把它当线上版本读，就会得出"三通道不一致"的假故障。
    local native
    native="$(meta_commit "$MINI_HOST" "$MINI_NATIVE_DIR" 2>/dev/null | cut -c1-12 || true)"
    echo "  遗留源码树 $MINI_NATIVE_DIR meta: ${native:-（读不到）}（B1 残留，不参与判定）"
    check_mini_ops_drift
    return 0
  fi

  # ── 这条路已经死了，别再让它看起来能走 ──────────────────────────────
  # 旧实现把文件 scp 进 MINI_NATIVE_DIR，再 kickstart
  # com.hplatform.mini-bot.{runner,bridge}——那两个 launchd label 在 B2 割接时
  # 就注销了。跑下去的后果不是报错这么简单：文件已经落进遗留目录、meta 也已被
  # 改写成新 commit，然后才在重启那步炸。下一次体检读那个目录会看到"版本对上了"，
  # 而 VM 里一个字节都没变——一次失败的部署反而把体检骗过去了。
  # 验证通道（healthz 18775）是 VM 的 ssh 转发，压根观测不到宿主目录，
  # 所以它永远不会替你发现这件事。
  die "Mini B2 不能用本脚本部署（B2 割接后宿主 launchd 作业已注销，这条路会写坏遗留目录且不生效）。
    走 deploy/lima/ 的影子→割接流程，步骤见 deploy/lima/README.md：
      1) install-mini-b2-shadow.sh   （Air 侧 git archive + scp，Mini 禁止直连 GitHub）
      2) sync-mini-b2-state.sh shadow / verify-mini-b2-shadow.sh
      3) cutover-mini-b2.sh --confirm-cutover
    回滚：rollback-mini-b2.sh --confirm-rollback
    体检仍然可用：ops/deploy-sites.sh mini --check"

}

case "$TARGET" in
  dev198) deploy_dev198 ;;
  mini)   deploy_mini ;;
  both)   deploy_dev198; deploy_mini ;;
esac

echo
if [ "$CHECK_ONLY" = 1 ]; then
  echo "体检完成（未改动任何东西）"
  exit 0
fi

ok "部署完成：$SHORT"

# ── 上线公告（H-0029 缺的那一环）─────────────────────────────────────
# 需求要的是「每次有明确的新功能上线时**主动**发送」，而第一版只有发布工具、
# 触发靠人跑 --confirm-publish。这里把触发接进部署流程：
#   有 release-announcements/<线上契约版本>.json → 发；没有 → 静默不发。
# 放在部署成功之后，且脚本内部还会拿线上 healthz 的契约版本与仓库对撞——
# 部署没生效就拒绝公告，不能对用户宣布一个他还用不上的功能。
# 只在 dev198 参与本次部署时跑：publish 是控制面操作、与站点无关，跑一次就够。
case "$TARGET" in
  dev198|both)
    step "上线公告"
    ssh "$DEV_HOST" "cd $DEV_DIR && $DEV_NODE --env-file=.env ops/announce-release.mjs --health-url '$DEV_HEALTH'" \
      || die "公告触发失败（清单不合法或发布被拒）。代码已上线，只是公告没发出去——修清单后重跑本脚本即可，publish 幂等不会重发。"
    ;;
esac

echo
echo "⚠️  新增命令/分支还需**真机触发一次**才算验收——healthz 全绿证明不了它能跑。"
