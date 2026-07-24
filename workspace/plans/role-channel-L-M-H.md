# 飞书 Grok 身份通道路线图：L → M → H

**日期**：2026-07-21  
**仓**：`~/feishu-grok-bridge`（dev198）  
**决策人**：川哥  
**状态**：L 已上线 · **M 规划已归档（2026-07-22，暂不开工）** · **H P1 进行中（2026-07-24 川哥口令启动 · Sprint 0 地基完成）**  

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

## H · 多用户平台（BYOS）— P1 进行中（2026-07-24 启动）

> **决策**（2026-07-24 川哥拍板）：按 BYOS（用户自带订阅）形态落规划；**只规划、未授权实施**。
> **启动口令**：`启动方案 H` / `H P1 开工`
> **冻结**：禁止擅自注册 Bot / 新建用户实例 / 改生产 bridge / 向任何外部用户开放。实施逐阶段过门禁。

### 产品形态（一句话）

飞书 agent 网关：任何用户扫码获得**自己的**飞书 Bot，背后是**自己的** agent 实例（独立记忆 / 知识库 / skills / MCP），LLM 用**自己的订阅**（BYOS），配置界面从 Bot 卡片一键打开。

### 与旧 H 的关系

旧 H（团队多人共用 + Webhook）是本形态子集：原 H-1 Webhook / H-4 权限分级 / H-5 可观测自愈 / H-6 审计全部保留，归入 P2/P3 服务于多用户平台。

### 账号模型（三层，2026-07-24 三轮推演收敛）

| 层 | 模式 | 说明 |
|----|------|------|
| 免费体验 | ~~平台 key 限量~~ **P1 不做**（HD2：内测纯 BYOS） | 留作开放注册时的产品选项 |
| **主形态 BYOS** | 用户接**自己的订阅**（OAuth） | P1 做 SuperGrok + **Kimi Code**（HD3 拍板提前，国内订阅门槛最低 ~$19/月）；P2 加/ ChatGPT / Claude / custom endpoint（Hermes 式 base_url+key） |
| 高级 BYOK | 用户自己的 API key | env 注入，最简单 |

**铁律**：**不共享川哥个人 OAuth 给用户**——消费者订阅 ToS 单点封号炸弹（antigravity ToS ban 前车之鉴），主账号被封连带 dev198 通道 / omp / team 全线。

### 五组件架构（现状资产 → H 改造）

| # | 组件 | 现状资产 | H 改造 |
|---|------|---------|--------|
| 1 | 通道层 | bridge 单 App WS；`app-lock` 已一 app 一锁 | 多 App WS 连接池（EventDispatcher per app），单进程 N 连接，上限压测 |
| 2 | 开通流 | qr-login 模块（多账号 AES-256-GCM 凭据库 + Express + SSE 前端页） | + 用户归属表 + 自助开通向导 |
| 3 | 执行层 | grok build headless 生产验证；`grok-runner.mjs` | **runner 接口 + per-engine 适配器**（grok build / kimi-code CLI / codex / claude code 官方 CLI 优先；omp 兜底 40+ provider）；P2 起 rootless 容器 per-user；**bypassPermissions 必须死** |
| 4 | 配置面 | qr 扫码页（:3200） | Bot 卡片 magic link → per-user dashboard（订阅 / 记忆 / KB / skills / MCP）；前端信息架构参考 1052-OS；KB 参考 LangBot RAG 或 bge 语义方案 |
| 5 | 凭据与 token | `grok-xai-refresh` keep-warm；omp rotation war 解法（SOP 齐备） | per-user AES 凭据库 + 集中 token-manager（唯一刷新者 / 写回一致 / 绝不打印明文 / 一键撤销） |

### 对标调研结论（2026-07-24，详见当日 cc 调研）

| 方案 | 结论 |
|------|------|
| **自研演进（本仓）** | ✅ **主干**。资产复用率最高，产品形态 100% 贴合 |
| LangBot 17K★ / AstrBot 37K★ | 零件库：抄 RAG / WebUI 信息架构；**不当底座**（WebUI 是管理员面，租户模型错位） |
| coze-studio | ❌ 开源版单账号；引擎是 workflow 非 coding agent |
| fork grok-build | ❌ 844K 行 Rust 单 commit、拒 PR 关 issues，fork=负债；**原样当引擎二进制**，多用户做在编排层 |
| 1052-OS（qr 模块上游） | 零件库：单用户 React 配置前端可抄 |

