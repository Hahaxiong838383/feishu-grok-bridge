# 行为规则（Accumulated Behavioral Rules）

> 闭环：人审/纠正 → 本文件晋升规则 → 下次会话加载 → 提交前自检  
> 原则：单调增长、可审计、可跨会话；不改模型权重。  
> 详情流程见 skill `agent-self-improve`。

## 如何晋升（Review → Rule）

当川哥纠正、踩坑复盘、或生产事故可泛化时，**追加**一条规则（禁止 silently 只改代码不记规则）：

```markdown
### RXX — <一句话约束>
- **Added:** YYYY-MM-DD
- **Source:** 用户纠正 | 生产事故 | 自检发现 | PR 评审
- **Trace:** <会话/任务简述，勿写 secret>
- **Scope:** <适用场景，如 多维表搬运 / 飞书发送 / git>
- **Constraint:** <必须 / 禁止 … 可执行一句>
- **Anti-pattern:** <错误写法>
- **Correct:** <正确写法>
- **Checklist:** SR-N
```

- 能复现 → 升规则；一次性笔误 → 不升。  
- 冲突时**收窄 Scope** 或改写旧规则，保留 Rule ID。  
- 站队级偏好可同步 `AGENTS.md`；全局偏好可写 ai-memory `scope: global`（仅用户明确要求时）。

---

## 规则库

### R01 — 执行型：禁止只甩步骤
- **Added:** 2026-07-17
- **Source:** 通道约定 / 用户偏好
- **Scope:** 飞书通道一切改/修/跑/查
- **Constraint:** 必须自己调工具完成；禁止只输出操作步骤让用户做
- **Anti-pattern:** 「你可以运行 lark-cli …」然后停手
- **Correct:** 直接 `lark-cli` / MCP / 改文件，做完中文简报
- **Checklist:** SR-1

### R02 — 飞书域名不走境外代理
- **Added:** 2026-07-17
- **Source:** 生产通道
- **Scope:** lark-cli / 飞书 OpenAPI
- **Constraint:** `LARK_CLI_NO_PROXY=1`；NO_PROXY 含 `.feishu.cn,.larksuite.com`
- **Checklist:** SR-2

### R03 — 禁止泄露 secret
- **Added:** 2026-07-17
- **Source:** 安全约定
- **Scope:** 任何输出
- **Constraint:** 不输出 App Secret / token / 私钥 / .env 明文
- **Checklist:** SR-3

### R04 — 高危破坏拒绝
- **Added:** 2026-07-17
- **Source:** 安全约定
- **Scope:** shell
- **Constraint:** 拒绝 `rm -rf /`、mkfs、dd 写盘、关机等；git **禁止 force push main**
- **Checklist:** SR-4

### R05 — 多维表标题前缀对称
- **Added:** 2026-07-17
- **Source:** 画板→表实操
- **Trace:** kidshub 样板 / 4.1-x 搬运
- **Scope:** `tblWV1bopvDT6DTr` 及同类目标树
- **Constraint:** L1=`子目标 N：` · L2=`里程碑：` · L3=`任务 N：`；写入前查重，禁止叠写前缀
- **Anti-pattern:** `里程碑：里程碑：07 月`；L1 无序号
- **Correct:** `子目标 1：…` / `里程碑：07 月（…）` / `任务 1：…`
- **Checklist:** SR-5

### R06 — 父子关系三件套（漏一项树挂不齐）
- **Added:** 2026-07-17
- **Source:** 删「父记录」导致缩进失效事故
- **Scope:** 产品研究部目标多维表
- **Constraint:**
  - 层级字段：`产品研究部父记录视图【勿删】`（及同步 `父记录 3` 若存在）
  - L2 父 → L1；L3 父 → **对应 L2**（禁止任务直接挂 L1 当子记录）
  - `承接里程碑`：L2/L3 → L1
  - `承接4.x`：**仅 L1** 写 L0；L2 宜留空（写了会与子目标在 4.1 下平级）
- **Anti-pattern:** 只写承接字段不写父记录；L2 填 承接4.x=L0 导致「消失/平铺」
- **Correct:** 抄 kidshub / 现有 50x·贾维斯 树
- **Checklist:** SR-6

### R07 — 禁止编造人员 open_id
- **Added:** 2026-07-17
- **Source:** bot 通讯录 scope 不足
- **Scope:** 主责人* / 协作人
- **Constraint:** 从本表已有记录读 ou_，或用户 L1 点选后批量同步；禁止瞎编
- **Checklist:** SR-7

