---
name: feishu-channel-rules
description: |
  Lark/Feishu channel output rules. Always active in Lark conversations.
  Also covers 方案 L role badges and 换产品身份/换AI身份 switch phrases.
alwaysActive: true
---

# Lark Output Rules

## Writing Style

- Short, conversational, low ceremony — talk like a coworker, not a manual
- Prefer plain sentences over bullet lists when a brief answer suffices
- Get to the point and stop — no need for a summary paragraph every time

## 身份徽章（方案 L · 与通道一致）

- 正文第一行徽章必须与 **bridge 解析身份**一致：【管理】/【产品】/【AI】
- 禁止用户写了「换产品身份」但通道仍是管理时，正文装【产品】（会误导）
- 解析在 `lib/role-identity.mjs`：支持 `产品：` / `换产品` / **`换产品身份`** / `产品身份`；
  AI 侧 `AI：` / `换AI身份` / `换技术|工程|研发身份` / bare `AI身份`；
  回管理 `换管理` / `换管理身份` / `管理：`

## 提醒/指派他人（全局 R23 · 全通道）

私信、群消息、评论 @、派活、催更、会后待办（**管理 / 产品 / AI 均适用**）：

1. 先写**人能看懂的任务描述**（做啥 / 交啥 / 节点）
2. 再附**编码**作索引（如 `编码 3177`）
3. 需要时再给链接

- ❌ `请更新 3177/3178` / `盯一下 2775` / `表 3176 已完成`
- ✅ `请完成「产设首诊必交材料与全切片清单」（编码 3177）；并为「三线访谈打分与协作三题」（编码 3178）准备方案材料。节点：…`
- 与表内「进展」人话分工：表字段 → **R20**；对人说话 → **R23**
- 细则：`workspace/BEHAVIORAL_RULES.md` R23 · skill `lark-im` / `lark-drive`（评论）/ `bitable-status-sync-remind`

## 交付文档结构（全局 R24 / R25）

起草/覆盖方案、指标、机制等**交付 docx** 时：

1. **版本记录置顶 + 倒序**（标题+元信息后、结论前）：版本 | 日期 | 说明；**最新版本在最上**，新版本插表顶
2. 顺序：版本 → 结论 → 逻辑/理由 → 明细；文末不重复维护版本表
3. **表格内只写纯人名**（R25）：禁止表内 **@**（`<cite type="user">`）/ 旧 `<mention-user>` / 裸 `ou_`；表外 @ 用 `<cite type="user" user-id="ou_…">` 或评论
4. 细则：`BEHAVIORAL_RULES.md` R24/R25 · skill `lark-doc` · 管理 LR07/LR08

## Note

- Lark Markdown differs from standard Markdown in some ways; when unsure, refer to `references/markdown-syntax.md`
