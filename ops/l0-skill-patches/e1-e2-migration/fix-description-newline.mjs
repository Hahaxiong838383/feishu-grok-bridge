#!/usr/bin/env node
/**
 * 修「用户 Bot 的日程描述排版与 owner 不一致」（2026-07-30 晚，川哥三张截图对比）。
 *
 * 症状：owner Bot 的 description 是真实换行的分段结构；两个用户 Bot 的描述里
 * 全是**字面 `\n\n` 字符串**挤成一坨。
 *
 * 根因（取证）：owner 私有 SKILL.md 第 144 行给的是
 *   --description "$(cat /tmp/event_desc.txt)"
 * ——先把多行文本落文件、再用命令替换喂给 CLI，换行是**真实字节**。
 * 我 07-30 白天补 L0 时只搬了「描述要写什么」，把这个**怎么传**的手法丢了，
 * L0 只留 `--description "<目标、议程…>"` 占位符 → Bot 只能内联单行字符串 →
 * 想分段就塞 `\n`，而 bash 双引号不解析 `\n`，字面量被原样存进飞书。
 * （lark-calendar 的 references 是官方文档、两版一致、也没教多行，故不改那边正文。）
 *
 * 修三处：
 *   ① lark-schedule-collab §5：改成两步法 + 🔴 禁内联 `\n`
 *   ② lark-schedule-collab「标题与描述」：把传参纪律写进硬约束
 *   ③ lark-calendar：加一句指针（Bot 可能只加载这个基础 skill）
 * 附件模板骨架改成与 owner 对齐的分段式，由 push-skill-refs 通道单独发布。
 *
 * 用法：sudo -u h-control node fix-description-newline.mjs <--dry-run|--apply> <stamp>
 */
import fs from 'node:fs'
import crypto from 'node:crypto'

const F = '/srv/h-control/data/skills.json'
const [, , mode, stamp] = process.argv

const EDITS = [
  {
    key: 'lark-schedule-collab',
    old: `### 5. 创建或更新

\`\`\`bash
lark-cli calendar +create --as user \\
  --summary "<清晰主题>" \\
  --start "<ISO 8601 开始时间>" \\
  --end "<ISO 8601 结束时间>" \\
  --description "<目标、议程、负责人、交付物、风险>" \\
  --attendee-ids "<人员与会议室标识列表>"
\`\`\`

已有日程使用 \`+update\`，只修改用户要求的字段。复杂字段先读取 schema，再使用原生 patch；时间戳通过系统命令转换，不心算。`,
    new: `### 5. 创建或更新

🔴 **多行描述必须先落文件，再用命令替换传入——禁止把 \`\\n\` 写进命令行字符串。**
shell 双引号里的 \`\\n\` **不会**变成换行，会被原样存进飞书，日程详情里就是一坨
\`\\n\\n\`（用户一眼就能看出来）。正确做法固定两步：

\`\`\`bash
# 第 1 步：把描述按模板写进文件（真实换行；heredoc 用引号包住 EOF 防变量展开）
cat > /tmp/event_desc.txt <<'EOF'
【MODE】normal · 线下

B 背景
…

P2 计划卡
- 主责：… · 协作：…
EOF

# 第 2 步：用 $(cat …) 喂给 CLI —— 换行是真实字节
lark-cli calendar +create --as user \\
  --summary "<清晰主题>" \\
  --start "<ISO 8601 开始时间>" \\
  --end "<ISO 8601 结束时间>" \\
  --description "$(cat /tmp/event_desc.txt)" \\
  --attendee-ids "<人员与会议室标识列表>"
\`\`\`

已有日程使用 \`+update\`（描述同样走 \`--description "$(cat /tmp/event_desc.txt)"\`），
只修改用户要求的字段。复杂字段先读取 schema，再使用原生 patch；时间戳通过系统命令
转换，不心算。走原生 \`events.patch --data @file.json\` 时，JSON 里的 \`\\n\` 是**合法
转义**会被解析成真换行，这条路同样可用；但**纯文本 flag 上写 \`\\n\` 永远是错的**。`,
  },
  {
    key: 'lark-schedule-collab',
    old: `- **\`description\` 必须人话且可验收**，最少含：MODE + 线下/线上、B/R/O1/O2、
  P2（主责·协作 / 时段 / 步骤或行程 / 交付物 / 验收 / 风险含已知冲突）、一句小检。
  模板与示例见 [references/description-bro-p2.md](references/description-bro-p2.md)。
- 只建标题不写描述 = 没交代清楚，等于没做完。`,
    new: `- **\`description\` 必须人话且可验收**，最少含：MODE + 线下/线上、B/R/O1/O2、
  P2（主责·协作 / 时段 / 步骤或行程 / 交付物 / 验收 / 风险含已知冲突）、一句小检。
  模板与示例见 [references/description-bro-p2.md](references/description-bro-p2.md)。
- **排版即交付质量**：段落之间空一行、每个小节自带标题行（见模板骨架）。
  传参走 §5 的文件 + \`$(cat)\` 两步法，**命令行里出现 \`\\n\` 即为错误实现**。
- 回读验收时**必须确认描述里没有字面 \`\\n\`**：
  \`lark-cli calendar +get --as user --event-id <ID> | grep -c '\\\\n'\` 应为 0；
  命中就说明写成了字面量，改用两步法重写描述再回读。
- 只建标题不写描述 = 没交代清楚，等于没做完。`,
  },
  {
    key: 'lark-calendar',
    old: `   - **标题**：根据对话上下文自动生成（例如“沟通对齐”或“需求讨论”），如无法推断则默认为“会议”。`,
    new: `   - **标题**：根据对话上下文自动生成（例如“沟通对齐”或“需求讨论”），如无法推断则默认为“会议”。
   - **描述（多行）**：先把正文写进文件再用 \`--description "$(cat /tmp/event_desc.txt)"\` 传入；**禁止在命令行字符串里写 \`\\n\`**（shell 不解析，会被原样存进飞书）。结构化描述骨架与完整流程见 \`lark-schedule-collab\`。`,
  },
]

const j = JSON.parse(fs.readFileSync(F, 'utf8'))
for (const e of EDITS) {
  const rec = j.skills[e.key]
  if (!rec || rec.layer !== 'platform') {
    console.error(`!! ${e.key} 不在 platform 层`)
    process.exit(2)
  }
  if (!rec.content.includes(e.old)) {
    console.error(`!! ${e.key} 锚点不存在：${e.old.slice(0, 70).replace(/\n/g, '⏎')}…`)
    process.exit(3)
  }
  rec.content = rec.content.replace(e.old, e.new)
}
for (const key of ['lark-schedule-collab', 'lark-calendar']) {
  const rec = j.skills[key]
  rec.sha256 = crypto.createHash('sha256').update(Buffer.from(rec.content, 'utf8')).digest('hex')
  rec.size = Buffer.byteLength(rec.content, 'utf8')
  rec.updatedAt = new Date().toISOString()
  console.log(`✓ ${key} sha=${rec.sha256.slice(0, 12)} size=${rec.size}`)
}
if (mode !== '--apply') {
  console.log('(dry-run)')
  process.exit(0)
}
if (!stamp) {
  console.error('!! 需要 stamp')
  process.exit(9)
}
fs.copyFileSync(F, `${F}.bak-${stamp}`)
const tmp = `${F}.tmp-${stamp}`
fs.writeFileSync(tmp, JSON.stringify(j, null, 2), { mode: 0o600 })
fs.renameSync(tmp, F)
console.log(`== 已写盘，备份 .bak-${stamp}；调用方需 restart h-control`)