### R08 — 完成标准冲突以用户确认为准
- **Added:** 2026-07-17
- **Source:** 小可延迟 100ms vs 1000ms
- **Scope:** 画板指标写入
- **Constraint:** 画板「完成标准」与「指标定义」冲突时先标红确认，再统一写入
- **Checklist:** SR-8

### R09 — 不编造画板没有的月卡
- **Added:** 2026-07-17
- **Source:** 50x 仅 7–9 月
- **Scope:** 里程碑搬运
- **Constraint:** 画板无 10–12 月则不造；主题型里程碑可无月份
- **Checklist:** SR-9

### R10 — 对外 skill 必须脱敏
- **Added:** 2026-07-17
- **Source:** 导出 skill
- **Scope:** `exports/*public*`
- **Constraint:** 公开包不得含 wiki/base/record/ou_/姓名/企业域名
- **Checklist:** SR-10

### R11 — 纠正必须晋升规则
- **Added:** 2026-07-17
- **Source:** Accumulated Behavioral Rules 闭环落地
- **Scope:** 全通道
- **Constraint:** 用户明确纠正且可泛化 → 当次任务内写入本文件（新 Rxx）；纯事实记忆走 plans/durable
- **Checklist:** SR-11

### R12 — 记忆访问：先 plan 再检索
- **Added:** 2026-07-17
- **Source:** MemCon 启发式落地
- **Scope:** 续聊 / 多维表 / 已知项目任务
- **Constraint:** `plans/*` 有匹配交接文优先读；禁止一上来狂搜 memory 冲淡上下文
- **Checklist:** SR-12

### R13 — 简单任务 NoOp 记忆
- **Added:** 2026-07-17
- **Source:** MemCon
- **Scope:** 单步查询、问候、与历史无关的小改
- **Constraint:** 不强制 memory_search；不堆无关 handoff
- **Checklist:** SR-13

### R14 — 失败则换检索（Re-Retrieve）
- **Added:** 2026-07-17
- **Source:** MemCon stuck
- **Scope:** 工具/检索连续失败
- **Constraint:** 同类失败 ≥2 次 → 换关键词、换 skill、换 `--as bot/user`，禁止原样死循环
- **Checklist:** SR-14

### R15 — 会话末可重生快照
- **Added:** 2026-07-17
- **Source:** 静默态突触记忆类比 + handoff 约定
- **Scope:** 长任务中断 / 用户说先到这 / 跨会话
- **Constraint:** handoff 只留：目标、关键 record_id、未完成步、阻塞；禁止整段 transcript
- **Checklist:** SR-15

---


### R16 — 多步任务外置 Active Plan（Plover）
- **Added:** 2026-07-17
- **Source:** Plover plan-centric interaction
- **Scope:** ≥3 工具步 / 写多维表 / 批量 API
- **Constraint:** 维护 `plans/_active-plan.md`；Completed 冻结；纠正只改 Pending + Replan log
- **Anti-pattern:** 静默改已完成步；失败整段重来抹掉证据
- **Correct:** 见 `plans/ACTIVE_PLAN_TEMPLATE.md`
- **Checklist:** SR-16

### R17 — 写后 Auditor 回读（BrainPilot）
- **Added:** 2026-07-17
- **Source:** BrainPilot Auditor agent
- **Scope:** 任何声称「已写入飞书/已完成」的交付
- **Constraint:** 写后必须 get/list 回读关键记录；核对前缀与父子；无证据不得报完成
- **Anti-pattern:** 只看 API ok:true 不抽查字段
- **Correct:** 搬表走 skill Step 5；至少抽查 L1+L2+L3 各 1
- **Checklist:** SR-17

### R18 — 工具预算与同类失败熔断
- **Added:** 2026-07-17
- **Source:** Cost-aware security agent eval
- **Scope:** 全通道工具调用
- **Constraint:** simple/normal/heavy 软上限 15/40/80；同类失败 2～3 次停并汇报；禁止原样死循环
- **Anti-pattern:** 权限错误连打 10 次同一命令
- **Correct:** Re-Retrieve 或熔断；`scripts/tool_budget_hint.py`
- **Checklist:** SR-18

### R19 — Skills-first
- **Added:** 2026-07-17
- **Source:** BrainPilot skills-first preflight
- **Scope:** 非平凡任务
- **Constraint:** 动手前加载匹配 skill；禁止凭印象写表字段
- **Checklist:** SR-19

