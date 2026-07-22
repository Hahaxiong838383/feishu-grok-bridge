---
name: arxiv-to-practice
description: |
  细读 arXiv/源码级资料，映射到本 Agent/桥接系统可执行优化，输出收益矩阵与行动 backlog。
  Triggers: 细读论文, arxiv, 论文收益, paper reading, 对照改造, deep-read,
  information bottleneck, SkillCorpus, MAS vs SAS, OpenClaw Hermes 对照, /arxiv-to-practice.
  Use when user pastes paper cards, arXiv links, or asks “对你的优化收益/价值/经验教训并沉淀 skill”.
---

# arXiv → Practice（细读→映射→行动）

把论文/对标源码读成**可验收的系统改动**，禁止停在摘要复述。

## 0. 何时启用

- 用户丢 arXiv 链接 / 论文卡片 /「细读并分析收益」
- 对标开源 Agent 架构（OpenClaw / Hermes / AutoGen…）要列改造清单
- 多篇连读后要求**经验教训 + 沉淀 skill/规则**

**不做：** 仅标题党科普、无落地路径的综述灌水。

## 1. 铁律（经验棘轮）

| # | 教训 | 正确动作 |
|---|------|----------|
| L1 | 摘要 ≠ 原文 | 必须拉 **PDF/HTML 全文**；只读 abs 不得报「细读完成」 |
| L2 | 观点要可证伪 | 每条 claim 绑：章节/表号/公式/实验设置；找不到标 **未证实** |
| L3 | 增益要条件化 | 禁止「MAS 一定更好」；写清 **何时帮 / 何时伤** |
| L4 | 映射到本系统 | 每条收益对应现有路径（bridge/`lib`/skill/queue/session）或明确「不适用」 |
| L5 | 清单→验收 | 产出 P0/P1… 或 backlog；有改动则单测/accept/实飞证据 |
| L6 | 防通胀 | 多 Agent / 多 Skill 默认 **不堆**；先过 IB/覆盖/harness 三关 |
| L7 | 沉淀可复用 | 可泛化流程 → skill；可泛化约束 → `BEHAVIORAL_RULES` / MEMORY |

## 2. 标准流程（6 步）

### Step A — 取证（Perceive）

1. 解析 arXiv id；拉 `https://arxiv.org/html/<id>v1` 或 PDF。
2. 抽出：标题、作者、问题、方法、主实验、边界/局限。
3. 若取全文失败：报告阻塞，不得用二次摘要冒充细读。

### Step B — 拆 claim（Extract）

对每条核心主张填：

```text
Claim:
Evidence: (sec/table/fig)
Condition: (何时成立)
Counter: (何时失败/反转)
```

### Step C — 映射本系统（Map）

对照当前栈（默认 feishu-grok-bridge / Grok 执行型）：

| 层 | 本系统对应 |
|----|------------|
| 通道 | `bridge.mjs` WS、dedupe、send-rate、health |
| 会话 | session-key / queue / runtime / sticky map |
| 执行 | grok-runner、turns、timeout、`/stop` |
| 技能 | `.grok/skills/*`、`SKILL.md`、skills-first |
| 记忆 | MEMORY、archive、history window |
| 多 Agent | **默认单执行 Agent**；拆分需过 §3 闸门 |

输出表：**论文机制 → 本系统现状 → 差距 → 可改动作 → 优先级**。

### Step D — 收益矩阵（Value）

每行一项：

| 收益类型 | 判据 | 例 |
|----------|------|-----|
| 立即工程 | 1～2 天可落地 + 可测 | health 探针、media 入站 |
| 架构原则 | 改变默认决策 | 不强行 MAS；relay 保真 |
| 平台基建 | skill 索引/质量门 | 三面质量 + 检索 |
| 暂缓/不做 | 条件不满足 | 无公网不做 Webhook |

**价值分（自评 1～5）× 成本（S/M/L）→ 优先级。**

### Step E — 行动（Act）

1. 写 `plans/*-checklist.md` 或追加 active-plan（Completed/Pending）。
2. 只改 Pending；做完写证据（路径/测试/pid/health）。
3. 需要代码则动手；仅分析任务则停在清单 + 记忆。

### Step F — 沉淀（Codify）

- 流程级 → 更新本 skill `references/` 案例
- 约束级 → MEMORY 短节或 BEHAVIORAL_RULES
- 勿把整篇论文塞进 AGENTS.md

## 3. 决策闸门（两篇核心论文固化）

### 3.1 信息瓶颈 · 何时拆多 Agent（arXiv:2607.16133）

**原文机制（须遵守表述）：**

