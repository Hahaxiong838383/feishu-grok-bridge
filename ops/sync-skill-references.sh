#!/bin/bash
# 把 owner 侧 skill 的 references/ 同步到 L0（与用户 fork），补齐沙箱内外能力差（2026-07-30）
#
# 为什么需要：控制面的 skills-sync **只同步 SKILL.md，不管 references/**。而 lark-cli
# 官方 skill 的 SKILL.md 里大量 [xxx](references/xxx.md) 链接 —— L0 里那些文件不存在，
# 链接全是断的。实证：L0 lark-calendar 引用 4 个 references（suggestion 7.2KB /
# create 4.7KB / freebusy 3.9KB / agenda 2.3KB）全部缺失 → 沙箱内 Bot 只能凭
# SKILL.md 表格里的一行描述猜，这就是"约日程效果与 owner 差别很大"的直接原因。
#
# 安全：逐文件扫专属标记（ou_/omm_/人名/业务代号/内部规则编号），命中就**跳过并报告**，
# 绝不把 owner 的个人或公司内部信息同步进多租户共享层。
#
# 用法：bash ops/sync-skill-references.sh [--apply]   # 默认 dry-run
set -u
O=${OWNER_SKILLS:-/home/chuan/.grok/skills}
L=${L0_SKILLS:-/srv/h-platform/shared/skills}
FORKS=${FORK_ROOTS:-/srv/h-platform/users}
APPLY=${1:-}
# owner 自己维护、已单独脱敏处理过的，不要被 owner 原版覆盖
EXCLUDE_SKILLS="lark-schedule-collab"
# 专属标记：只拦**真实**标识与本地路径，不拦官方占位符。
# 判定收紧过程：初版用 ou_[a-zA-Z0-9]{10} 把官方示例 `omm_xxx` / `ou_…` 也拦了，
# 连约日程最需要的 lark-calendar-create.md 都被跳过。真实 open_id 是 32 位 hex，
# 占位符不是；内部规则编号（R23/R25）对用户 Bot 只是噪音、不算隐私，放行。
DIRTY='ou_[0-9a-f]\{32\}\|omm_[0-9a-f]\{16,\}\|川哥\|信阳\|P003\|mycc/'

PATCH_DIR=${PATCH_DIR:-$(cd "$(dirname "$0")/.." && pwd)/ops/l0-skill-patches}
copied=0; skipped_dirty=0; skipped_ex=0; forked=0; patched=0
echo "owner: $O"
echo "L0   : $L"
echo "模式 : ${APPLY:-dry-run（加 --apply 才真写）}"
echo

for s in $(ls "$O" 2>/dev/null); do
  [ -d "$O/$s/references" ] || continue
  case " $EXCLUDE_SKILLS " in *" $s "*) echo "－ $s: 在排除名单（已单独脱敏处理）"; skipped_ex=$((skipped_ex+1)); continue;; esac
  [ -d "$L/$s" ] || { echo "－ $s: L0 没有这个 skill，跳过 references"; continue; }

  for f in "$O/$s/references"/*; do
    [ -f "$f" ] || continue
    b=$(basename "$f")
    src="$f"
    # 补丁优先：脱敏版存在就用它，不再跳过（脏文件不该永久失去能力，
    # 该做的是脱敏一次、入库、以后自动用）
    if [ -f "$PATCH_DIR/$s/references/$b" ]; then
      src="$PATCH_DIR/$s/references/$b"
      echo "  ~ $s/$b —— 用 ops/l0-skill-patches 里的脱敏版"
      patched=$((patched+1))
    elif grep -q "$DIRTY" "$f" 2>/dev/null; then
      echo "  !! $s/$b —— 含专属标记且无脱敏补丁，**跳过**"
      echo "     补法：脱敏后放 ops/l0-skill-patches/$s/references/$b，再跑一次即可"
      skipped_dirty=$((skipped_dirty+1))
      continue
    fi
    if [ "$APPLY" = "--apply" ]; then
      mkdir -p "$L/$s/references"
      cp "$src" "$L/$s/references/$b"
      chmod 644 "$L/$s/references/$b"
    fi
    copied=$((copied+1))
  done
  [ "$APPLY" = "--apply" ] && echo "  ✓ $s: references → L0（$(ls "$O/$s/references" | wc -l) 个源文件）"
done

# 用户 fork 副本（沙箱内 L2 优先于 L0，fork 用户吃不到 L0 的 references）
if [ "$APPLY" = "--apply" ]; then
  for ud in "$FORKS"/*/.grok/skills; do
    [ -d "$ud" ] || continue
    uid=$(basename "$(dirname "$(dirname "$ud")")")
    for sd in "$ud"/*; do
      [ -d "$sd" ] || continue
      s=$(basename "$sd")
      [ -d "$L/$s/references" ] || continue
      case " $EXCLUDE_SKILLS " in *" $s "*) continue;; esac
      mkdir -p "$sd/references"
      cp "$L/$s/references"/* "$sd/references/" 2>/dev/null && forked=$((forked+1))
    done
    [ "$forked" -gt 0 ] && echo "  ✓ fork $uid: 已补 $forked 个 skill 的 references"
  done
fi

echo
echo "════ 统计 ════"
echo "  可同步文件: $copied（其中用脱敏补丁: $patched）"
echo "  含专属标记跳过: $skipped_dirty"
echo "  排除名单跳过的 skill: $skipped_ex"
[ "$APPLY" = "--apply" ] || echo "  （dry-run，未写入。确认无误后加 --apply）"
