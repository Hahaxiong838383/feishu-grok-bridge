# Active Plan — agent 流程加固（Plover/BrainPilot/成本）
- **Started:** 2026-07-17
- **Goal:** 落地外置 plan + Auditor + 工具预算熔断
- **Budget:** normal
- **Skill:** agent-self-improve
- **Phase:** verify

## Completed（不可改，只追加）
- [x] S1：ACTIVE_PLAN_TEMPLATE + _active-plan 规则 → 证据：plans/ACTIVE_PLAN_TEMPLATE.md
- [x] S2：agent-self-improve 扩写 plan/auditor/budget → 证据：.grok/skills/agent-self-improve/SKILL.md
- [x] S3：搬表 skill Step 5 Auditor 强化 → 证据：feishu-whiteboard-to-bitable/SKILL.md
- [x] S4：R16–R19 + SR-16–19 + AGENTS 自改进节 → 证据：BEHAVIORAL_RULES.md / SELF_REVIEW / AGENTS.md
- [x] S5：tool_budget_hint.py → 证据：scripts/tool_budget_hint.py

## Pending
- [ ] （无）用户未要求 git commit 时保持本地

## Replan log
| 时间 | 触发 | 改了哪些 Pending | 原因 |
|---|---|---|---|
| 2026-07-17 | 用户「开干」 | 本任务全量落地 | 论文三件套实现 |

## 熔断
- 同类工具失败 ≥ 3 → 停止重试
- 本任务档位 normal / 80% 预警

## 证据索引
- skill: agent-self-improve, feishu-whiteboard-to-bitable
- rules: R16–R19
