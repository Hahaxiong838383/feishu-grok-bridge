#!/bin/bash
# 任务2：给差异 ≥9 行的 skill 出"缺失段落"报告（只列 L0 缺的标题行 + 各段行数 + 脏词数）
# 目的：让我批量判断"通用能力该补"还是"个人专属该留"，避免把上万行原文读进上下文
O=/home/chuan/.grok/skills
L=/srv/h-platform/shared/skills
DIRTY='ou_[0-9a-f]\{32\}\|omm_[0-9a-f]\{16,\}\|川哥\|信阳\|P003\|mycc/\|CD83'

for s in feishu-mcp feishu-channel-rules lark-whiteboard lark-drive lark-im lark-wiki lark-doc; do
  a="$O/$s/SKILL.md"; b="$L/$s/SKILL.md"
  [ -f "$a" ] && [ -f "$b" ] || { echo "!! $s 缺文件"; continue; }
  echo "════════════════ $s  owner $(wc -l < "$a") / L0 $(wc -l < "$b") ════════════════"
  # owner 有而 L0 没有的标题
  miss=$(comm -23 <(grep -E '^#{2,4} ' "$a" | sed 's/[[:space:]]*$//' | sort) \
                  <(grep -E '^#{2,4} ' "$b" | sed 's/[[:space:]]*$//' | sort))
  if [ -z "$miss" ]; then
    echo "  （标题级无差异——差异在正文内部，需逐行看）"
    diff <(grep -vE '^\s*$' "$a") <(grep -vE '^\s*$' "$b") | grep '^<' | head -6 | cut -c1-150 | sed 's/^/    /'
  else
    echo "$miss" | while IFS= read -r h; do
      [ -z "$h" ] && continue
      # 该段在 owner 里的行数与脏词数
      ln=$(grep -nF "$h" "$a" | head -1 | cut -d: -f1)
      nxt=$(awk -v s="$ln" 'NR>s && /^#{2,4} /{print NR; exit}' "$a")
      [ -z "$nxt" ] && nxt=$(( $(wc -l < "$a") + 1 ))
      body=$(sed -n "${ln},$((nxt-1))p" "$a")
      d=$(printf '%s' "$body" | grep -c "$DIRTY" || true)
      printf "  缺 %-46s %3s 行  脏词 %s\n" "$(echo "$h" | cut -c1-46)" "$((nxt-ln))" "${d:-0}"
    done
  fi
done