### 分阶段

#### H-P1 · 内测（2～5 用户，单引擎 grok build）

**开工门禁**：① 川哥点名启动 ② 内测用户名单确定 ③ R1（飞书 PersonalAgent 政策/配额）小流量验证通过

**门禁状态（2026-07-24）**：① ✅ 口令已下 ② ✅ 名单已定（HD1：Ryan）③ 案头 ✅ / 真实小流量随 Ryan 开通跑（企业租户场景）

**R1 案头验证结论（2026-07-24）**：
- 飞书政策限制的是「机器人**对外共享**」（个人自定义机器人不能分享给外部好友/外部群，仅企业自建应用可对外）——**我们的模式是每用户在自己租户下自建自用 PersonalAgent，不触共享限制** ✅
- 配额参考：免费版 API 每月 5 万次/租户（单用户自用 ≈ 1600 次/天，够）；自定义机器人频控 100 次/分钟、5 次/秒
- 遗留实测点（随内测跑）：a) 企业租户账号下 PersonalAgent 可创建性（可能被企业管控卡）b) 5 万/月配额真实计量口径

**Sprint 0 已完成（2026-07-24）**：
- [x] `ai.kidshub.cn` A 记录 → 8.218.26.17（aliyun cc-remote 账号 alidns，RecordId 2080527309463024640）
- [x] aliyun-hk：nginx server block `h-ai` + Let's Encrypt 证书 + 占位页；公网 E2E ✅（HTTPS 200 / TLS 0 / HTTP 301→HTTPS）
- [x] dev198：`feature/h-p1` 开发分支（生产 main/unit 零改动）+ `/srv/h-platform/{shared/{skills,kb,prompts},orgs,users}` 目录骨架

**P1.1/P1.2 验收（2026-07-24 真机窗口）**：
- 实施：`feature/h-p1` 3 commit（多 App 连接池 + `lib/app-registry.mjs` 用户模型 + owner 显式锚定）；owner 行为零变化；25 项单测过
- 窗口实测（停生产起分支版双 App，川哥扫码建测试 Bot `cli_a970…`=u-test）：
  - ✅ 动作① owner Bot 回归如常
  - ✅ 动作② 两 Bot 同进程共存，测试 Bot cwd 正确隔离 `/srv/h-platform/users/u-test/workspace`，互不串
  - ❌ **动作③ 越界防护失败**：测试 Bot 成功 `cat` owner 绝对路径 PROMPT.md → **判定不通过**
- 根因：`GROK_ALLOWED_ROOTS`+cwd 是软约束，带 shell 的 grok 能读任意绝对路径（目录隔离≠文件系统隔离）
- 处置：关窗恢复生产（active/health ok）；测试账号 park 出 accounts.json；u-test 复位未激活；**P1.3 升级 bwrap 沙箱**（原语已实测挡住越界，见上）
- 结论：**P1.1/P1.2 架构通过**（多 App+用户模型对），缺口在 P1.3 隔离强度，不推翻已完成


