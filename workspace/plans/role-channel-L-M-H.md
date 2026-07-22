# 飞书 Grok 身份通道路线图：L → M → H

**日期**：2026-07-21  
**仓**：`~/feishu-grok-bridge`（dev198）  
**决策人**：川哥  
**状态**：L 已上线 · **M 规划已归档（2026-07-22，暂不开工）** · H 待启动  

> **M 启动口令（用户说即可）**：`启动方案 M` / `开 M-a` / `多 Bot 开工`  
> **冻结决策**：规划定稿已写入本文 M 章；川哥明确「先记录归档，后续再启动」——**禁止擅自注册 Bot / 改生产 bridge unit**。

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
- **产品 / AI**：`产品：…` / `AI：…` 或「换产品」「换产品身份」「换 AI」「换AI身份」；**短粘滞 30min**  
- **回管理**：「换管理 / 换管理身份 / 回到管理」或 `管理：…` 立刻清粘滞  
- **口语兼容（2026-07-22）**：「…身份」后缀须被解析；否则整句落默认管理（见 `lib/role-identity.mjs`）  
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

## M · 中量（2～3 飞书机器人）— 规划定稿（结合 Grok 子 Agent）

> **更新**：2026-07-22 · 与 Grok Build `spawn_subagent` / workflow 能力对齐  
> **决策口径**：多 Bot 解决**入口与上下文边界**；子 Agent 解决**单身份内并行与隔离**。两者互补，不互相替代。

### 开工门禁（满足 ≥2 条再动手）

1. L 已连续使用 ≥2 周，身份切换已成习惯  
2. 仍频繁「发错身份 / 产品事落到管理 cwd / 记忆串台」  
3. 需要**入口心理分区**（点不同 Bot 比打前缀更自然）  
4. 或：产品/AI 要不同权限模型（例如 AI 可改 bridge、管理不可）

**当前（2026-07-22）建议**：L 上线仅约 1 天级，**先评测串台率，不急开工**；可并行做 M-0 设计冻结（本文档）。

---

### 分层模型：Bot 入口 × 子 Agent 编排

```
飞书入口（方案 M）                    Grok Build 会话内（L 已有 + M 加强）
┌─────────────┐                      ┌──────────────────────────────────┐
│ Leader-bot  │──session/cwd/rules──▶│ 主 Agent【管理】                 │
│ 管理入口    │                      │  └─ sub: explore / plan（只读）  │
├─────────────┤                      ├──────────────────────────────────┤
│ PM-bot      │──session/cwd/rules──▶│ 主 Agent【产品】                 │
│ 产品入口    │                      │  └─ sub: 并行读 wiki/BOM/画板    │
├─────────────┤                      ├──────────────────────────────────┤
│ AI-bot      │──session/cwd/rules──▶│ 主 Agent【AI/工程】              │
│ 工程入口    │                      │  └─ sub: worktree 改码 + 验证    │
└─────────────┘                      │  └─ workflow: phase/parallel     │
                                     └──────────────────────────────────┘
```

| 问题 | 用谁解 | 不该用谁 |
|------|--------|----------|
| 点错入口、心理混身份 | **多 Bot** | 子 Agent（用户看不见） |
| 管理会话误改 bridge | **多 Bot + 权限根** | 仅靠提示词 |
| 同一次任务内并行搜资料 | **子 Agent explore/plan** | 再开一个 Bot |
| 改代码不污染主工作区 | **subagent isolation=worktree** | 多 Bot 也做不到自动 merge |
| 多阶段流水线（设计→实现→验收） | **workflow Rhai**（AI-bot 内） | 三 Bot 互发消息（H 才考虑） |
| 记忆/session 串台 | **session key 含 appId + 分 memory 根** | 单靠 subagent |

**原则**

