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

## 变更日志

| 日期 | 动作 |
|---|---|
| 2026-07-17 | 初始化 R01–R15（通道约定 + 画板搬运实操 + 自改进三件套） |
| 2026-07-17 | R16–R19：Active Plan / Auditor / 预算熔断 / skills-first |
