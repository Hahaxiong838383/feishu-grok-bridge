# 飞书 Grok 身份通道路线图：L → M → H

**日期**：2026-07-21  
**仓**：`~/feishu-grok-bridge`（dev198）  
**决策人**：川哥  
**状态**：L 已上线 · M/H 待启动  

---

## 背景（为什么拆身份）

川哥日常多身份并行：

| 身份 | 典型工作 |
|------|----------|
| 管理 | 部门日常、绩效、目标对齐、招聘 |
| 产品 | AR HUD demo、P003 读写台定义/规划/工艺 BOM |
| AI | 研究、创新应用、Agent/桥接落地 |

混在同一 session/workspace 会：**记忆污染、错误迁移、5MB soft 轮转过频、模型档位浪费**。  
要拆的是**上下文边界**；Bot 数量只是载体之一。

---

## 方案对照

| 方案 | 形态 | 运维成本 | 隔离强度 | 何时上 |
|------|------|----------|----------|--------|
| **L**（已完成） | **1 Bot** + 身份前缀/口语 + session/cwd/rules 硬隔离 | 低 | 中高 | ✅ 2026-07-21 |
| **M**（后续） | **2～3 Bot** = Leader / PM / AI 入口分身 | 中 | 高 | L 用稳 + 仍常发错/串台 |
| **H**（远期） | 多账号 + 自动路由 + Webhook 备选 + 群内多角色 | 高 | 最高 | 多人共用 / 企业强制 HTTP |

**原则**：先 L 练肌肉记忆 → 摩擦仍大再 M → 有多用户/合规需求再 H。  
**不做**：按招聘/绩效/每个产品线无限开 Bot。

---

## L · 已完成（验收基线）

### 行为

- **默认身份 = 管理（leader）**；无前缀、无粘滞 → 管理  
- **产品 / AI**：`产品：…` / `AI：…` 或「换产品」「换 AI」；**短粘滞 30min**  
- **回管理**：「换管理 / 回到管理」或 `管理：…` 立刻清粘滞  
- **口语**：`停` · `新话题` · `帮助`（兼容 `/stop` `/new` `/help`）  
- **徽章**：卡片标题 `【管理】` / `【产品 · 粘滞 Nmin】` / `【AI】`

### 技术

| 项 | 路径/配置 |
|----|-----------|
| 解析/粘滞 | `lib/role-identity.mjs` · `workspace/.role-sticky.json` |
| session key | `lib/session-key.mjs`（leader 省略 role 段；pm/ai 写 `:pm:`/`:ai:`） |
| cwd | 管理 `workspace/leader` · 产品 `workspace` · AI 仓根 `~/feishu-grok-bridge` |
| rules | `buildAgentRules({ cwd, role })` + `roleRuleExtras` |
| env | `ROLE_DEFAULT=leader` · `ROLE_STICKY_MS=1800000` · 可选 `GROK_CWD_*` |
| 测试 | `test/role-l.test.mjs`（21）+ P0–P3 |
| commit | `fc15af3` feat: 方案 L 身份通道 |

### 用户交互（无需记 slash）

```
直接说事                          → 管理
产品：更新打包工艺                 → 产品 + 粘滞
AI：分析 bridge 延迟               → AI + 粘滞
换管理                            → 回默认
```

---

## M · 中量（2～3 飞书机器人）— TODO 落盘

**触发条件（满足 ≥2 条再开工）**

1. L 已连续使用 ≥2 周，身份切换已成习惯  
2. 仍频繁「发错身份 / 产品事落到管理 cwd / 记忆串台」  
3. 需要**入口心理分区**（点不同 Bot 比打前缀更自然）  
4. 或：产品/AI 要不同权限模型（例如 AI 可改 bridge、管理不可）

### M 目标形态

| Bot | 职责 | cwd | skills 侧重 | 默认模型策略 |
|-----|------|-----|-------------|--------------|
| Leader-bot | 管理/绩效/招聘/目标 | `workspace/leader` | 多维表、任务、日历、招聘笔记 | 偏 fast / short |
| PM-bot | 产品定义/工艺/BOM/画板 | `workspace`（P003/HUD 子域） | wiki、画板、文档 | 4.5 可配 effort |
| AI-bot | 研究/桥接/工程落地 | 仓根或 `workspace/ai` | 代码、自改进、arxiv skill | 4.5 + 工程权限 |

共享：同一 grok 登录、代理、lark 能力库。  
隔离：App 身份、session map、memory 根、cwd、rules、systemd unit。

### M 任务拆解（开工时按序）

- [ ] **M-1 注册**：飞书开放平台再扫/建 2 个 PersonalAgent（或复用 QR 模块多 account）  
- [ ] **M-2 进程模型**：一 appId 一 `bridge.mjs` 实例（已有 `bridge-<appId>.lock`）；`feishu-grok-bridge@.service` 模板或三 unit  
- [ ] **M-3 配置**：每实例独立 `.env`（或 `configs/leader.env` …）固定 `ROLE_DEFAULT` + `GROK_CWD_*`；可关闭跨身份前缀（入口即身份）  
- [ ] **M-4 记忆**：`~/.grok/memory` 按 bot/角色分目录或分 MEMORY 文件，避免检索串台  
- [ ] **M-5 白名单**：三 bot 均仅川哥 openId（初期）  
- [ ] **M-6 运维**：health 端口错开（18765/18766/18767）；日志分文件；统一 `session-gc`  
- [ ] **M-7 文档**：README 三入口使用说明 + 飞书侧置顶「何时找谁」  
- [ ] **M-8 验收**：三 bot 并行任务不互踩；同 openId 在不同 bot 的 session 完全隔离；kill 单实例不影响其它  

