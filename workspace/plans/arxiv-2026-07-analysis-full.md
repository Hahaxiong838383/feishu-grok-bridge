# 论文细读：MAS-IB + SkillCorpus → 本系统收益（2026-07-20）

来源全文：`arxiv.org/html/2607.16133v1`、`arxiv.org/html/2607.15557v1`（非仅 abstract）。

---

## 1) When Do Multi-Agent Systems Help? An Information Bottleneck Perspective

**arXiv:2607.16133** · Yu et al. · [code: divelab/MAS-SAS]

### 问题

LLM-MAS 实证忽好忽坏：有研究称模型变强后 MAS 增益消失，或增益只是算力。缺统一机制。

### 机制（原文）

1. **信息组织差异**：SAS = 单共享上下文累积推理；MAS = 局部上下文 + **有界 relay 消息**。
2. **等价性**：relay 带宽无限时，MAS 可传全量上游上下文 **精确仿真 SAS** → 拆人本身不是增益来源。
3. **非平凡效应来自压缩**：去掉上游噪声（利） vs 丢掉下游任务相关信息（害）。
4. **IB 形式化**：每级 relay 为瓶颈；有效参数 **β** 随下游模型能力上升 → 压缩收益变小、丢信息代价变大。
5. **增益条件**：context reduction 收益 **>** capability-weighted relay loss；relay **near-sufficient** 时帮助明显（弱模型更受益）；丢关键信息时增益缩水或反转（强模型更易伤）。
6. **实验设计**：SAS / SAS-contextflow（同分解共享上下文）/ MAS 对照，隔离「分解」与「隔离+压缩」；5 基准 × 3 模型尺度共 18 组。

### 对本系统（feishu-grok-bridge + 执行型 Grok）收益

| 类型 | 内容 | 价值 |
|------|------|------|
| **原则（高）** | 默认保持 **单 Agent 执行**；不要为「多智能体」而拆 | 避免无效通胀 |
| **原则（高）** | 现有 **per-session 队列并行** 是资源隔离，不是 MAS；勿混为一谈 | 架构语义清晰 |
| **工程（中）** | 上下文压缩点（debounce 合并、history window、卡片摘要、session 轮转归档）都是 **relay/IB**；必须保留任务相关字段 | 防「摘要丢关键约束」 |
| **工程（中）** | 若未来真拆 worker：强制 **结构化 handoff 检查表** + 与「同分解单上下文」对照测 | 可证伪 |
| **暂缓** | 飞书多 Bot 编排 / 复杂 planner-worker 图 | 强模型 + 执行型场景 IB 预测增益有限 |

**结论：** 对「我」的最大收益是 **决策刹车**：多 Agent 只有在信息粒度超单上下文处理上限、且通信能近充分保真时才值得；否则优化 **单会话上下文卫生 + 工具/skill** 更划算。

---

## 2) SkillCorpus: Open Skill Ecosystem

**arXiv:2607.15557** · Wang et al.

### 问题

社区 `SKILL.md` 海量但碎片、冗余、质量不均；装进 Agent 后实任务是否涨分未知。

### 机制（原文）

1. 爬取 ~**821k** → 多级漏斗（解析/长度/双层去重/LLM 质检/安全与许可证门）→ **~96,401** 活动集。
2. **16 类 taxonomy** + 三面质量：**utility / robustness / safety**（安全含硬门：注入、危险执行、凭据等）。
3. **检索 + 选择栈**（细调 embedding + LLM selector 读全文再注入）。
4. 三基准（SkillsBench / GDPVal / QwenClawBench）× 双 harness × 双 backbone；SkillsBench 量级约 **+7.5pp**（最强 cell 更高）。
5. **Ablation**：只换 off-the-shelf 检索或换 raw 语料，增益都明显掉 → 策展与检索 **都必要**。
6. **双边界**：
   - **Coverage**：库无覆盖则 Δ→0（补供给/生成，不是只调 ranker）。
   - **Harness**：同 skill 注入，Raven 执行–验证环强于 OpenClaw 时增益差一截 → skill 效用是 **语料×执行壳** 联合属性。

### 对本系统收益

| 类型 | 内容 | 价值 |
|------|------|------|
| **原则（高）** | skills-first 正确；但要 **质量门** 与 **去冗余** | 防 skill 通胀 |
| **工程（高）** | 新 skill：trigger 清晰（utility）、body 兑现（robustness）、无泄密/危险默认（safety） | 直接可做 |
| **工程（中）** | description 触发词 = 轻量索引；缺域覆盖就写 skill，不指望「多装几个」 | 对齐 coverage boundary |
| **工程（高）** | **Harness 优先**：P0～P3 通道（队列/stop/media/health）决定 skill 能否变结果 | 与我们已做改造同构 |
| **暂缓** | 自建 10 万级 SkillCorpus 爬虫 | 个人/单租户 ROI 低 |

**结论：** 对「我」的最大收益是 **Skill 中间层方法论**：质量三面 + 覆盖边界 +「先修 harness 再堆 skill」。与已做的 agent-self-improve / lark-* skill 体系同向。

---

## 3) 与先前细读（OpenClaw / Hermes）对照的经验教训

| 阶段 | 当时做了什么 | 教训 |
|------|----------------|------|
| 取证 | 读 OpenClaw/Hermes 飞书通道源码，非二手博客 | **全文/全模块** 才有权写「对齐」 |
| 映射 | 差距表：dedupe/队列/sessionKey/@bot/… | 映射到 **本仓路径** |
| 清单 | P0～P3 + 收益/风险表 | 条件化优先级，不做全家桶 |
| 执行 | 代码 + `npm test` / accept + 实飞图/health | **无证据不报完成** |
| 沉淀 | MEMORY + checklist + commit | 可复用下一会话 |

**过程范式（已固化 skill）：**  
`取证 → 拆 claim → 映射本系统 → 收益矩阵 → backlog/改代码 → 验收 → 记忆/skill`

**反模式：** 摘要复读；绝对化口号；堆 Agent/Skill；只写长文不改路径；无测试声称上线。

---

## 4) 综合行动（已做 / 建议）

**已对齐（过去几天）：** harness 层 P0～P3（锁、dedupe、队列、session、health、media）= SkillCorpus 所说 harness boundary 的本地实践。

**建议增量（按需）：**

1. 新 skill 用三面检查表（写进 create-skill 习惯）。
2. 上下文压缩点（history/debounce/卡片）加「任务字段保留」自检。
3. 不默认上 MAS；若上线 multi-worker，强制结构化 relay + 对照实验。
4. 继续用 `arxiv-to-practice` skill 吃新论文。
