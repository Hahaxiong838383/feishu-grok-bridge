
---

## 以下为与 owner 侧对齐补齐的部分（2026-07-30）

> 背景：owner Bot（沙箱外）与登记用户 Bot（沙箱内）跑同一个"代约日程"任务效果差别很大，
> 排查发现本 skill 的共享版比 owner 私有版少了一半内容（时间换算、patch 用法、邀人规则、
> 回读清单、汇报口径、多日行程、反模式全缺）。**沙箱内外能力必须一致**——差异只允许存在于
> 凭据、沙箱边界与隐私，不允许存在于"会不会做这件事"。以下要点已脱敏（去掉了具体人名、
> 会议室楼层与业务案例），对所有用户通用。

### 身份与不可编造

- **写操作一律 `--as user`**（日程要写进用户自己的主日历；用 bot 身份写会落在别处或被拒）。
- **`ou_` / `omm_` 一律不许编造或凭记忆写**：人先 `contact +search-user --as user --query "<姓名>"`，
  会议室先 `calendar +room-find --as user`。查不到就问用户，别猜一个格式对的假 ID。

### 时间：禁止心算

`calendar events patch` 的 `start_time` / `end_time` 是 **Unix 秒的字符串**，还要带
`timezone`。**任何时间戳换算都用系统命令，不许心算**：

```bash
date -d "2026-08-05 09:00:00 +08:00" +%s
date -d "2026-08-05 21:00:00 +08:00" +%s
```

`+create` / `+update` 用 ISO 带偏移即可：`2026-08-05T09:00:00+08:00`。

### 改不了 location 时走 patch

`+update` 这个 shortcut 改不了 location。需要改地点或做复杂字段更新时：

```bash
lark-cli schema calendar.events.patch          # 先看字段
lark-cli calendar events patch --as user \
  --calendar-id "<CAL_ID>" --event-id "<EVENT_ID>" \
  --data @./cal_patch.json                     # ⚠️ @ 只认当前目录内的相对路径
```

`--data` 常用字段：`summary` / `description` / `location: {name}` /
`start_time` + `end_time`（Unix 秒字符串）+ `timezone: "Asia/Shanghai"`。

### 标题与描述

- **`summary` 只写主题**，别塞一长串时间地点人名（地点进 `location`，人进 `attendees`）。
- **`description` 必须人话且可验收**，最少含：MODE + 线下/线上、B/R/O1/O2、
  P2（主责·协作 / 时段 / 步骤或行程 / 交付物 / 验收 / 风险含已知冲突）、一句小检。
  模板与示例见 [references/description-bro-p2.md](references/description-bro-p2.md)。
- 只建标题不写描述 = 没交代清楚，等于没做完。

### 邀人规则

| 场景 | 做法 |
|------|------|
| 用户点名邀某人 | create 时写入其 `ou_`，或 `--add-attendee-ids` 追加；`need_notification` 默认开 |
| 该人已在名单 | 不重复邀，汇报里写明「已在参会人，未重邀」 |
| 只改行程不改人 | 只 patch 描述 / 时段 / 地点，不动 attendees |
| 线下要会议室 | 会议室是 resource（`omm_`），与参会人 `ou_` **并列**写入 attendee-ids |
| 已邀过的人后续更新 | 默认不重发通知骚扰，除非用户明确要求 notify |

### 写后必须回读（无证据不报完成）

```bash
lark-cli calendar +get --as user --calendar-id "<CAL_ID>" --event-id "<EVENT_ID>"
# 参会人单独确认
lark-cli calendar event.attendees list --as user \
  --params '{"calendar_id":"<CAL_ID>","event_id":"<EVENT_ID>"}'
```

逐条核对：

- [ ] `summary` / 起止时间 / `location` 与用户最新一次口述一致
- [ ] `description` 含 O1、P2 验收、以及行程里的关键约束句（如「当晚不回」）
- [ ] 协作人 `ou_` 确实在 attendees 里（RSVP 是 `needs_action` 属正常）
- [ ] 线下楼内会：attendees 里含 **resource** 会议室
- [ ] 多日行程：**每一天各自回读**，不要只查 Day1

**回读不过就不许说「已约好」**，先修。

### 汇报口径

结论先行，每场给全这几项：

- 标题 · 日期时段 · 地点
- 已邀谁（知道 RSVP 就带上）
- 会议室名，或如实写「未订到公司会议室 / 外埠不订」
- 可点开的日程链接
- **冲突提示**：有冲突必写；确认无冲突也写一句「无冲突」
- 未做的事（例如没代请假）明确标出来，写成「待你一句话」

### 多日行程

1. **一天一条日程**，标题带 `Day1` / `Day2`，不要把多天挤进一条。
2. Day1 若过夜：时段延到当晚议程结束，描述写清「当晚不回」；Day2 描述要承接 Day1 结论。
3. 用户口述的行程（接站→现场→会谈→晚宴）**整段写进描述**，必要时同步改 `end_time` 与 `location`。

### 反模式

| 禁止 | 正确 |
|------|------|
| 只建标题无描述 | MODE + BRO + P2 描述 |
| 线下楼内会不订会议室 | `+room-find` → 拿 `omm_` 写进 attendee-ids |
| 把车位/储物间/改装车当会议室 | 过滤掉非会议空间再选 |
| 编造 `ou_` / `omm_` | `contact +search-user` / `+room-find` |
| 未回读就报「已约好」 | `+get` / `event.attendees list` |
| 心算 Unix 时间戳 | `date -d "…" +%s` |
| 多日挤进一条日程 | 分 Day 建多条 |
| 会议室只写在 location | resource 必须进 attendee-ids |

### 相关

- `lark-calendar`：日历原子命令与 schema（不确定参数先 `lark-cli schema <method>`）
- `lark-shared`：身份切换（`--as user|bot`）、权限不足的处理
- `agent-method` §6.1：写后回读拿证据的通用要求
- 若日程/会后待办要给协作人派活：任务描述要写清做什么，不要只甩一个编码