- [ ] **H-P1.1** bridge 多 App 连接池（复用 dedupe / queue / session-key，key 已含 appId 位）
- [ ] **H-P1.2** 用户模型：users 表（openId ↔ appId ↔ 目录根 ↔ 订阅状态）+ qr-login 开通流串通
- [x] **H-P1.3a** per-user 目录布局 `/srv/h-platform/users/<uid>/`（已建）
- [x] **H-P1.3b** **bwrap 沙箱隔离**（✅ 真机验收通过 2026-07-24 commit `827839b`）：`lib/sandbox.mjs` 挂载矩阵 + runner 集成（仅 user 套 bwrap，owner 零变化）+ skills 三层(config paths)+ 23 单测；**cc 独立复核越界拦截**：动作③同路径 PROMPT.md/auth.json 均 No such file ✅；grok 沙箱内 headless 跑通(static-pie 零补挂载)；凭据副本测后已删。见 `plans/h-p1-3-sandbox.md`
- [ ] **H-P1.4** BYOS 双 provider：SuperGrok + **Kimi Code**（HD3 提前）接入（授权 URL + 粘贴 code 流实测；fallback 凭据文件上传）；体验档不做（HD2）
- [ ] **H-P1.5** token-manager per-user 化（集中 keep-warm，迁移 rotation war 解法）
- [ ] **H-P1.6** dashboard v0：magic link 登录 + 订阅绑定 + bot 状态 + 基础 prompt 编辑
- [ ] **H-P1.7** per-user 并发闸门 + task-budget 计量（现 `task-budget.mjs` 扩展）
- [ ] **H-P1.8** 验收：2 真实用户各自 Bot 跑真任务互不可见；停一个用户实例不影响他人；凭据撤销即失效

**P1 安全底线**：非注册用户拒绝；用户实例**无 bypassPermissions**（受限权限模式起步）；凭据 AES 落库不入日志；用户数据不出 dev198。

#### H-P2 · 硬隔离 + 多引擎

- [ ] rootless 容器 per-user（volume 挂记忆 / KB / skills）；出网 per-容器注入本机 xray proxy
- [ ] runner 适配器：grok build / kimi-code CLI / codex / claude code（前三家 headless 有实战或开源可考）+ omp 兜底
- [ ] BYOS 扩容：ChatGPT / Claude / custom endpoint（Kimi 已提前至 P1）
- [ ] Webhook 备选（原 H-1：challenge + 签名，与 WS 主备）供企业场景

#### H-P3 · 配置面完全体

- [ ] 知识库（RAG / bge 语义检索 + 上传管理）
- [ ] skills 开关市场 + MCP server 配置 UI
- [ ] 记忆管理 UI（查看 / 编辑 / 遗忘）
- [ ] 审计与告警（原 H-5/H-6：按用户落盘、敏感操作确认、health→飞书告警）

### 系统架构图

![H 平台架构](feishu-grok-h-architecture.png)（源文件 `feishu-grok-h-architecture.svg`）

### P1 交互规格 · 开通与绑订阅（2026-07-24 补）

**先后关系原则：Bot 先行，订阅后置，体验档垫底。** 飞书 Bot 是账号体系的根（openId = 用户主键），订阅是可插拔的能力层；两者解耦——换/掉订阅不影响 Bot 与数据，删 Bot 才是销户。

```
落地页/分享卡片 ──扫码30s──▶ Bot 上线 ──立即可聊──▶ 体验档(平台key限量)
                                │                        │
                                ▼                        ▼ 想解锁/额度尽
                        Bot 发欢迎卡片 ──magic link──▶ dashboard 绑订阅(BYOS)
                                                         │
                                                         ▼
                                                  完整档(用户自己的订阅)
```

**四步旅程**：

| 步 | 交互 | 要点 |
|----|------|------|
| ① 扫码建 Bot（~30s） | 落地页「创建我的 Agent」→ 二维码（qr-login + SSE 进度）→ 飞书扫码确认建 PersonalAgent | 成功后平台起 WS，**Bot 主动发欢迎消息**，把用户拉回飞书主场 |
| ② 首聊零配置 | 欢迎卡片：【直接开聊】【绑定我的订阅】【配置中心】 | 体验档立即可用（平台 key / 低档模型 / 每日限量）；后两钮为 magic link |
| ③ 绑订阅（~2min） | 主路径：dashboard 选 provider → 新标签开授权链接（PKCE verifier 留服务端）→ 授权后从地址栏**复制 localhost 回调 URL 贴回**→ 服务端换 token 入库 → 页面变绿 + **Bot 同步推确认卡片**（双端闭环）。Fallback：上传本机 CLI 凭据文件（omp import schema 解析） | 粘贴 URL 是最糙点，配图文案引导；若实测 xAI 支持设备码/自定义回调则升级全自动（关联 R5） |
| ④ 日常配置 | 对 Bot 说「配置」/点菜单 → magic link 卡片 → dashboard 管订阅/记忆/KB/skills/MCP | 用户永不记网址、无密码——**Bot 即身份** |

