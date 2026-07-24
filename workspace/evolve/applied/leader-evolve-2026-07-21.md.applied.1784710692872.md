# Applied

- at: 2026-07-22T08:58:12.872Z
- role: leader
- prompt: /home/chuan/feishu-grok-bridge/workspace/leader/PROMPT.md
- bak: /home/chuan/feishu-grok-bridge/workspace/evolve/lineage/PROMPT.md.1784710692869.bak

---

---
id: leader-evolve-2026-07-21
role: leader
status: pending
created: 2026-07-21T07:43:31.392Z
targets:
  - workspace/leader/PROMPT.md
  - workspace/leader/BEHAVIORAL_RULES.md
source: hermes-style-template
---

# 提案：leader 身份 Prompt/规则进化

## 证据（trace）

- 主题 **execution_failures** ×5

## 建议变更（待审）

### A. PROMPT.md 增量
- [ ] 在「必须」中增加：交付前列出 **证据路径/id**（对齐 Hermes Auditor）
- [ ] 在「禁止」中增加：同一失败模式连续 2 次必须换策略或熔断汇报
- [ ] 强调：管理身份默认只读产品仓

### B. BEHAVIORAL_RULES 候选
- [ ] 若用户纠正可泛化：追加 Rxx/LRxx（Source=用户纠正，Trace=本周会话）
- [ ] 不晋升一次性笔误

### C. Skill（可选）
- [ ] 若同一流程 ≥2 次成功：用 skill-extract 生成 `skills/` 草案，经审核再启用

## 应用方式

```bash
# 审阅后
node scripts/evolve/apply.mjs --file workspace/evolve/proposals/leader-evolve-2026-07-21.md --yes
```

## 不做
- 不自动改生产 PROMPT（无 --yes）
- 不引入 GPU/DSPy 依赖（可选后续接 hermes-agent-self-evolution）
