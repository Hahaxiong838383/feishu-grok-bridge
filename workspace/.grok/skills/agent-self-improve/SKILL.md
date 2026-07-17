---
name: agent-self-improve
description: |
  执行型 Agent 自改进三件套：Review→Rule 闭环、MemCon 式记忆访问策略、会话末记忆去碎片化。
  在多步任务、飞书搬表、用户纠正、续聊、收尾/handoff 时加载。Triggers: 自检, 晋升规则,
  纠正写入, memory policy, defrag, 会话末整理, self-improve.
---

# Agent Self-Improve（P0 落地）

工作区锚点（cwd = `feishu-grok-bridge/workspace`）：

| 文件 | 用途 |
|---|---|
| `BEHAVIORAL_RULES.md` | 累积行为规则（棘轮） |
| `SELF_REVIEW_CHECKLIST.md` | 提交前自检 |
| `plans/SESSION_HANDOFF_TEMPLATE.md` | 可重生快照模板 |
| `scripts/session_defrag.py` | plans 去碎片扫描 |

## 1. Review → Rule 闭环

**何时晋升：** 用户纠正可泛化错误类；同一坑第二次出现；生产事故。

**动作：**
1. 打开 `BEHAVIORAL_RULES.md`，取下一 `Rxx` 号。
2. 按模板追加（Source / Trace / Scope / Constraint / Anti-pattern / Correct / Checklist）。
3. 若为通道级铁律，**同步一句**进 `AGENTS.md`「行为规则」节（保持短）。
4. 需要进 skill 流程的，改对应 `SKILL.md`（如 `feishu-whiteboard-to-bitable`）。
5. 收尾时 SR-11 打勾。

**不晋升：** 一次性笔误、仅本次 record_id、用户未确认的猜测。

## 2. 记忆访问策略（MemCon 启发式）

每个任务开始时，先判定状态再取记忆：

| 状态 | 动作 | 参数建议 |
|---|---|---|
| 简单单步 / 问候 / 与历史无关 | **NoOp** | 不调 memory_search |
| `plans/*` 有主题匹配 | **PlanInject** | 先 `read_file` 该 plan，再动手 |
| 续聊「继续/还有问题」 | **PlanInject + 浅检索** | plan + 可选 memory 1 条 |
| 陌生大任务 | **Retrieve 浅** | skill + 1 次 memory_search，top 相关即可 |
| 连续失败 ≥2 / stuck | **Re-Retrieve** | 换 query、换 skill、换 bot/user |
| 记忆明显脏/重复 | **Consolidate** | 跑 defrag 或合并 plan 段落 |
| 过时 handoff / 失效 rec | **Forget** | 标注过期，不写入新上下文 |

**禁止：** 无差别把 MEMORY 全文塞进上下文；忽略已有 `plans/*-bitable.md` 重头摸索。

## 3. 会话末 Defrag + 可重生快照

**触发：** 用户说先到这/下次继续；长任务告一段落；compaction 风险高。

**动作：**
1. 跑 `python3 scripts/session_defrag.py`（只报告，默认不删文件）。
2. 合并重复结论进**一个**权威 plan；旧段落标 `> 已迁移至 …`。
3. 写 handoff（ai-memory handoff **或** `plans/_active-handoff.md`）仅含：
   - 目标一句话
   - 关键 base/table/record_id
   - 未完成步骤（有序）
   - 阻塞 / 待用户确认
4. 若有新规则，已写入 `BEHAVIORAL_RULES.md`。

## 4. 与其它 skill 关系

- 飞书搬表：先 `feishu-whiteboard-to-bitable`，再用本清单 SR-5/6/7。
- 永久 wiki：仅用户明确「记住」时用 `ai-memory-durable-pages`。
- 单次交接：`ai-memory-handoff`；内容遵循 R15 精简。
