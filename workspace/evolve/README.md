# Prompt / Skill 自迭代 + 主动顾问

参考：Hermes Agent 闭环学习 · hermes-agent-self-evolution · Ingot（A/B+晋升）

## 闭环（suggest-only）

```
任务 friction.jsonl
  → mine → propose → proposals/*.md（pending）
  → 【主动顾问】达阈值飞书卡片：收益/优劣势
  → 用户：同意进化 | 应用提案 | 跳过进化 | 评估进化
  → apply --yes + eval-skills → lineage 备份
```

**铁律：无人确认不 apply。**

## 飞书口语

| 你说 | 效果 |
|------|------|
| （自动/每日 timer） | 达门槛主动提醒 |
| 评估进化 | 强制出评估卡 |
| 同意进化 [管理/产品/AI] | mine+propose，不 apply |
| 应用提案 | apply 最新 pending + eval |
| 跳过进化 / 暂不 | 冷却 |

## 脚本

```bash
npm run evolve              # mine+propose+advisor 摘要
npm run evolve:eval         # P0 回归（8 项）
npm run evolve:curator      # dry-run；--yes 归档 draft>30d
npm run evolve:advisor      # 打分；--notify 推飞书；--force
node scripts/evolve/apply.mjs --file workspace/evolve/proposals/xxx.md --yes
```

## 三角色 PROMPT

| 角色 | 路径 |
|------|------|
| 管理 | `workspace/leader/PROMPT.md` |
| 产品 | `workspace/PROMPT.md` |
| AI | `prompts/ai/PROMPT.md` |

## 定时（systemd --user）

| Timer | 作用 |
|-------|------|
| grok-evolve-advisor.timer | 每日 ~09:30 评估+可选 notify |
| grok-evolve-curator.timer | 周日 03:30 curator |
| grok-evolve-weekly.timer | 周一 ~10:00 propose + notify |

单元文件：`~/.config/systemd/user/grok-evolve-*.{service,timer}`（仓内镜像 `deploy/systemd/`）

## 环境变量

| 变量 | 含义 |
|------|------|
| EVOLVE_ADVISOR_MIN_SCORE | 就绪分阈值，默认 4 |
| EVOLVE_ADVISOR_COOLDOWN_MS | 主动提醒冷却，默认 24h |
| EVOLVE_ADVISOR_ENABLE | 设 0 关闭任务后静默评估 |
| EVOLVE_WEEKLY_LLM | 周任务加 --llm |
| EVOLVE_NOTIFY_OPEN_ID | 提醒接收人 open_id |