### R20 — 多维表「进展」必须人话
- **Added:** 2026-07-21
- **Source:** 用户纠正（游戏+AI 进展写成编码堆砌不可读）
- **Scope:** 任何写入 `进展` 字段（含子目标/里程碑/任务回填、引用对齐、状态提醒代填）
- **Constraint:**
  - 用同事能看懂的中文写清：做了什么、跟谁对齐、现在卡在哪、下一步是什么、交付在哪
  - 可带编码/链接作索引，但**不能**只堆「对齐编码XXXX『长标题』表侧进行中」
  - 对方进展为空时直说「对方还没写进展/还没开始」，禁止用术语伪装完成度
  - 标题字段（`3.1 公司目标`）可保留原文便于搜索；**进展**与标题职责分开
- **Anti-pattern:** `对齐产品接口人编码2482「里程碑：07 月（…）」进展/交付：…下属任务对齐编码2488「任务 1：…」（表侧进行中）`
- **Correct:** `7 月跟产品接口人同月对齐：对方那边 2482 已挂 P003 小程序 UI 文档；2488/2489 还在做。我们据此定原型范围并启动。`
- **Checklist:** SR-20

### R21 — 新建飞书文档必须用用户身份（所有者=川哥）
- **Added:** 2026-07-22
- **Source:** 用户纠正（bot 创建文档导致所有者非本人、无法移入知识库）
- **Scope:** 任何新建云文档 / Wiki 节点 / 作为交付物挂表的 docx
- **Constraint:**
  - **创建** `docs +create`、`wiki +node-create`（及等价新建文档）**必须** `--as user`，确保**文档所有者是川哥**（`ou_6bde3a204c8499a3b6c26677c7c9a070`），禁止默认 `--as bot` 建交付文档
  - 需要落在知识库目录下时：优先 `wiki +node-create --as user --parent-node-token <目录/父节点> --space-id <space>`，再 `docs +update --as user` 写正文；勿先 bot 建云空间文档再硬搬
  - 若目标是 Drive 文件夹：`docs +create --as user --parent-token <folder>`（仍用 user）
  - **读取 / 改多维表 / 发 Bot 消息** 仍可用 `--as bot`；与「新建文档所有权」分开
  - 历史 bot 文档：先 `drive +member-add` 授权用户，必要时 `transfer_owner` 给用户后再移动；无法 docs-to-wiki 时改为 user 在目标下新建并拷正文，再改表侧「交付物」链接
- **Anti-pattern:** `lark-cli docs +create --as bot ...` 写交付物
- **Correct:** `lark-cli wiki +node-create --as user --parent-node-token …` → `docs +update --as user --command overwrite …`
- **Checklist:** SR-21

### R22 — 线下会议必须约会议室（优先 5 楼→2 楼）
- **Added:** 2026-07-28
- **Source:** 用户纠正：组织能力诊断两场日程未约会议室
- **Scope:** 飞书日历代约线下会（访谈/评审/对齐等）；管理侧细则见 `leader/BEHAVIORAL_RULES.md` LR05
- **Constraint:**
  - 线下会**必须**挂会议室资源（`omm_`），禁止只建人日程
  - 优先级：**F5 → F2**；`+room-find --floor F5` 无可用正式会议室再 F2
  - 排除车位/改装车等非会场（名称含改装车/竞品车辆/P0003 或 capacity=1 车类）
  - 创建：`+create --attendee-ids ou_…,omm_…`；补订：`+update --add-attendee-ids omm_…`
- **Anti-pattern:** 访谈日程无会议室
- **Correct:** 先 room-find 再 create/update，回读 attendees 含 resource
- **Checklist:** SR-22

### R23 — 提醒/指派他人时必须「任务描述 + 编码」，禁止只甩编码
- **Added:** 2026-07-29
- **Source:** 用户纠正（提醒子贤/宣凯时写「表 3177/3178」别人看不懂）
- **Scope:** **全局 · 全通道全身份**（管理 / 产品 / AI 及任何飞书会话）。任何**发给他人**的任务相关沟通：私信、群消息、文档评论 @、派活说明、催更、会后待办、日程描述里的协作动作
- **Constraint:**
  - 先写**人能看懂的任务描述**（要做什么 / 交什么 / 何时 / 为啥），再附**对应编码**作索引
  - 推荐句式：`请完成「…任务描述…」（编码 3177）…` 或 `「完成产设首诊必交材料与切片清单」· 编码 3177`
  - **禁止**对协作方只写：`更新 3177/3178`、`盯一下 2775`、`表 3176 已完成` 而无描述
  - 编码可省略仅当对方上下文已有完整任务名且当轮无歧义；默认**描述必有、编码建议带**
  - 与 R20 互补：R20 管表内「进展」字段；**R23 管对人说话**（提醒/指派/催办）
  - 落地 skill（全局）：`feishu-channel-rules`（alwaysActive）· `lark-im` · `lark-drive`（评论）· `bitable-status-sync-remind` · `lark-schedule-collab`；管理域另见 LR06