**Magic link 规格**：一次性 token、绑 openId、10min 时效、用后作废；dashboard session cookie 7 天。

**用户实例状态机**：

| 状态 | 含义 | 行为 |
|------|------|------|
| `created` | Bot 已建、未绑订阅 | 体验档，额度计数 |
| `byos_active` | 订阅已绑 | 完整档，走用户凭据 |
| `byos_expired` | refresh 失效/被撤销 | **自动降回体验档不中断** + Bot 推「重新绑定」卡片 |
| `revoked` | 用户主动解绑 | 凭据即删，回 `created` |

体验档双重价值：冷启动钩子 + BYOS 故障降级兜底。

### P1 部署拓扑（2026-07-24 补：控制面上云，执行面 dev198，公网域名只挂云）

**结论：dev198 不直接暴露公网。** dashboard/注册/凭据等「控制面」放云 VPS（建议复用阿里云 HK，nginx+frps 已在跑），执行面留 dev198。

```
用户浏览器/飞书 ──HTTPS ai.kidshub.cn──▶ 云 VPS（阿里云 HK）
                            ├─ dashboard + qr-login 扫码页（ai.kidshub.cn + TLS）
                            ├─ users 表 / AES 凭据库 / token-manager(keep-warm)
                            │
                            │ 既有 frp/SSH 内部通道（不新增公网面）
                            ▼
                          dev198 执行面
                            ├─ bridge 多 App WS（→飞书方向出站连接，天然无需公网入站）
                            └─ grok runner / 用户实例目录
```

**理由**：

1. **安全**：dev198 在公司办公网（iBRO），对外 Web 服务漏洞 = 进入公司内网的跳板——风险不对称，且牵涉他人网络，此雷不埋
2. **可用性**：dev198 非 7×24（实测有日常关机）。注册/绑订阅/配置是账号级操作必须恒可用；执行离线时 dashboard 显示「引擎离线」，配置数据不丢
3. **WS 是出站连接**：bridge→飞书方向出站，执行面本来就不需要公网入站——只有 dashboard 需要公网，所以只把 dashboard 放云即可
4. **架构前瞻**：控制面/执行面分离就是 P2/P3 目标形态（执行容器化、多机扩容、可整体搬云），P1 分好后面不返工
5. **成本近零**：阿里云 HK 现成，增量 = 一个子域名 + 证书 + 一个 Node 服务

**跨机通道**：控制面 ↔ 执行面走既有 frp/SSH 链路加一条内部 API（mTLS 或 token 鉴权）：配置/凭据下发 + 健康上报。

**凭据位置取舍（关联 R6）**：P1 凭据库与 token-manager 同在云侧（keep-warm 需 7×24），AES 密钥 env 注入不落盘；「云存密文、密钥在执行端」的分离加固列为 P2 项。

### 记忆 / 知识库 / Skills 分层体系设计（2026-07-24 补）

**核心原则：记忆与知识分离。** 记忆（对话衍生、含隐私）**永远只在个人层**；知识（文档、skill、prompt 模板，不含任何用户对话内容）才允许分层共享。

#### 四层模型

| 层 | 归属 | 内容 | 读写 | 维护者 |
|----|------|------|------|--------|
| **L0 平台层** | 所有用户共享 | 通道必备 skills（lark-* 全家桶 / help / feishu-channel-rules）、平台 FAQ KB、基础人格 prompt 模板 | 实例只读 | 平台（川哥） |
| **L1 组织层** | 同 org 用户共享 | 公司级 skills（内部 SOP / 内部 API 封装）、公司 KB、org 附加 prompt 段 | 实例只读 | org admin（dashboard 管理） |
| **L2 个人层** | 单用户私有 | **全部记忆**、私有 skills、自定义 prompt 段、私有 KB、个人 MCP 配置 | 实例读写 | 用户自己（dashboard + 对话内沉淀） |
| **L3 会话层** | 单会话 | session 文件、运行时上下文 | 运行时 | 系统（GC + 归档） |

