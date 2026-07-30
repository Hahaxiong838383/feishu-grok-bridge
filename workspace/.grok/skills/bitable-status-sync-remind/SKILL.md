---
name: bitable-status-sync-remind
description: >
  按多维表「预计开始/完成时间」自动切换「状态」，并向主责人飞书私信提醒填写「进展」与「交付物」链接。
  默认针对产品研究部 4.2-4 可视化经营看板树（L0 承接4.x 子树）。
  Triggers: 状态同步, 进展提醒, 按日期改状态, 交付物提醒, status sync, progress remind,
  4.2-4 状态, /bitable-status-sync, 该更新进展了。
---

# 多维表状态同步 + 进展/交付物提醒

把 **起止时间 → 状态** 自动化，并对 **进行中/逾期且进展或交付物为空** 的记录发飞书提醒。

## 何时用

- 用户说：按日期改状态 / 提醒我更新进展 / 交付物链接 / 4.2-4 该干什么了
- 周期性 standup：每天或每周跑一次本 skill 脚本
- 刚批量写完起止时间后，需要立刻对齐状态

## 默认目标（4.2-4）

| 项 | 值 |
|----|-----|
| Wiki 视图 | `https://futurus.feishu.cn/wiki/OP4wwwuv8iIxHJkRswCccBHbnGe?table=tblWV1bopvDT6DTr&view=vewHHFfTk4` |
| base_token | `UVtzbzTSta1eiMs0Fytcd4BIn7e`（以 `+url-resolve` 实时为准） |
| table | `tblWV1bopvDT6DTr` |
| L0 | `recvcv569SzdwV`（4.2-4） |
| 主责提醒 | 陈川 `ou_6bde3a204c8499a3b6c26677c7c9a070` |

换目标树时：改 `--l0` / `--view-url` / `--remind-user-id`。

## 状态规则（选项：未开始 / 进行中 / 已完成 / 受阻）

| 条件 | 自动结果 |
|------|----------|
| 当前为 **已完成** 或 **受阻** | **不改**（人工终态） |
| 无起止时间 | 跳过 |
| today **&lt;** 开始 | → `未开始` |
| 开始 ≤ today ≤ 结束 | → `进行中` |
| today **&gt;** 结束 且非已完成 | → `进行中`（**逾期**，只提醒不自动完成） |

**禁止**自动写成 `已完成`：必须人填进展/交付物后再改。

默认 **跳过** 旧 A1/A2 历史行（`recvcv66*` / `recvpCG*`）。需要时加 `--include-history`。

## 提醒规则

对「进行中」或「日期落在窗口内/已逾期」的记录，若：

- `进展` 为空，或
- `交付物` 为空  

则列入提醒清单，附：标题、起止、record_id、交付物要求首行、视图链接、填写模板。

## 代填 / 回写「进展」时（R20 · 人话）

Agent 或脚本若**代写进展**（不仅是提醒），必须用人话：

| 要写清 | 说明 |
|--------|------|
| 做了什么 | 本周/本阶段实质动作 |
| 跟谁对齐 | 协作方姓名 + 可选编码（索引，非正文堆砌） |
| 卡点 | 对方未启动 / 缺材料 / 等评审 等直说 |
| 下一步 | 日期或动作一句 |
| 交付在哪 | URL 或「暂无，等子项汇总」 |

- **禁止**：`对齐编码XXXX「原文长标题」表侧进行中、进展待填` 这类机器句
- **标题**（`3.1 公司目标`）可保留表内原文便于搜索；**进展**与标题职责分开
- 提醒模板默认：`YYYY-MM-DD：本周完成…；阻塞…；下周…` + `交付物：https://…`

## 对人提醒 / 催办时（全局 R23 · 描述 + 编码 · 全通道）

**本 skill 为全局 skill**（不限管理身份；产品/AI 通道催办同样适用）。  
私信、评论 @、派活催更时（发给协作人而非只写表）：

| 顺序 | 内容 |
|------|------|
| 1 | **任务描述**（要做什么 / 交什么 / 节点）——同事不看表也能懂 |
| 2 | **编码**作索引（如 `编码 3177`） |
| 3 | 链接（作业包 / 总说明 / 视图） |

- **禁止**：`请更新 3177/3178`、`盯一下表 2775`、`3176 已完成请配合`
- **正确**：`请完成「产设首诊必交材料与全切片清单」（编码 3177）；并为「三线访谈打分与协作三题」（编码 3178）准备方案材料。节点：…`
- 清单行格式优先：`任务标题（编码 NNNN）· 日期 · 状态`，**标题在前、编码在后**
- 规则源：`workspace/BEHAVIORAL_RULES.md` R23 · alwaysActive `feishu-channel-rules`