- **Anti-pattern:** `组织能力诊断（表 3177/3178 已更新）请按节点回填`
- **Correct:** `请在作业包里补齐「产设首诊必交材料与全切片清单」（编码 3177），并准备「三线访谈打分与协作三题」所需方案材料（编码 3178）。节点：…`
- **Checklist:** SR-23

### R24 — 交付文档版本记录必须置顶且倒序
- **Added:** 2026-07-29
- **Source:** 用户纠正（117 指标文档：版本记录应在文档顶部，便于人类阅读）；续：版本须倒序、最新在上
- **Scope:** 方案 / 指标 / 机制 / 评审等**交付用**飞书 docx（及本地同源 md）；全通道起草与 overwrite
- **Constraint:**
  - 标题与元信息之后、正文结论之前：放 **版本记录表**（版本 | 日期 | 说明）
  - **倒序**：最新版本号在**表最上一行**；新版本**插入表顶**，禁止正序（旧→新）把最新埋在底下
  - **禁止**文末单独维护版本节、禁止双份版本表
  - 打开文档顺序默认：**版本（改了什么）→ 结论 → 逻辑/定义 → 明细**
  - 改口径升次版本；仅结构调整可用 patch 号并写「口径不变」
  - 落地：`lark-doc` skill · 管理 **LR07** · `ai-collab-method` 交付结构
- **Anti-pattern:** 版本表放在 §12 文末；或正序排列导致最新在最下
- **Correct:** 页头元信息 → 版本记录（最新在上）→ §0 结论
- **Checklist:** SR-24

### R25 — 表格内只写人名，禁止 @/mention / 裸 ou_
- **Added:** 2026-07-29 · **Revised:** 2026-07-29（二次纠正）
- **Source:** 用户纠正 117 会签：表内是**艾特人名**（@ 刘子贤）而非应填的纯文本人名；另：旧标签 `<mention-user>` 写入后会变成明文 `ou_…` 标签
- **Scope:** 交付 docx/本地 md 的**表格单元格**（会签、意见、分工、名单等）；全通道
- **Constraint:**
  - 表格单元格**只写中文人名纯文本**（如 `刘子贤`）
  - **禁止**表内任何 @ 形态：`<cite type="user" …>`、旧 `<mention-user …/>`、裸 `ou_` / open_id
  - 需要 @ 通知：放**表外正文**用 **`<cite type="user" user-id="ou_…"></cite>`**（现行 CLI/XML，可渲染为可点 @人名），或 `drive +add-comment` 的 mention
  - **禁止**再用旧标签 `<mention-user id="ou_…"/>`（写入后常落成字面量，界面直接露出 `ou_…` 代码段）
  - 可并存：表外 @ 通知 + 表内人名供填写
  - 写后回读：表内 `cite`/`mention-user`/`user-id=` 计数应为 0；表外 cite 应带 `user-name`
  - 落地：`lark-doc` · `feishu-channel-rules` · 管理 **LR08**
- **Anti-pattern:** 表内 `@刘子贤` / `<cite type="user" …>` / 明文 `<mention-user id="ou_xxx"/>`
- **Correct:** 表上「请 <cite type="user" user-id="ou_…"/> 会签」+ 表内 `| 产品 | 刘子贤 | （请填） |`
- **Checklist:** SR-25

## 变更日志

| 日期 | 动作 |
|---|---|
| 2026-07-17 | 初始化 R01–R15（通道约定 + 画板搬运实操 + 自改进三件套） |
| 2026-07-17 | R16–R19：Active Plan / Auditor / 预算熔断 / skills-first |
| 2026-07-21 | R20：多维表「进展」人话（用户纠正） |
| 2026-07-22 | R21：新建飞书文档必须 `--as user`（所有者=川哥） |
| 2026-07-28 | R22：线下会必须约会议室（优先 F5→F2） |
| 2026-07-29 | R23：提醒他人须任务描述+编码，禁止只甩编码 |
| 2026-07-29 | R24：交付文档版本记录置顶且倒序（最新在上） |
| 2026-07-29 | R25：表格内只写人名，禁止 mention/裸 ou_ |
| 2026-07-29 | R25 修订：表内禁 @（cite）；表外 @ 用 cite；禁旧 mention-user（易落明文 ou_） |
