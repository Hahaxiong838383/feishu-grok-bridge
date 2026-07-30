#!/bin/bash
# 任务3：反向同步——把 L0 先加的 sheets 写入/标红配方补回 owner 侧（2026-07-30）
# 对等是双向的：L0 lark-sheets 289 行 > owner 196 行，缺的是今天在 L0 补的写入能力。
set -u
O=/home/chuan/.grok/skills/lark-sheets/SKILL.md
L=/srv/h-platform/shared/skills/lark-sheets/SKILL.md
MARK='## 写入与样式（标红）实操 —— 必读'

[ -f "$O" ] && [ -f "$L" ] || { echo "!! 文件缺失"; exit 2; }
echo "owner $(wc -l < "$O") 行 / L0 $(wc -l < "$L") 行"

if grep -qF "$MARK" "$O"; then echo "== owner 已有该段，幂等跳过"; exit 0; fi
grep -qF "$MARK" "$L" || { echo "!! L0 里找不到锚点，终止"; exit 3; }

# 从锚点提取到文件末尾（L0 的写入配方是追加在末尾的）
START=$(grep -nF "$MARK" "$L" | head -1 | cut -d: -f1)
TOTAL=$(wc -l < "$L")
echo "提取 L0 第 $START~$TOTAL 行（$((TOTAL-START+1)) 行）"

cp "$O" "$O.bak-$(date +%Y%m%dT%H%M%S)"
{
  printf '\n'
  sed -n "${START},${TOTAL}p" "$L"
} >> "$O"

echo "== owner 现 $(wc -l < "$O") 行"
echo "=== 校验：关键要点都在 ==="
for pat in '写入与样式（标红）实操' 'cells-set-style' '只认' '照抄即可用' 'print-schema'; do
  n=$(grep -cF "$pat" "$O")
  [ "$n" -ge 1 ] && echo "  OK   含「$pat」" || echo "  MISS 缺「$pat」"
done
