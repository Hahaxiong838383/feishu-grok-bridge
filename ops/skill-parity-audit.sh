#!/bin/bash
# owner(沙箱外) ↔ L0(沙箱内共享) skill 能力对账（2026-07-30 起例行）
#
# 规则：沙箱内用户使用 skills 的效果必须与 owner Bot 一致。允许的差异只有
# 凭据来源、沙箱边界、隐私脱敏；**不允许**"owner 会做而用户 Bot 不会做"。
#
# 用法：bash ops/skill-parity-audit.sh [--verbose]
# 输出三段：owner 独有 / L0 独有 / 同名但内容不同（按行数差排序，差得多的优先审）
set -u
O=${OWNER_SKILLS:-/home/chuan/.grok/skills}
L=${L0_SKILLS:-/srv/h-platform/shared/skills}
VERBOSE=${1:-}

[ -d "$O" ] || { echo "!! owner skills 目录不存在: $O"; exit 2; }
[ -d "$L" ] || { echo "!! L0 skills 目录不存在: $L"; exit 2; }

echo "owner: $O"
echo "L0   : $L"
echo

echo "════ ① owner 独有（用户 Bot 完全没有这个能力）════"
comm -23 <(ls "$O" | sort) <(ls "$L" | sort) | while read -r s; do
  n=$(wc -l < "$O/$s/SKILL.md" 2>/dev/null || echo '?')
  printf "  %-34s %s 行\n" "$s" "$n"
done
echo "  （逐个判断：通用能力→脱敏后补进 L0；个人/公司专属→保留 owner 侧）"
echo

echo "════ ② L0 独有（平台层特有，通常正常）════"
comm -13 <(ls "$O" | sort) <(ls "$L" | sort) | sed 's/^/  /'
echo

echo "════ ③ 同名但内容不同（按行数差降序，差得多的先审）════"
printf "  %-34s %8s %8s %7s\n" SKILL owner L0 差
comm -12 <(ls "$O" | sort) <(ls "$L" | sort) | while read -r s; do
  a="$O/$s/SKILL.md"; b="$L/$s/SKILL.md"
  [ -f "$a" ] && [ -f "$b" ] || continue
  ma=$(md5sum "$a" | cut -d' ' -f1); mb=$(md5sum "$b" | cut -d' ' -f1)
  [ "$ma" = "$mb" ] && continue
  na=$(wc -l < "$a"); nb=$(wc -l < "$b")
  printf "%07d|  %-34s %8s %8s %+7s\n" $(( na > nb ? na - nb : nb - na )) "$s" "$na" "$nb" "$(( nb - na ))"
done | sort -rn | cut -d'|' -f2-
echo
echo "  ⚠️ 行数差 ≥10 的重点审：很可能是**整段能力缺失**（本次 lark-schedule-collab"
echo "     差 139 行 = 时间换算/patch/邀人/回读/汇报/多日行程/反模式全缺）。"
echo "  ⚠️ 行数差 1~2 行多为 frontmatter 或末尾差异，通常无碍，但别默认无碍。"

echo
echo "════ ④ references 子目录缺失检查（skills-sync 只同步 SKILL.md，不管 references）════"
for s in $(ls "$O"); do
  [ -d "$O/$s/references" ] || continue
  if [ -d "$L/$s/references" ]; then
    ca=$(ls "$O/$s/references" | wc -l); cb=$(ls "$L/$s/references" | wc -l)
    [ "$ca" != "$cb" ] && printf "  ~ %-30s owner %s 个 / L0 %s 个\n" "$s" "$ca" "$cb"
  else
    printf "  !! %-30s owner 有 references，L0 **完全没有** → skill 里的引用会指向空\n" "$s"
  fi
done
echo "  （L0 的 references 必须手工放：控制面只管 SKILL.md 正文）"

if [ "$VERBOSE" = "--verbose" ]; then
  echo
  echo "════ ⑤ 详细 diff（章节标题级）════"
  comm -12 <(ls "$O" | sort) <(ls "$L" | sort) | while read -r s; do
    a="$O/$s/SKILL.md"; b="$L/$s/SKILL.md"
    [ -f "$a" ] && [ -f "$b" ] || continue
    [ "$(md5sum "$a" | cut -d' ' -f1)" = "$(md5sum "$b" | cut -d' ' -f1)" ] && continue
    d=$(diff <(grep -E '^#{1,3} ' "$a") <(grep -E '^#{1,3} ' "$b") | head -12)
    [ -n "$d" ] && { echo "── $s ──"; echo "$d" | sed 's/^/   /'; }
  done
fi
