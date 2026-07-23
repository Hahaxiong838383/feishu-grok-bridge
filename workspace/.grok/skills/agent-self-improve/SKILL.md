---
name: agent-self-improve
description: |
  执行型 Agent 自改进：Review→Rule、MemCon 记忆策略、会话 Defrag、
  Plover 式外置 plan、BrainPilot 式 Auditor 回读、成本感知工具预算/熔断。
  Triggers: 自检, 晋升规则, 纠正写入, memory policy, defrag, active-plan,
  auditor, 预算, 熔断, self-improve.
---

# Agent Self-Improve

工作区锚点（cwd = `feishu-grok-bridge/workspace`）：

| 文件 | 用途 |
|---|---|
| `BEHAVIORAL_RULES.md` | 累积行为规则（棘轮） |
| `SELF_REVIEW_CHECKLIST.md` | 提交前自检 |
| `plans/ACTIVE_PLAN_TEMPLATE.md` | 多步任务外置 plan（Plover） |
| `plans/SESSION_HANDOFF_TEMPLATE.md` | 可重生快照 |
| `scripts/session_defrag.py` | plans 去碎片扫描 |
| `scripts/tool_budget_hint.py` | 工具预算提示（advisory） |

## 0. Skills-first（BrainPilot）

非平凡任务（写飞书、多文件改、跨系统）开始前：

1. 匹配并 **load 对应 skill**（如 `feishu-whiteboard-to-bitable`、`lark-base`）。
2. 禁止跳过 skill 直接「凭印象」写表/写字段。
3. 有匹配 `plans/*` → **PlanInject**（先读再动手）。

## 1. Review → Rule 闭环

**何时晋升：** 用户纠正可泛化错误类；同一坑第二次出现；生产事故。

**动作：**
1. 打开 `BEHAVIORAL_RULES.md`，取下一 `Rxx` 号。
2. 按模板追加（Source / Trace / Scope / Constraint / Anti-pattern / Correct / Checklist）。
3. 通道级铁律同步一句进 `AGENTS.md`。
4. 需进流程的改对应 `SKILL.md`。
5. 收尾 SR-11 打勾。

**不晋升：** 一次性笔误、仅本次 record_id、用户未确认的猜测。

## 2. 记忆访问策略（MemCon）

| 状态 | 动作 |
|---|---|
| 简单单步 / 问候 | **NoOp** memory |
| 有 `plans/*` 匹配 | **PlanInject** |
| 续聊 | PlanInject + 可选浅检索 |
| 陌生大任务 | skill + 最多 1 次 memory_search |
| 失败 ≥2 / stuck | **Re-Retrieve**（换 query/skill/身份） |
| 记忆脏 | **Consolidate**（defrag） |
| 过时 handoff | **Forget** |

## 3. 外置 Active Plan（Plover）

**触发：** 预计 ≥3 工具步、或写多维表/批量 API、或用户说「开干/继续大任务」。

**动作：**
1. 从 `plans/ACTIVE_PLAN_TEMPLATE.md` 复制/更新 `plans/_active-plan.md`。
2. 步骤分 **Completed / Pending**；完成一步只追加到 Completed + 证据（rec_id/路径）。
3. **禁止**改写 Completed 文案或假装未做；用户纠正 → **Replan log** + 只改 Pending。
4. Phase：`perceive → retrieve → act → verify`；卡在 verify 不得盲目再 act。
5. 中断时：Pending 收成 handoff（R15）。

## 4. Auditor 回读（BrainPilot）

写操作交付前 **必须** 独立验真（可与执行同会话，但不得跳过）：

| 写了什么 | Auditor 动作 |
|---|---|
| 多维表记录 | `+record-get` 或 list 子树；核对前缀/父子/承接里程碑/人数 |
| 批量创建 | 抽查 ≥1 条 L1 + ≥1 条 L2 + ≥1 条 L3 |
| 文档/消息 | 确认 API ok + 关键字段非空 |
| 声称「已完成」 | 证据索引里有可复查 id/路径 |
| 接口/技术交付 wiki | 回读正文 needles（类名/路径/API）+ 表「交付物」wiki 链 + 状态/进展/完成日 |

**失败：** 不得报完成；修 Pending 或熔断汇报。  
飞书搬表完整清单见 `feishu-whiteboard-to-bitable` Step 5。

**源码→接口文档交付（管理 1967 样板）**

1. 先读 P2 任务编码/record_id/父里程碑，再读源码契约（优先 `contract/` + CLI + HTTP 契约 docs）
2. 本地底稿落 `leader/exports/<编码>_*.md`；wiki 挂业务父目录（KidsBench→W2 `GTKcwjoxWijCdCkbdMkcYbsznxj`）
3. `--as user` 建节点 + 相对路径 `@content` 写正文；表 `+record-upsert` 写交付物/进展/状态
4. 本机非 git 检出时注明 GitHub 主仓路径，勿谎称已 diff 远程

## 5. 工具预算与熔断（成本感知）

| 档位 | 软上限（工具调用） | 同失败熔断 |
|---|---|---|
| simple | 15 | 同类失败 2 次停 |
| normal | 40 | 3 次停 |
| heavy | 80 | 3 次停 |

- 可选：`python3 scripts/tool_budget_hint.py normal --used N`
- 超限：停止扩大探索，做 verify/handoff 或问用户。
- 长尾（权限/DNS/rate limit）：指数退避 1～2 次后熔断说明，禁止死循环。
- **延迟 vs 预算**：桥接 TTFT（Quicksilver：rules 缓存/并行发卡/debounce）≠ 工具环耗时；体感优化别当成「少做工具就能加速任务」。清单见 `plans/quicksilver-speed-map.md`。

## 6. 会话末 Defrag

1. `python3 scripts/session_defrag.py`
2. 合并重复 plan；handoff 精简
3. 新规则写入 `BEHAVIORAL_RULES.md`

## 7. 与其它 skill

- 搬表：`feishu-whiteboard-to-bitable`（含 Auditor Step 5）
- 永久 wiki：仅用户明确「记住」→ `ai-memory-durable-pages`
- 交接：`ai-memory-handoff` / `SESSION_HANDOFF_TEMPLATE.md`

## 6. 跨会话 Prompt/Skill 进化（Hermes 对齐）

单次任务内规则晋升用上文 §1；**跨会话**文本进化用 skill **`prompt-skill-evolve`**：

```bash
node scripts/evolve/run-evolve.mjs --role leader|pm|ai|all
node scripts/evolve/apply.mjs --file workspace/evolve/proposals/….md --yes
```

- 摩擦自动写 `workspace/evolve/friction.jsonl`（bridge 任务成功/失败）
- 角色 PROMPT 路径见 `workspace/evolve/README.md`
- 禁止无审核自动覆盖生产 skill
