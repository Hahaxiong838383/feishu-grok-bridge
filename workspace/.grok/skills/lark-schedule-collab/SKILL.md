---
name: lark-schedule-collab
version: 1.0.2
description: |
  飞书代约协作日程 / 出差占位 / 邀人+人话描述：可复用、无个人坐标的全局工作流。
  定位事件 → freebusy/冲突扫 →（线下）room-find 订会议室 → create/update 邀 ou_/omm_ →
  描述写 MODE+BRO+P2 → 回读 attendees/时段 → 冲突提示给人。
  Triggers: 约协作人, 约日程, 邀人参会, 出差日程, 代约会议,
  补会议室, room-find, 邀协作人进日历, 更新行程描述, /lark-schedule-collab,
  /约日程, schedule collab, calendar invite collab
metadata:
  requires:
    bins: ["lark-cli"]
  depends:
    - lark-calendar
    - lark-contact
    - lark-shared
    - ai-collab-method
  source_case: "组织协作日程与多日出差的脱敏通用流程"
---

# lark-schedule-collab · 代约协作日程（全局）

> 从多日出差、协作邀约与行程迭代场景提炼，不保存任何真实姓名、open_id、邮箱或 event ID。
> **底层能力**用 `lark-calendar`；本 skill 管**组织内默认流程与验收**，禁止只建空标题日程。

## 何时用

- 用户说：约/邀某位协作人进入某场或多日行程
- 出差占位、融资/政府/园区等**多日**日程：写清描述、改时段、改地点
- 线下会：必须挂会议室（R22 / LR05）
- 已有日程要**补人 / 补描述 / 改行程**，不要重造除非用户要求

## 何时不用

- 纯查今日安排 → `lark-calendar +agenda`
- 纯智能找空档无执行 → `+suggestion` 后仍回本 skill 创建
- 视频会纪要 → `lark-vc` / `lark-minutes`

## 前置（每次）

```bash
export LARK_CLI_NO_PROXY=1
# 写操作优先 --as user（以当前授权用户为日历发起人）
```

1. 读本 skill + 必要时读 `lark-calendar` / `lark-shared`
2. 心里定 **MODE**（concise/normal）；缺 O 则 3 行草案问用户，禁止默默编造会面目的
3. 人员 **ou_ 不编造、不写死**：每次按当前用户输入实时查询；多人同名时先让用户确认。

查询示例：

```bash
lark-cli contact +search-user --as user --query "<协作人姓名>"
```

## 执行流水线（必须按序）

```
1 定位  → 2 冲突扫 → 3 会议室(线下) → 4 创建或更新 → 5 邀人/挂房
  → 6 回读 → 7 人话汇报(+冲突提示)
```

### 1. 定位事件

- **已有日程**（关键词/日期已知）：

```bash
lark-cli calendar +search-event --as user \
  --query "<主题关键词>" --start "<YYYY-MM-DD>" --end "<YYYY-MM-DD>"
# 或 agenda
lark-cli calendar +agenda --as user --start "<YYYY-MM-DD>" --end "<YYYY-MM-DD>"
```

记下：`calendar_id`、`event_id`、现有 attendees、起止时间。  
多日行程 **逐日各一条**，分别更新，勿把 Day2 信息只写在 Day1。

- **全新日程**：进步骤 2～4 后用 `+create`。

### 2. 冲突扫（主责 + 关键协作人）

```bash
lark-cli calendar +freebusy --as user \
  --attendee-ids "<ORGANIZER_OPEN_ID>,<COLLABORATOR_OPEN_ID>" \
  --start "<START_ISO8601>" \
  --end "<END_ISO8601>"
```

- 无硬冲突 → 继续  
- 有冲突 → **仍可建**（出差常覆盖例会），但汇报必须点名冲突标题/时段，问是否代请假/改约  
- 时间未定 → 先 `+suggestion`，**用户确认后再 create**

### 3. 会议室（仅线下 · 办公室会）

**出差外埠 / 政府接待 / 园区**：**不订公司会议室**，`location.name` 写实地即可。  
**公司楼内线下会**：必须订房（R22/LR05）。

```bash
# 按当前组织规则选择首选楼层
lark-cli calendar +room-find --as user --floor "<PREFERRED_FLOOR>" --min-capacity 2 \
  --slot "<START_ISO8601>~<END_ISO8601>"
# 首选无空闲会议室时再查备用楼层
lark-cli calendar +room-find --as user --floor "<FALLBACK_FLOOR>" --min-capacity 2 \
  --slot "<START_ISO8601>~<END_ISO8601>"
```

**排除**（不当会议室）：车位、车辆、设备或其它非会议室资源。会议室名称和资源 ID
必须以本次 `room-find` 返回为准，禁止把历史会议室名或 `omm_` 写死。

创建：`--attendee-ids ou_…,ou_…,omm_…`  
补订：`+update --add-attendee-ids omm_…`

### 4. 创建或更新

**标题 `summary`**：主题清晰；**不要**塞一长串时间地点人名（地点进 location，人进 attendees）。  
好例子：`外地项目协作（Day1·园区+会谈+晚宴·过夜）`

**描述 `description`**：必须人话 + 可验收，模板见 [references/description-bro-p2.md](references/description-bro-p2.md)。最少含：