1. **入口即身份**：M 上线后默认关跨身份前缀（`ROLE_SWITCH_ENABLED=0`）；可选保留「换产品」作逃生舱。  
2. **主 Agent 守边界，子 Agent 干活**：各 Bot 的主会话只做该身份职责；重活委派 explore / general-purpose / workflow。  
3. **跨身份协作不走飞书互 @**（M 阶段）：需要跨域时，用户换 Bot 或在进展里人工交接；自动转发归 **H-3**。  
4. **共享能力、隔离状态**：同一 `grok login`、同一 lark-cli skills 库；分 appId / lock / session map / memory / health / logs。

---

### M 目标形态（3 Bot）

| Bot | 飞书名建议 | 职责 | cwd | rules | 子 Agent 默认策略 | 模型 |
|-----|------------|------|-----|-------|-------------------|------|
| **Leader-bot** | 川哥·管理 | 目标/绩效/招聘/P2 跟进 | `workspace/leader` | `leader/AGENTS.md` + PROMPT | 偏 **explore/plan** 只读扫表；少 worktree | 短问可降 turn；执行 4.5 |
| **PM-bot** | 川哥·产品 | PRD/工艺/BOM/画板/规格 | `workspace` | 根 `AGENTS.md` + 产品 PROMPT | 并行读文档/画板；写 wiki 用主会话或 read-write sub | 4.5 |
| **AI-bot** | 川哥·AI | 研究、bridge、自迭代、工程 | 仓根 `~/feishu-grok-bridge` 或 `workspace/ai` | `prompts/ai/` + 工程规则 | **worktree 改码** + workflow 多阶段；可 execute | 4.5 + 工程权限 |

**权限矩阵（M 必做，防串改）**

| 路径/能力 | Leader | PM | AI |
|-----------|--------|----|----|
| `workspace/leader/**` | RW | RO 或 deny | RO 或 deny |
| `workspace/plans|P003|…` 产品材料 | RO | RW | RO |
| bridge 源码 `lib/` `bridge.mjs` | **deny** | **deny** | RW |
| lark 多维表写进展 | RW | RW（产品树） | 限 AI 相关编码 |
| `scripts/evolve` apply | deny | deny | RW（仍要 `--yes`） |

实现手段：`GROK_ALLOWED_ROOTS` 分实例 + 角色 PROMPT 铁律双保险（rules 是软约束，roots 是硬边界）。

---

### 与 L 的迁移关系

| L 资产 | M 处置 |
|--------|--------|
| `role-identity.mjs` 前缀/粘滞 | 保留代码；三实例 `ROLE_DEFAULT` 钉死；默认 `ROLE_SWITCH_ENABLED=0` |
| session key `:pm:`/`:ai:` | 升级为 **key 含 appId**（或 map 分文件），避免 L 历史串读 |
| 单 unit `feishu-grok-bridge` | 拆为 `feishu-grok-bridge@leader|pm|ai` 或三独立 unit |
| 单 health `:18765` | 18765 / 18766 / 18767 |
| 单 lock `bridge-<appId>.lock` | **已具备**一 app 一锁，M 直接复用 |
| 同一 Bot 内粘滞 30min | M 弱化；入口换 Bot 即换身份 |

**渐进上线（推荐，降低风险）**

```
M-a  仅拆 AI-bot（工程最怕误伤）+ 现 Bot 固定管理/产品前缀仍可用
  │
M-b  再拆 PM-bot；主 Bot 纯管理
  │
M-c  关跨身份前缀；三入口稳态；验收 M-8
```

也可一次上三 Bot（工程 2～4 人日），但联调窗口更长。

---

### 子 Agent / Workflow 在 M 中的标准用法