**同名解析优先级：L2 > L1 > L0**（个人 shadow 公司，公司 shadow 平台）——用户装了同名 skill 即覆盖公司版，公司定制覆盖平台默认。

#### 文件系统落位（执行面 dev198，升级 H-P1.3 布局）

```
/srv/h-platform/
├── shared/                    # L0（git 仓管理，延续 mycc→skills 同步模式）
│   ├── skills/  kb/  prompts/
├── orgs/<org_id>/             # L1（git 仓 per org）
│   ├── skills/  kb/  prompts/
└── users/<uid>/               # L2
    ├── workspace/             # 任务工作区
    ├── memory/                # 私有记忆：MEMORY.md 热索引 + 原子条目（A canonical 数据模型）
    ├── skills/                # 个人 skills（实体目录）
    ├── kb/                    # 私有知识库 + 独立索引
    ├── prompts/               # 自定义 prompt 段 + evolve 提案
    ├── mcp/                   # 个人 MCP server 配置
    └── grok-config/           # 引擎配置目录（skills 合成视图 + auth 由 token-manager 下发）
```

**合成机制**（引擎只认单一 skills 目录，如 `~/.grok/skills`）：
- P1：`grok-config/skills/` 为 **symlink farm**——L0/L1 逐 skill 只读软链 + L2 实体目录，同名按 L2>L1>L0 跳过低层；用户在 dashboard 开关 skill = 增删 symlink，实时生效
- P2 容器化：天然升级为 bind mount——`shared/` `orgs/` 只读挂载，`users/<uid>/` 读写挂载，内核级强隔离，合成逻辑不变

#### 记忆隔离（隐私红线）

1. 用户对话记忆、偏好、事实沉淀**只写 `users/<uid>/memory/`**，任何共享层永不出现用户对话内容
2. session 归档复用 `archive-to-memory.mjs` 范式，per-user 化：归档产物只进自己的 memory
3. **提升路径必须显式**：用户可把某条个人经验「发布」为 org skill / KB 条目——dashboard 主动操作 + 预览确认，**绝不自动提升**；发布前脱敏检查（无 openId / 无对话原文）
4. 平台可见性诚实披露：执行面在平台机器上，运维者技术上可见文件——写入隐私政策；per-user 记忆加密（用户侧密钥）列为 P3 可选项，默认不开（会牺牲服务端检索能力）
5. 用户注销：`users/<uid>/` 整目录销毁 + 凭据库删除，一键完成

#### Skills 三源体系

```
              ┌─ 市场源（外部 hub）──安全门──┐
用户 skills = ├─ 公司源（L1，org admin 推送）├──▶ symlink 合成 ──▶ 引擎加载
              └─ 个人源（L2，自建/上传/改装）─┘
```

**格式标准：押注 SKILL.md 开放标准**（Anthropic 2025-12 发布规范；grok build `~/.grok/skills` 原生兼容；P2 多引擎 codex/claude code 同样通吃——一份 skill 全引擎复用）。

**市场对接（P1 双源起步）**：

| Hub | 定位 | 对接方式 |
|-----|------|---------|
| **Skills.sh**（Vercel） | 最大生态（83K+ skills / 8M 安装），npm 式 | dashboard 市场 tab 搜索 → 预览 SKILL.md → `npx skills add <repo>` 装入 L2 |
| **ClawHub**（OpenClaw 生态） | 最精策展（3.2K），语义搜索 + 版本回滚 | `npx clawhub install <slug>`，版本化管理直接复用其回滚能力 |
| SkillsMP（800K 爬库） | ❌ 不接 | 无策展 = 供应链风险放大器 |
| anthropics/skills 官方仓 | 白名单直装 | git 源 |

**安全门（skills = 任意代码，供应链是最大风险面）**，三道闸：
1. **来源白名单**：仅上表允许的 hub / git 源；任意 URL 安装默认关闭
2. **装前静态扫描**：SKILL.md + 附属脚本自动扫描（外联域名 / 凭据路径访问 / 危险命令模式），扫描报告在安装确认页展示
3. **分层审批**：装入 L2（个人）→ 用户自己确认即可（受限权限模式兜底）；推入 L1（公司）→ **org admin 审批 + 平台复核**；L0 只有平台可动

