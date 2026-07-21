---
name: prompt-skill-evolve
description: |
  Prompt/Skill 自我迭代 + 主动进化顾问（Hermes/Ingot 对齐）。
  达门槛主动提醒收益/利弊，用户回复同意进化/应用提案/跳过。
  Triggers: 自迭代, evolve, 同意进化, 应用提案, 跳过进化, 评估进化, 进化就绪
version: 1.1.0
---

# Prompt / Skill Evolve + 主动顾问

## 闭环

`friction.jsonl → mine → propose → apply(--yes) → eval`（门控）

## Suggest-only 铁律
- **禁止**无人确认自动 apply
- 主动提醒只展示收益/优劣势，**拍板权在川哥**

## 飞书口语
| 你说 | 系统 |
|------|------|
| （自动）达门槛 | 主动卡片：收益/优劣势/怎么回 |
| **评估进化** | 强制出一版评估卡片 |
| **同意进化** [管理/产品/AI] | mine+propose，仍不 apply |
| **应用提案** | apply 最新 pending + **eval-skills** |
| **跳过进化** | 冷却，少打扰 |

## 脚本
```bash
npm run evolve:eval          # P0 回归
npm run evolve:curator       # dry-run；--yes 归档 draft
npm run evolve:advisor       # 打分；--notify 推飞书
npm run evolve -- --role all
node scripts/evolve/apply.mjs --file … --yes
```

## P0/P1
- eval-skills：PROMPT/skill 结构 + 无 secret + apply 门控
- curator：draft 超过 30 天 → `evolve/archive/skills/`（可恢复）
- advisor：摩擦阈值 + 冷却；任务结束后静默评估