## 执行（Agent 必做）

```bash
export LARK_CLI_NO_PROXY=1
python3 ~/.grok/skills/bitable-status-sync-remind/scripts/sync_status_and_remind.py \
  --base-token UVtzbzTSta1eiMs0Fytcd4BIn7e \
  --table-id tblWV1bopvDT6DTr \
  --l0 recvcv569SzdwV \
  --view-url 'https://futurus.feishu.cn/wiki/OP4wwwuv8iIxHJkRswCccBHbnGe?table=tblWV1bopvDT6DTr&view=vewHHFfTk4' \
  --remind-user-id ou_6bde3a204c8499a3b6c26677c7c9a070
```

项目内路径（本仓库）：

```bash
python3 .grok/skills/bitable-status-sync-remind/scripts/sync_status_and_remind.py \
  --base-token UVtzbzTSta1eiMs0Fytcd4BIn7e \
  --table-id tblWV1bopvDT6DTr \
  --l0 recvcv569SzdwV \
  --view-url 'https://futurus.feishu.cn/wiki/OP4wwwuv8iIxHJkRswCccBHbnGe?table=tblWV1bopvDT6DTr&view=vewHHFfTk4' \
  --remind-user-id ou_6bde3a204c8499a3b6c26677c7c9a070
```

常用开关：

| 开关 | 作用 |
|------|------|
| `--dry-run` | 只打印，不写表不发消息 |
| `--no-remind` | 只同步状态 |
| `--today YYYY-MM-DD` | 固定「今天」（测试/补跑） |
| `--include-history` | 包含旧 A1/A2 |

## Agent 流程

1. `export LARK_CLI_NO_PROXY=1`
2. 需要时 `+url-resolve` 确认 base_token
3. 跑脚本（默认即写状态 + 私信主责）
4. Auditor：对变更条 `+record-get` 抽查 `状态`；确认 remind `ok`
5. 中文简报：切换条数、需填进展条数、逾期条数、消息是否送达
6. 勿泄露 token/secret

## 依赖

- `lark-cli`（base + im）
- bot 身份可写多维表；bot 可向主责 `open_id` 发私信（用户在应用可用范围内）
- 字段名固定：`状态` / `进展` / `交付物` / `预计开始时间*` / `预计完成时间*` / `3.1 公司目标` / `承接4.x`

## 与 4.2-4 笔记

- `plans/org-424-smart-enrich.md` — SMART 与人员起止
- `plans/org-424-bitable.md` — 树结构

## 扩展

- 其它 L0：换 `--l0` 与视图 URL 即可复用同一脚本
- **整表主责到期扫描（推荐，Agent 也能「收到」）**：见下方 `p2_due_scan_and_remind.py`
- 定时：`deploy/systemd/grok-p2-due-remind.timer` 每日 09:05；4.2-4 状态同步仍可另排

## P2 主责到期扫描（人 + Agent 双收）

多维表**原生**「记录到期提醒」只推给人（主责/关注人），**不会**进入 Grok Bot 会话。  
要用 Agent 也能对齐到期项：每日扫 **主责人=指定 ou_** 且有「预计完成时间*」的记录 → **飞书私信主责** + 写 **Agent 收件箱**。

```bash
export LARK_CLI_NO_PROXY=1
python3 ~/.grok/skills/bitable-status-sync-remind/scripts/p2_due_scan_and_remind.py
# 或项目内：
python3 .grok/skills/bitable-status-sync-remind/scripts/p2_due_scan_and_remind.py \
  --horizon-days 2 --overdue-max-days 45 --quiet-if-empty
```

| 项 | 值 |
|----|-----|
| 默认主责 | 陈川 `ou_6bde3a204c8499a3b6c26677c7c9a070` |
| Agent 收件箱 | `workspace/leader/inbox/P2_DUE_LATEST.md`（+ `.json`） |
| systemd | `grok-p2-due-remind.timer` · 每日 09:05 |
| 范围 | 今日到期 / 即将到期(≤horizon) / 逾期(≤overdue-max-days) 且非已完成/受阻 |

**与 4.2-4 状态同步脚本的区别**

| | `sync_status_and_remind.py` | `p2_due_scan_and_remind.py` |
|--|--|--|
| 范围 | 单 L0 承接4.x 子树 | 主责人名下整表有完成日记录 |
| 写状态 | 会按日期改「状态」 | **只读扫描**，不改表 |
| 产出 | 进展空提醒 | 到期/逾期清单 + inbox |

管理会话若用户说「到期提醒 / 该跟进啥了」：先读 `leader/inbox/P2_DUE_LATEST.md`，必要时重跑本脚本。