**公司级 skills 管理**：org admin 在 dashboard「公司 skills」页上架/下架/升版（背后 git 仓，版本可回滚——延续 `mycc 4-Assets → ~/.grok/skills` 同步脚本模式的多租户版）；推送即对全 org 用户生效（下次会话加载）。

#### 知识库分层检索

- 每层**索引物理独立**（shared 一份 / org 一份 / user 一份）——从结构上杜绝检索混库泄漏
- 查询时按用户权限并行查三层 → 合并重排（bge 语义 top-k，复用已验证方案）→ 命中项标注来源层
- P1 轻量起步：md/txt + grep/bge；上传摄取（pdf/url→md）与完整 RAG 归 P3
- 私有 KB 上传入口在 dashboard；org KB 由 org admin 管理

#### Prompt 分层拼装

运行时拼装顺序（bridge `buildAgentRules` 机制扩展）：

```
L0 基础人格模板 → L1 org 附加段 → L2 用户自定义段（dashboard 编辑）→ 会话注入（记忆召回/KB 命中）
```

进化闭环 per-user 化：现有 evolve advisor（friction→mine→propose→用户确认→apply）作用域限定 L2——用户的进化提案只改自己的 prompt 段，飞书卡片确认后生效；org/平台层 prompt 变更走管理流程，不走自动进化。

#### 现有资产映射（都有单用户原型，H 是多租户化）

| H 组件 | 现有原型 |
|--------|---------|
| 四层 skills 合成 | mycc `4-Assets` → `~/.grok/skills` 同步 + bridge 三身份 per-role workspace |
| 用户记忆数据模型 | A canonical（topic 文件 + MEMORY.md 热索引 + INDEX-full） |
| session 归档入记忆 | `archive-to-memory.mjs` |
| prompt 分层 + 进化 | `buildAgentRules` + `prompts/<role>/PROMPT.md` 进化补丁 + evolve advisor |
| KB 语义检索 | bge top-k 方案（kid_semantic_match 实证） |

### OAuth 接入流实测清单（P1 首要风险，先验后写码）

| Provider | 流程假设 | 关键验证点 | 已有资产 |
|----------|---------|-----------|---------|
| xAI SuperGrok | PKCE 授权 URL + code 粘贴 | 官方 client_id localhost 回调能否取 code；refresh rotation | `omp-supergrok-bypass-import.sh` + rotation war SOP |
| Kimi Code | CLI `/login` OAuth 或 API key | 订阅通道 model=`kimi-for-coding`（API 通道=`kimi-k2.7-code`，勿混）；7 天配额刷新制 | omp 内置 kimi-code provider；CLI MIT 开源（TS）可直读登录实现 |
| ChatGPT（codex） | 同上 | JWT exp 解码；`chatgpt_plan_type` 档位差异 | `omp-chatgpt-bypass-import.sh` |
| Claude | 同上 | 凭据存储路径确认 | omp `CLIPROXY_TYPE_TO_PROVIDER` 内置映射 |
| custom endpoint | base_url + api_key 表单 | 连通性冒烟 | Hermes `custom_providers` 范式 |

### 风险与待验证

| # | 风险 | 验证/缓解 |
|---|------|----------|
| R1 | 飞书 PersonalAgent「批量引导他人创建」的政策与 API 配额 | 2～3 真实用户小流量先行；不过门不开放注册 |
| R2 | 多 WS 长连接单进程上限 | 压测；超限拆多进程（M 的 `@.service` 模板复用） |
| R3 | dev198 单机算力 / 容器并发 | P1 观测；P2 前定扩容（Studio / 云） |
| R4 | DMIT 出网带宽多用户共享 | 监控；必要时按用户分节点 |
| R5 | 某家 OAuth 流无法服务器化 | 实测清单逐家过；fallback 凭据上传 |
| R6 | 平台保管订阅级凭据的安全责任 | AES + 隔离 + 审计脱敏 + 一键撤销；P1 验收含安全项 |

### H 明确不做（2026-07-24 更新）

