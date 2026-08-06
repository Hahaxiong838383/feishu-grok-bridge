# H 平台反馈入口与新功能公告 v1.43.0 · CC 收口部署交接

## 结论

本地已完成两项用户可见能力，尚未提交、部署或真机验收：

1. Bot 任务成功/失败终态卡新增“💬 我要吐槽”，直接打开指定飞书 Base 表单。
2. H 平台新功能可由控制面发布结构化短公告，并由各执行站点可靠送达到用户 Bot。

两项能力均不调用 H 引擎，不注入会话历史，不消耗模型 Token。行为契约已升至 `2026-08-06.1`，控制面版本已升至 `v1.43.0`。

## 功能边界

### 我要吐槽

- 仅出现在任务成功和失败终态卡。
- 完成卡按钮按每行最多 3 个拆成两行，避免按钮拥挤。
- 反馈按钮只使用 `open_url`，不会触发卡片 callback、Runner 或模型任务。
- `H_FEEDBACK_FORM_URL` 只接受 `https://futurus.feishu.cn/share/base/form/` 下的地址。
- 地址缺失或非法时隐藏按钮，禁止退化成模型命令。
- 表单地址只写生产环境变量，不写 Git、部署元数据或日志。

### 新功能上线卡

- 控制面持久化公告，`announcementId` 发布后不可用不同内容覆写。
- 默认按 `personId` 跨站点去重，同一人多个 Bot 只选最近活跃的一个；显式 `perBot=true` 才逐 Bot 发送。
- 支持按 UID、引擎和执行站点灰度。
- 执行站点只领取 `executionSite` 属于本站点的目标。
- Delivery Outbox 使用稳定 UUID 发送；发送失败退避重试，重启后恢复。
- 飞书已送达但控制面 ACK 失败时，下轮只补 ACK，不重复发卡。
- 公告正文固定为“功能 + 预期效果”两项短文本，不调用任何模型。

## 控制面接口

- `POST /internal/release-announcements/publish`
- `GET /internal/release-announcements/pending?site=<executionSite>`
- `POST /internal/release-announcements/ack`

三条路由均受内部 Bearer 鉴权保护，并有真启动控制面、真 HTTP 请求的行为测试。

## 配置

执行站点：

```dotenv
H_FEEDBACK_FORM_URL=<生产飞书 Base 表单地址>
H_RELEASE_ANNOUNCEMENTS=1
H_RELEASE_ANNOUNCEMENT_INTERVAL_MS=60000
```

熔断时设置：

```dotenv
H_RELEASE_ANNOUNCEMENTS=0
```

## 公告发布

公告文件示例：

```json
{
  "announcementId": "release-20260806-feedback-entry",
  "title": "我要吐槽",
  "purpose": "任务结果卡新增问题反馈入口",
  "expectedEffect": "遇到问题时可直接打开反馈表单",
  "actionText": "去反馈",
  "actionUrl": "<生产飞书 Base 表单地址>",
  "audience": {
    "uids": ["<灰度 UID>"],
    "perBot": false
  },
  "behaviorContractVersion": "2026-08-06.1"
}
```

发布命令必须显式确认：

```bash
node ops/publish-release-announcement.mjs \
  --file /tmp/h-release-announcement.json \
  --confirm-publish
```

工具从 `H_CONTROL_URL`、`H_CONTROL_TOKEN` 读取控制面配置，不输出 Token。没有 `--confirm-publish` 时必须在发出 HTTP 请求前退出。

## 部署顺序

1. CC 精确提交本交接列出的文件，禁止 `git add .`。
2. 先部署控制面 `v1.43.0`，站外备份放 `/srv/h-control-backups/`。
3. 在控制面隔离实例真打三条内部路由，确认发布、按站点领取、ACK 闭环。
4. dev198 与 Mini 必须部署同一 Commit、同一 `2026-08-06.1` 行为契约。
5. 共享 `lib` 已变化，两站均按各自规范重启 Runner Worker 与 Bridge；Mini 走完整 B2 升级链，禁止覆盖活动 VM 元数据伪装版本。
6. 两站写入并回读 `H_FEEDBACK_FORM_URL`，真实地址不进入 Git。
7. 首轮只灰度 AI 专家与一个 dev198 测试 Bot；真机通过后再扩大范围。

## 真机验收

### 反馈入口

1. 灰度 Bot 完成一条正常任务，终态卡出现“我要吐槽”。
2. 点击后直接进入指定飞书表单，不发送新消息、不出现 Runner 任务、不新增 H 引擎会话。
3. 人工制造一条失败终态，失败卡同样出现入口并可打开。
4. 临时配置非法地址，按钮必须隐藏，日志不得出现完整地址或凭据。

### 新功能公告

1. 发布首张“我要吐槽上线”灰度公告。
2. AI 专家与 dev198 测试 Bot 各取得一张真实卡片和真实 `message_id`。
3. 控制面 delivery 状态为 ACK，Delivery Outbox 为已送达。
4. 重启 Bridge 后重复轮询，不得产生第二个 `message_id`。
5. 同一人若有跨站点多个 Bot，默认只能最近活跃的一个 Bot 收到；`perBot=true` 负例再证明逐 Bot 语义。
6. trace、Runner Worker、H 引擎会话计数在公告发送前后不增加。

## 本地验证要求

- 反馈 URL 正例、非法域名、非 HTTPS、非表单路径。
- 公告控制面存储、同 ID 异内容冲突、跨站点 person 去重、perBot 灰度。
- 控制面真路由鉴权、发布、领取、ACK。
- Outbox 稳定 UUID、发送失败不假 ACK、控制面 ACK 失败只补 ACK。
- 发布 CLI 未确认零网络写入，确认后真 HTTP 发布且 Token 零输出。
- `npm run test:runtime`、`npm run test:mini-ab`、`npm test` 和逐文件 `node --check` 全绿。

## 禁止

- 未完成灰度真机验收前，不得全量发布公告。
- 不把表单真实地址、控制面 Token、用户标识清单或飞书凭据写进 Git。
- 不把“接口 200”当作用户已收到；必须以真实卡片、`message_id`、Outbox 与控制面 ACK 四方证据闭环。
- 不触碰 owner Bot 迁移边界、dev198 用户数据、Mini 历史回滚包与四个排除目录。
