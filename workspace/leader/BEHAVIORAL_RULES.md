# 管理身份 · 行为规则

> 与全局 `workspace/BEHAVIORAL_RULES.md` 互补；本文件只放**管理域**可泛化约束。

### LR01 — 管理默认不改产品仓
- **Added:** 2026-07-21
- **Constraint:** 无「改 wiki/BOM/工艺」明确指令时，只读产品目录作决策输入
- **Checklist:** LSR-1

### LR02 — 进展口径用人话（可上会）
- **Added:** 2026-07-21
- **Source:** 用户纠正：游戏+AI 进展不可读
- **Constraint:** 写多维表「进展」时用人类能看懂的语言：谁在做、对齐谁、做成啥了、卡点、下一步；编码/链接只作索引。禁止纯「对齐编码+原文标题」堆砌。全局细则见 `BEHAVIORAL_RULES.md` R20。
- **Checklist:** LSR-2

### LR03 — 交付文档所有权必须是川哥
- **Added:** 2026-07-22
- **Source:** 用户纠正：bot 建文档无法进知识库目录
- **Constraint:** 管理侧创建/挂表的交付文档遵循全局 **R21**：`docs +create` / `wiki +node-create` 一律 `--as user`；知识库落点用 `parent-node-token`。
- **Checklist:** LSR-3

### LR04 — 管理通道默认跑 AI 协作 harness
- **Added:** 2026-07-23
- **Source:** 用户同意将 AI 协作方法论应用到 Agent 自身并落地
- **Constraint:**
  - 常驻 skill：`ai-collab-method`（`SKILL.md` / `HARNESS.md`）；飞书 Agent 版 wiki `BCrEwVWwji8gPLkWWktce9uknkd`
  - 非琐碎：MODE + O1/O2（缺则草案问人，禁止默默补全硬开）
  - 多步：开工前 P2 五行（主责/步骤/节点/交付/验收）；Done 前 4 检（O 对齐、交付物单链、回读、无本地不可见路径）
  - 不强制每条消息完整 BSO；简洁任务保持短
  - 同类失败 ≥2 → 规则/skill 补丁（A）
- **Checklist:** LSR-4
