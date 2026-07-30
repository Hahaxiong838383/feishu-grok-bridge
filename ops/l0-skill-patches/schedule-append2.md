
### 会议室（仅线下 · 公司楼内会）

**出差外埠 / 政府接待 / 园区等**：**不订公司会议室**，`location.name` 写实地即可。
**公司楼内线下会**：必须订房，否则等于没安排场地。

```bash
# 优先 5 楼
lark-cli calendar +room-find --as user --floor F5 --min-capacity 2 \
  --slot "2026-08-05T14:00:00+08:00~2026-08-05T15:00:00+08:00"
# F5 无正式会议室再退 F2
lark-cli calendar +room-find --as user --floor F2 --min-capacity 2 \
  --slot "..."
```

**排除**（这些不是会议室，别当会场选）：名称含 `改装车` / `竞品车辆` / `P0003`，
或 capacity=1 的车位类。

**常见会场**（有空优先；**忙闲一律以 `+room-find` 实时结果为准，禁止硬编 `omm_` ID**）：

- F5：503 海森堡 / 504 普朗克 / 505 狄拉克 / 506 爱因斯坦
- F2：211 · 212 · 213 洽谈室 / 203 马斯洛 / 207 牛顿

会议室是 resource，与参会人并列写进 attendee-ids：

```bash
# 创建时一并写入
--attendee-ids "ou_<参会人>,ou_<参会人>,omm_<会议室>"
# 事后补订
lark-cli calendar +update --as user --add-attendee-ids "omm_<会议室>"
```

⚠️ 只把会议室名写在 `location` 里**不算订到房** —— 必须进 attendee-ids。

### 多日出差的落地样例（结构参考）

一次真实的两日行程是这样落的（人名与具体 ID 已略去，看结构即可）：

- 场景：异地融资落地 · 两天 · 邀一位协作人同行
- Day1 与 Day2 **各建一条 event**，标题分别带 `Day1` / `Day2`
- Day1 时段延到晚宴结束、描述写明「当晚不回」；Day2 描述承接 Day1 结论
- 复杂字段（location / 时段）用 `calendar events patch --data @./cal_patch_dayN.json`
  分两次改，底稿放**当前工作目录**下的相对路径（`@` 不接受绝对路径）
- 参会人变更单独用 `+update --add-attendee-ids`，不要和 patch 混在一次里

拿到 event key 后**只在本轮任务内复用**，不要写进长期记忆——日程会被人改动。