### M 明确不做

- 不为招聘/绩效/周会单独再开 Bot  
- 不先做自动智能路由（用户点 Bot 即路由）  
- 不把 P003/HUD 拆成两个 Bot（先 PM 内 workspace 子域）

### M 预估

- 工程：2～4 人日（含飞书侧注册与联调）  
- 风险：多 secret 刷新、多 WS 连接稳定性、用户记三个入口  

---

## H · 重量（产品化 / 多用户）— TODO 落盘

**触发条件（满足任一 + 有明确用户）**

1. 团队他人要用同一套 Agent（非仅川哥）  
2. 企业策略强制 HTTP Webhook、不能只用 WS  
3. 需要群内 @不同身份自动分派 + 审计  
4. 需要跨 bot 任务编排（PMO 式调度）

### H 能力包

| ID | 能力 | 说明 | 依赖 |
|----|------|------|------|
| H-1 | **Webhook 备选**（原 P3-3） | challenge + 签名；与 WS 互斥或主备；复用 dedupe/queue | 公网/穿透、encrypt key |
| H-2 | **多账号统一运维**（原 P3-4 升级） | FEISHU1～n 或 account 表；一进程多 app 仅当隔离验收通过 | M 稳定 |
| H-3 | **前台调度 Bot（可选）** | 轻量分类 → 转发 Leader/PM/AI；回执带身份 | 分类规则 + 人工可覆盖 |
| H-4 | **权限分级** | 按角色 deny 工具/路径；非白名单用户只读或拒绝 | allowlist 扩展 |
| H-5 | **可观测与自愈** | health→告警/自动重启；队列积压、无入站过久 | 已有 health 扩展 |
| H-6 | **审计** | 任务日志按身份/用户落盘；敏感操作二次确认 | 合规需求时 |

### H 任务拆解（启动时）

- [ ] **H-0 需求冻结**：谁用、哪些群、是否外网、是否要审计  
- [ ] **H-1 Webhook**：`lib/webhook-server.mjs` + 签名校验 + 与 WS 切换开关  
- [ ] **H-2 多账号**：账户表 + 每 app 独立 runtime；open_id 应用级勿混用  
- [ ] **H-3 调度（可选）**：规则路由表（关键词/群/显式 @）+ 失败回落默认管理  
- [ ] **H-4 权限**：`GROK_ALLOWED_ROOTS` 分角色；危险工具矩阵  
- [ ] **H-5 告警**：health 503 / lastInbound 过旧 → 飞书通知 + systemd  
- [ ] **H-6 验收**：双人并行、错 bot 不泄数据、Webhook 重投不重复执行  

### H 明确不做（除非新决策）

- 为每个杂活开专属 Bot  
- 无 oracle 的「全自动智能路由」当唯一入口  
- 把 mycc 五通道与 Grok 三身份强行合并成一套配置（可参考、不混部署）

### H 预估

- 工程：1～2 周（视 Webhook/多人范围）  
- 风险：安全面扩大、运维复杂度、与 mycc 飞书多通道概念易混淆  

---

## 推荐推进节奏

```
现在 ──L 使用/冒烟──► 2 周后 review 串台率
                         │
                    摩擦大？──是──► 启动 M
                         │否
                         └── 停在 L，精力回产品/管理本身

出现多人/Webhook 硬需求 ──► 启动 H（可与 M 并行设计、串行上线）
```

### Review 清单（L 满 2 周时填）

- [ ] 默认管理误伤产品/代码次数  
- [ ] 产品/AI 粘滞是否好用（30min 过长/过短）  
- [ ] soft 轮转与 prompt token 是否下降  
- [ ] 是否仍想要「点不同 Bot」  

---

## 相关文件

| 文件 | 用途 |
|------|------|
| `lib/role-identity.mjs` | L 实现 |
| `workspace/leader/` | 管理 cwd |
| `workspace/.role-sticky.json` | 粘滞状态（运行时，勿提交密钥） |
| `plans/feishu-bridge-upgrade-checklist.md` | P0–P3 历史清单（P3-3/4 ∈ H 方向） |
| `README.md` | 用户说明 |

---

## 变更记录

| 日期 | 事件 |
|------|------|
| 2026-07-21 | L 上线（commit `fc15af3`）；M/H 本文件落盘 |

---

## Prompt/Skill 自迭代（与 L 配套 · 2026-07-21）

对齐 Hermes Agent 闭环学习 + hermes-agent-self-evolution 的 trace 反思（**不强制 DSPy**）。

| 组件 | 路径 |
|------|------|
| 角色 PROMPT | `workspace/leader/PROMPT.md` · `workspace/PROMPT.md` · `prompts/ai/PROMPT.md` |
| 摩擦日志 | `workspace/evolve/friction.jsonl`（bridge 自动写） |
| 脚本 | `scripts/evolve/{mine,propose,apply,skill-extract,run-evolve}.mjs` |
| Skill | `prompt-skill-evolve` |
| 口令 | `AI：跑一次自迭代` |

门控：apply 必须 `--yes`；draft skill 先 proposals。

---

## P0/P1 + 主动顾问（2026-07-21 落地）

| 项 | 状态 | 说明 |
|----|------|------|
| eval-skills | ✅ | apply 后回归 |
| suggest-only | ✅ | 无 --yes 不改 PROMPT |
| curator | ✅ | draft>30d → evolve/archive/skills |
| 主动顾问 | ✅ | 达阈值卡片；同意/应用/跳过/评估 |
| timers | ✅ | daily advisor / weekly propose / weekly curator |

commit 线：`511b4c8` 自迭代 → `3a0b246` P0/P1顾问 → `d25abda` 就绪分