- **不**共享川哥个人 OAuth 给任何用户
- **不** fork grok-build 内核（原样当二进制）
- **不**用 LangBot / AstrBot / coze 当底座（只抄零件）
- R1 未过验证前**不**开放注册
- 无 oracle 的「全自动智能路由」不当唯一入口（保留旧条目）
- P1 **不**做计费系统（体验档定额粗控即可）

### 预估

| 阶段 | 工程 |
|------|------|
| H-P1 | 1～2 周 |
| H-P2 | 2～3 周 |
| H-P3 | 按需迭代 |

### 决策待办（启动时川哥拍板）

| # | 问题 | 建议 |
|---|------|------|
| HD1 | 内测名单 | ✅ 已定（2026-07-24）：首批 1 人 `ryan.lu@futurus.co`（Ryan · **企业租户**——正好覆盖 R1 实测点 a） |
| HD2 | 体验档预算 | ✅ 已定（2026-07-24）：**不设预算上限——内测期纯 BYOS**（用户自己订阅，平台无成本敞口）；体验档非 P1 必做项，留作开放注册时的产品选项 |
| HD3 | P1 引擎范围 | ✅ 已定（2026-07-24）：**grok build + Kimi Code** 双引擎（Kimi 从 P2 提前到 P1） |
| HD4 | 控制面域名 | ✅ 已定 **`ai.kidshub.cn`**（2026-07-24，kidshub.cn 阿里云最新托管）；部署位阿里云 HK |
| HD5 | M（川哥三 Bot）与 H 关系 | M 可作为多 App 连接池的首个消费者与 H-P1.1 合并实施，或独立推进 |

---

## 推荐推进节奏

```
现在 ──L 使用/冒烟──► 2 周后 review 串台率
                         │
                    摩擦大？──是──► 启动 M
                         │否
                         └── 停在 L，精力回产品/管理本身

H 已定稿（2026-07-24 BYOS 多用户平台）──► 川哥说「启动方案 H」+ 过 P1 门禁再动工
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
| 2026-07-24 | **H 规划定稿（BYOS 多用户平台）**：三轮推演收敛（对标调研 / 三层账号模型 / 五组件 / P1–P3 / OAuth 实测清单）；只规划未授权实施 |
| 2026-07-24 | **P1 交互规格 + 部署拓扑补章**：Bot 先行/订阅后置/体验档垫底四步旅程 + 状态机；控制面上云（阿里云 HK 挂域名）/ 执行面 dev198 不暴露公网 |
| 2026-07-24 | **记忆/KB/Skills 分层体系设计补章**：L0-L3 四层模型 + symlink→容器挂载合成 + 记忆隐私红线 + skills 三源（Skills.sh/ClawHub 对接 + org 级 + 个人）+ 三道安全门 |
| 2026-07-24 | **BYOS 加入 Kimi Code**：订阅 ~$19/月 7天配额制、CLI MIT 开源、omp 内置 provider；国内门槛最低建议 P2 首位 |
| 2026-07-24 | **H 启动（川哥口令）· Sprint 0 完成**：ai.kidshub.cn DNS+TLS+占位页公网可达；dev198 分支+目录骨架；R1 案头通过（自建自用不触共享限制） |
| 2026-07-24 | **HD1-3 拍板**：内测首批 Ryan（futurus 企业租户，覆盖 R1 实测点）；内测纯 BYOS 无体验档；P1 双引擎 grok build + Kimi Code |
| 2026-07-24 | **P1.1/P1.2 真机验收**：多App连接池+用户模型✅；动作③暴露目录隔离≠文件隔离❌ → P1.3 升级 bwrap 沙箱（原语实测挡住越界），设为开通真实用户前置门 |
| 2026-07-24 | **P1.3b bwrap 沙箱实施完成**：user grok 进程挂载隔离，cc 独立复核动作③同路径已挡（No such file），grok 沙箱内跑通，owner 零变化；待真机窗口终验 |
| 2026-07-24 | **P1.3b 真机验收通过**：测试 Bot 沙箱内 grok 尝试读 owner PROMPT.md → session 铁证 No such file/不存在（对比上次读出内容），修复生效；动作②建文件功能正常；关窗恢复生产（踩 pkill 自杀坑已恢复+记忆强化） |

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