- SAS：全程共享一个累积上下文。
- MAS：局部上下文 + **有界 relay**；无限带宽时 MAS 可仿真 SAS → **非平凡增益来自压缩，不是「人多」**。
- 每级 relay ≈ IB：去掉上游噪声 vs 丢掉下游相关信息。
- 有效参数 **β↑（模型更强）**：压缩收益↓、丢信息伤害↑。
- 实证：relay **近充分** 时 MAS 常帮（弱模型更明显）；relay 丢关键信息时增益缩水或反转（强模型更易伤）。

**闸门（动手前全勾）：**

```text
[ ] 任务信息粒度是否超过单 Agent 可靠处理上限？（真需要拆）
[ ] 子任务边界是否清晰且下游目标 Y_i 可陈述？
[ ] relay 协议能否「近充分」保留下游所需字段？（检查表/结构消息优于闲聊摘要）
[ ] 强模型场景是否仍值得压缩？若只是加角色 prompt → 默认 SAS
[ ] 是否用 SAS-contextflow 对照？（同分解、共享上下文）隔离「分解」与「隔离」
```

**本系统默认：** 飞书通道保持 **单 Grok 执行型**；跨会话并行是 **queue 隔离**，不是 MAS。仅当出现：长链路多专长工具域 + 上下文互相污染 + 可定义结构化 handoff 时，再评估 worker 拆分。

### 3.2 Skill 生态 · 何时扩 skill 库（arXiv:2607.15557 SkillCorpus）

**原文机制：**

- 社区 SKILL.md 碎片、冗余、质量参差；~821k → 精炼 ~96k。
- 三面质量：**utility / robustness / safety**；安全硬门（注入/凭据/危险执行等）。
- 收益来自 **语料策展 + 检索/选择栈** 两端；只堆 raw 库增益差。
- **Coverage boundary**：库里没有就检索不出来；补供给（生成/自演化）而非只调 ranker。
- **Harness boundary**：同一 skill 注入，执行环（execute–verify–fix）弱则增益大幅缩水。
- SkillsBench 量级增益最大（文中约 +7.5pp 量级）；高基线任务增益更小。

**闸门：**

```text
[ ] 是否已有重复 skill？（先 dedupe / 合并，勿平行克隆）
[ ] description 是否有清晰 triggers + 适用边界？（utility）
[ ] body 是否兑现 description？（robustness）
[ ] 有无密钥/危险命令/注入面？（safety hard-gate）
[ ] harness 能否执行 skill 中的步骤？（不能执行 → 先修桥/工具，再加 skill）
[ ] 任务域是否落在现有 skill 覆盖？无覆盖 → 写新 skill 或生成，不幻想检索解决
```

**本系统默认：** skills-first；新 skill 走 create-skill 模板；索引靠 description 触发词，质量靠人工 + 清单，不做无门禁的海量抓取。

## 4. 输出模板（飞书友好）

```markdown
**论文** 标题 | arXiv:xxxx.xxxxx
**问题** 一句话
**机制** 3～6 条（绑章节）
**对本系统收益**
- 立即：…
- 原则：…
- 暂缓：…
**动作 backlog**
- [ ] P? …
**证据缺口** …
```

多篇连读时追加：

```markdown
**跨篇经验**
- 过程：…
- 教训：…
- 已沉淀：skill/path …
```

## 5. 动作清单示例（对照本桥）

| 来源 | 可落地动作 | 不做 |
|------|------------|------|
| IB/MAS | 优化 handoff 字段；history/debounce 当「有意压缩」；强模型少拆人 | 为炫技上多 Bot 编排 |
| SkillCorpus | skill 三面自检；trigger 索引；合并冗余 lark-* | 无过滤爬 10 万 skill |
| OpenClaw/Hermes 细读（已验证路径） | 清单→P0～P3→测试→实飞→commit | 只写对比长文不改代码 |
| **Hermes Quicksilver v0.19（2026-07-22 已落地）** | 冷路径减负：rules mtime 缓存、archive memory 异步、`du -sb`、history 懒 trim、🚀卡∥prep、debounce↓、short 不注 history；清单 `plans/quicksilver-speed-map.md` | 幻想砍掉模型/工具 90% 耗时；桌面流式 UI 硬搬；P1 全做（early-ack 可选，流式 patch 依赖 CLI） |

## 6. 与其它 skill 的衔接

- 落规则：`agent-self-improve`（Review→Rule、Auditor、预算）
- 写 skill：`create-skill` / `lark-skill-maker`
- 改桥：直接改 `~/feishu-grok-bridge` + `npm test` / `test:accept*`

## 7. 完成定义

- [ ] 全文取证成功或明确阻塞
- [ ] claim 表 + 条件/反例
- [ ] 映射到本系统路径
- [ ] 收益矩阵 + backlog
- [ ] 需要时：记忆/ checklist / skill 增量已写盘
- [ ] 用户要「动手」时：代码+测试证据，而非仅建议
