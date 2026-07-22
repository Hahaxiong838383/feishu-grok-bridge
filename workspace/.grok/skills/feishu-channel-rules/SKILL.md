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

## Note

- Lark Markdown differs from standard Markdown in some ways; when unsure, refer to `references/markdown-syntax.md`
