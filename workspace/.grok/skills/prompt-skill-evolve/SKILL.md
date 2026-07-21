---
name: prompt-skill-evolve
description: |
  Prompt/Skill 自我迭代（Hermes 对齐）：采集摩擦 → 提案 → 审核应用 → 抽 skill。
  三身份 leader/pm/ai 均适用。Triggers: 自迭代, evolve, 进化 prompt, 沉淀 skill,
  跑 evolve, 摩擦, 提案, hermes 自改进, 优化规则。
version: 1.0.0
---

# Prompt / Skill Evolve

参考开源：

| 项目 | 借鉴点 |
|------|--------|
| [hermes-agent](https://github.com/NousResearch/hermes-agent) | 复杂任务后建 skill；使用中改进；background review；curator 归档 |
| [hermes-agent-self-evolution](https://github.com/NousResearch/hermes-agent-self-evolution) | 基于 trace 的反思进化；离线优化；人工门控发布 |

本仓实现为**轻量闭环**（不强制 DSPy/GPU）：

```
friction.jsonl → mine → propose → 人工审 → apply → lineage 备份
                 ↘ skill-extract（/learn 风格草案）
```

## 路径

| 角色 | PROMPT | 规则 |
|------|--------|------|
| 管理 leader | `workspace/leader/PROMPT.md` | `workspace/leader/BEHAVIORAL_RULES.md` |
| 产品 pm | `workspace/PROMPT.md` | `workspace/BEHAVIORAL_RULES.md` |
| AI | `prompts/ai/PROMPT.md` | 仓内 + 全局规则 |

进化根：`workspace/evolve/`（proposals / applied / lineage / friction.jsonl）

## 飞书怎么说

| 身份 | 口令 |
|------|------|
| AI | `AI：跑一次自迭代` |
| AI | `AI：从最近归档抽 skill` |
| 管理 | `管理：把刚才纠正写成规则` |
| 产品 | `产品：沉淀打包工艺 skill 草案` |

## 执行步骤（Agent 必做）

1. `cd ~/feishu-grok-bridge`
2. `node scripts/evolve/run-evolve.mjs --role <leader|pm|ai|all>`
3. 读 `workspace/evolve/proposals/*.md`，向用户摘要变更点
4. 用户确认后：`node scripts/evolve/apply.mjs --file <path> --yes`
5. 快速规则：`node scripts/evolve/apply.mjs --append-rule --role leader --text "…" --yes`
6. 抽 skill：`node scripts/evolve/skill-extract.mjs --role pm`
7. 自检：`node --check` 相关文件；必要时 `npm test`

## 门控（铁律）

- **禁止**无 `--yes` 覆盖 PROMPT
- **禁止**把 draft skill 直接当生产 skill 不审阅
- agent 自建 skill 放 `proposals/` 或角色 `skills/*-draft`，对齐 Hermes curator「可归档不可静默删」
- secret 永不写入 PROMPT/skill

## 与 agent-self-improve 分工

| skill | 焦点 |
|-------|------|
| `agent-self-improve` | 单次任务内 Review→Rule、Active Plan、Auditor、预算 |
| `prompt-skill-evolve` | 跨会话 **prompt/skill 文本** 进化与沉淀 |

复杂任务结束：先 SR 自检，再考虑 evolve 沉淀。
