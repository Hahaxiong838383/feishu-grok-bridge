# Prompt / Skill 自迭代（Hermes 对齐 · 轻量实现）

参考：
- [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) — skill 创建、使用中改进、background review、curator
- [NousResearch/hermes-agent-self-evolution](https://github.com/NousResearch/hermes-agent-self-evolution) — DSPy+GEPA 离线进化（可选增强；本仓 v1 不强制依赖）

## 闭环

```
会话/桥接执行
  → friction.jsonl（失败、纠正、max_turns、用户口令）
  → mine → 候选主题
  → propose → proposals/*.md（待审）
  → 川哥确认 / AI 角色 apply
  → 写入 PROMPT.md | BEHAVIORAL_RULES | skills/
  → lineage/ 版本备份
```

## 命令

```bash
# 在 dev198
cd ~/feishu-grok-bridge
node scripts/evolve/mine-friction.mjs --days 7
node scripts/evolve/propose.mjs --role leader   # leader|pm|ai|all
node scripts/evolve/apply.mjs --file workspace/evolve/proposals/xxx.md --yes
node scripts/evolve/skill-extract.mjs --role pm --from-archive latest
node scripts/evolve/run-evolve.mjs --role all --dry-run
```

飞书口语（AI 身份）：
- `AI：跑一次自迭代`
- `AI：把最近纠正沉淀成规则`
- `产品：把这次打包工艺抽成 skill`

## 三角色路径

| 角色 | PROMPT | 规则/技能 |
|------|--------|-----------|
| leader | `workspace/leader/PROMPT.md` | `workspace/leader/BEHAVIORAL_RULES.md` · `workspace/leader/skills/` |
| pm | `workspace/PROMPT.md` | 全局 BEHAVIORAL_RULES + `.grok/skills/` |
| ai | `prompts/ai/PROMPT.md` | 仓内 skills + bridge 脚本 |