| 场景 | 身份 | 编排 | 说明 |
|------|------|------|------|
| P2 到期扫描 + 归纳口径 | Leader | 主会话 或 explore 只读 | 不 spawn 写表 sub，写回由主会话 auditor 回读 |
| 360/绩效材料搜集 | Leader | explore 并行搜通讯录/多维表/文档 | 终稿仍主会话 |
| P003 工艺 + Feature List 对照 | PM | parallel：explore×2 → 主会话合并 | 不跨到 AI-bot |
| bridge 改 role / 修 bug | AI | general-purpose + `isolation=worktree` → 主会话 merge 决策 | 管理/产品 Bot **禁止** |
| 论文→收益矩阵→改 skill | AI | workflow：phase(读)→phase(映射)→phase(草案) | 对齐 arxiv-to-practice |
| 「管理要产品现状」 | 用户 | **换 PM-bot 问**，或管理侧只读引用并标明来源 | M 不做 Bot 间自动派单 |

**子 Agent 约束（写进各角色 PROMPT）**

- Leader：**禁止** worktree 改 bridge；capability 默认 read-only / 表写仅主会话。  
- PM：可 read-write 产品目录；spawn 时 prompt 自包含（冷启动无父上下文）。  
- AI：允许 worktree + execute；危险操作仍走确认铁律。  
- 所有身份：子 Agent 失败 2 次换策略；交付前主会话回读验真（Auditor）。

---

### M 任务拆解（开工按序）

#### 阶段 0 · 设计冻结（可现在做，0 改生产）

- [ ] **M-0.1** 定 2 Bot 还是 3 Bot（建议 3；若省事则「管理+产品同 Bot / 仅拆 AI」= M-a）  
- [ ] **M-0.2** 权限矩阵签字（上表）  
- [ ] **M-0.3** 命名与飞书头像文案（「川哥·管理 / 产品 / AI」）  
- [ ] **M-0.4** 记忆隔离方案选型：A 分 `MEMORY` 根目录 / B session key 前缀 appId + 现 memory（推荐 **A+B**）

#### 阶段 1 · 平台与进程

- [ ] **M-1 注册**：飞书再扫/建 2 个 PersonalAgent；`accounts.json` 多 account（复用 QR 模块）  
- [ ] **M-2 进程模型**：一 appId 一 `bridge.mjs`（已有 `bridge-<appId>.lock`）；`feishu-grok-bridge@.service` 模板  
  - 示例：`systemctl --user enable --now feishu-grok-bridge@leader`  
- [ ] **M-3 配置包**：`configs/{leader,pm,ai}.env`  
  - 公共：代理、GROK_BIN、ALLOW_OPEN_IDS  
  - 分身：`FEISHU_APP_ID` / 凭据键、`ROLE_DEFAULT`、`GROK_CWD`、`GROK_ALLOWED_ROOTS`、`HEALTH_PORT`、`GROK_SESSION_MAP`、`LOG_FILE`  
  - `ROLE_SWITCH_ENABLED=0`（M-c 阶段）

#### 阶段 2 · 状态隔离

- [ ] **M-4 session**：map 路径按 bot 拆 `workspace/.session-map-{leader,pm,ai}.json`；key 带 `appId` 防误读  
- [ ] **M-5 记忆**：`GROK_MEMORY_ROOT` 或项目分目录；归档 INDEX 带 role 标签；禁止三 bot 写同一 MEMORY 热区  
- [ ] **M-6 白名单**：三 bot 初期仅川哥 `ou_`；群场景另议（H）  
- [ ] **M-7 角色资产**：确认 `workspace/leader`、根 workspace、`prompts/ai` 三套 PROMPT/BEHAVIORAL 齐备；子 Agent 约束写入  

#### 阶段 3 · 运维与验收

- [ ] **M-8 运维**：health 18765/6/7；日志分文件；`session-gc` 扫三 map；单实例挂了告警文案带 bot 名  
- [ ] **M-9 文档**：README「何时找谁」+ 飞书三 Bot 简介置顶；L 前缀用法标为「兼容/可选」  
- [ ] **M-10 验收清单**  
  - [ ] 三 bot 并行任务不互踩 lock / 不串 session  
  - [ ] 同 openId 在不同 bot 的 resume 互不可见  
  - [ ] Leader 无法改 `bridge.mjs`（roots 拒绝）  
  - [ ] AI-bot 内 worktree subagent 可跑通一次最小改动  
  - [ ] kill AI 实例不影响 Leader 收消息  
  - [ ] 飞书侧三入口各完成 1 个真任务（管理 P2 / 产品读文档 / AI --check 级）