- MODE + 线下/线上  
- B / R / O1 / O2  
- P2：主责·协作 / 时段 / 步骤或行程 / 交付物 / 验收 / 风险（含已知冲突）  
- C 小检一句  

**新建：**

```bash
lark-cli calendar +create --as user \
  --summary "……" \
  --start "<START_ISO8601>" \
  --end "<END_ISO8601>" \
  --description "$(cat /tmp/event_desc.txt)" \
  --attendee-ids "<COLLABORATOR_OPEN_ID>"
# 有会议室时把 omm_ 一并写入 attendee-ids
```

**改已有（推荐 shortcut）：**

```bash
lark-cli calendar +update --as user \
  --calendar-id "<CAL_ID>" --event-id "<EVENT_ID>" \
  --summary "……" \
  --description "$(cat /tmp/event_desc.txt)" \
  --start "<START_ISO8601>" \
  --end "<END_ISO8601>" \
  --add-attendee-ids "<COLLABORATOR_OPEN_ID>"
```

**改 location / 复杂 patch**（`+update` 无 location 时）：

```bash
lark-cli schema calendar.events.patch
lark-cli calendar events patch --as user \
  --calendar-id "<CAL_ID>" --event-id "<EVENT_ID>" \
  --data @exports/cal_patch_xxx.json
```

`--data` 示例字段：`summary` / `description` / `location: {name}` / `start_time`+`end_time`（Unix **秒字符串** + `timezone: Asia/Shanghai`）。

时间换算**禁止心算**，用系统命令：

```bash
date -d "<YYYY-MM-DD HH:MM:SS +08:00>" +%s
```

### 5. 邀人规则

| 场景 | 做法 |
|------|------|
| 用户点名邀请协作人 | 实时查询其 open_id，再用 `--add-attendee-ids`；`need_notification` 默认开 |
| 已在名单 | 不重复邀；汇报写「已在参会人，未重邀」 |
| 只改行程不改人 | 只 patch 描述/时段/地点 |
| 会议室 | resource `omm_`，与用户 ou_ 并列 |

### 6. Auditor 回读（写后必做 · 无证据不报完成）

```bash
lark-cli calendar +get --as user --calendar-id "<CAL_ID>" --event-id "<EVENT_ID>"
# 或
lark-cli calendar event.attendees list --as user \
  --params "{\"calendar_id\":\"<CAL_ID>\",\"event_id\":\"<EVENT_ID>\"}"
```

检查：

- [ ] summary / 起止 / location 与用户最新口述一致  
- [ ] description 含 O1、P2 验收、行程关键句（如「政府派车」「过夜」）  
- [ ] 协作人 open_id 在 attendees（RSVP 可为 needs_action）
- [ ] 公司线下会：attendees 含 **resource** 会议室  
- [ ] 多日：Day1/Day2 **各自**回读  

### 7. 汇报口径（飞书卡片友好）

结论先行；每场给：

- 标题 · 日期时段 · 地点  
- 已邀谁（RSVP 若知）  
- 会议室名或「外埠无订公司会议室」  
- applink 或 calendar/event 可点链  
- **冲突提示**（有则必写；无则一句无）  
- 未做项（如未代请假）明确标「待你一句话」

## 多日出差特化

1. 一天一条 event；标题带 `Day1` / `Day2`  
2. Day1 若过夜：时段可延到晚宴结束；描述写清「当晚不回」；Day2 描述承接 Day1 要点  
3. 用户追加行程（如「政府派车→园区→县府→晚宴」）→ **整段写进描述**，必要时改 end_time 与 location  
4. 协作人已邀过 → 更新时默认不重发骚扰，除非用户要求 notify

## 反模式

| 禁止 | 正确 |
|------|------|
| 只建标题无描述 | MODE+BRO+P2 描述 |
| 线下楼内会不订房 | room-find → omm_ |
| 把车位/改装车当会议室 | 过滤后再选 |
| 编造 ou_ / omm_ | contact / room-find |
| 未回读就报「已约好」 | +get / attendees list |
| 心算 Unix 时间戳 | `date -d` |
| 把多日挤进一条又改不清 | 分 Day 事件 |

## 与其它 skill / 规则

- `lark-calendar`：原子命令与 schema  
- `ai-collab-method`：O1/O2/P2/Done 四检思想映射到日程描述  
- 全局 **R22** · 管理 **LR05**：会议室  
- 新建交付文档仍走 **R21**（本 skill 默认不建文档）  
- 日程描述/会后待办若**派活或提醒协作人**：全局 **R23**（任务描述 + 编码，禁止只甩编码）；通道 alwaysActive `feishu-channel-rules`

## 样例边界

- 示例只展示字段结构，不保存生产 calendar ID、event ID、open_id、邮箱、真实姓名或本地私有底稿。
- 每次执行都从当前授权用户、实时通讯录和实时日历查询坐标，禁止复用历史案例 ID。

## 变更

| 版本 | 日期 | 说明 |
|------|------|------|
| 1.0.0 | 2026-07-28 | 初版：协作邀约与多日行程实战提炼 |
| 1.0.1 | 2026-07-29 | 挂钩全局 R23（派活/提醒描述+编码） |
| 1.0.2 | 2026-07-30 | L0 发布脱敏：删除真实姓名、open_id、邮箱、event ID、内部会议室和项目坐标 |
