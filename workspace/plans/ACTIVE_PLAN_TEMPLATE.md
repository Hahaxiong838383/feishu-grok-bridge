# Active Plan 模板（Plover 式 · 计划外置）

> 多步任务开始时复制为 `plans/_active-plan.md`（或主题 slug）。  
> **Completed 冻结**：已勾完成的步骤禁止静默改写；纠正只改 **Pending**。  
> 阶段建议：`perceive → retrieve → act → verify`（模块化流水线）。

```markdown
# Active Plan — <任务一句话>
- **Started:** YYYY-MM-DD HH:mm
- **Goal:** …
- **Budget:** simple | normal | heavy
- **Skill:** <优先 skill 名，skills-first>
- **Phase:** perceive | retrieve | act | verify

## Completed（不可改，只追加）
- [x] S1：…  → 证据：<rec_id / 路径 / 命令结果摘要>
- [x] S2：…

## Pending（可改 / 可 replan）
- [ ] S3：…
- [ ] S4：Auditor 回读 …
- [ ] S5：更新 plans/*-bitable 或 handoff

## Replan log（局部重规划，禁止整段抹掉 Completed）
| 时间 | 触发 | 改了哪些 Pending | 原因 |
|---|---|---|---|
| | 用户纠正 / 工具失败≥N / 卡住 | | |

## 熔断
- 同类工具失败 ≥ **3** → 停止重试，汇报阻塞
- 本任务工具调用软上限：**simple 15 / normal 40 / heavy 80**（超限先问用户或收束）

## 证据索引
- L0/L1/…：
- 权威 plan：
```