#### 阶段 4 · 可选增强（M 尾声，非阻塞）

- [ ] **M-11** AI-bot 预置 1～2 个 workflow（如 `bridge-fix`、`evolve-suggest`）  
- [ ] **M-12** 卡片徽章固定为 Bot 名（不再显示「粘滞 Nmin」）  
- [ ] **M-13** 跨 bot 只读共享索引（例如 `exports/` 软链）——仍不自动派单  

---

### 配置骨架（示例，勿含 secret）

```bash
# configs/leader.env
ROLE_DEFAULT=leader
ROLE_SWITCH_ENABLED=0
GROK_CWD=~/feishu-grok-bridge/workspace/leader
GROK_ALLOWED_ROOTS=~/feishu-grok-bridge/workspace/leader,~/feishu-grok-bridge/workspace/plans
HEALTH_PORT=18765
GROK_SESSION_MAP=~/feishu-grok-bridge/workspace/.session-map-leader.json
GROK_MAX_PARALLEL=3

# configs/pm.env
ROLE_DEFAULT=pm
ROLE_SWITCH_ENABLED=0
GROK_CWD=~/feishu-grok-bridge/workspace
GROK_ALLOWED_ROOTS=~/feishu-grok-bridge/workspace
HEALTH_PORT=18766
GROK_SESSION_MAP=~/feishu-grok-bridge/workspace/.session-map-pm.json

# configs/ai.env
ROLE_DEFAULT=ai
ROLE_SWITCH_ENABLED=0
GROK_CWD=~/feishu-grok-bridge
GROK_ALLOWED_ROOTS=~/feishu-grok-bridge
HEALTH_PORT=18767
GROK_SESSION_MAP=~/feishu-grok-bridge/workspace/.session-map-ai.json
GROK_MAX_PARALLEL=4   # 工程并行可略高
```

---

### M 明确不做

- 不为招聘/绩效/周会/单产品线再开 Bot  
- 不先做自动智能路由 / Bot 间互发（→ H-3）  
- 不把 P003 与 HUD 拆成两个 Bot  
- **不**用多 Bot 替代子 Agent 并行（浪费入口、加运维）  
- **不**在 Leader/PM 开 worktree 改 bridge  

### 预估与风险

| 项 | 估计 |
|----|------|
| 工程 | 2～4 人日（一次三 Bot）或 分 M-a/b/c 各 0.5～1.5 日 |
| 飞书侧 | 注册 + 权限 + 可见性 0.5 日 |
| 风险 | 多 secret 刷新；三路 WS 稳定性；用户记三个入口；memory 若未分根则假隔离 |
| 回滚 | 停掉 pm/ai unit，主 Bot 开回 `ROLE_SWITCH_ENABLED=1` 即退回 L |

### 决策待办（川哥拍板）

| # | 问题 | 建议 |
|---|------|------|
| D1 | 2 Bot 还是 3 Bot？ | **3**；或先 **M-a 只拆 AI** |
| D2 | M 是否保留「产品：」前缀？ | 稳态 **关**；过渡期开 |
| D3 | 记忆硬隔离强度 | **分 map + 分 memory 根** |
| D4 | 何时开工 | L 满 2 周 review 串台率后再定；设计 M-0 可先做 |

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
| 2026-07-22 | M 规划定稿：对齐 Grok 子 Agent/workflow；分层模型、权限矩阵、M-0～M-13、渐进 M-a/b/c |
| 2026-07-22 | **M 归档暂停**：用户确认先记录、后续再启动；决策页 + MEMORY + handoff 已挂；不改生产 |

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
