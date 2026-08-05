# H 平台授权收件人提醒 v1.41.0 · CC 收口与部署交接

## 结论

本地已实现对话内一次性持久提醒：默认提醒本人；跨用户提醒必须命中控制面显式授权，且始终由创建任务的 Bot 发送。当前验收目标是“张雨琦的 Bot → 川哥”，禁止联系 Alex。

飞书实测已经证明：张雨琦 Bot 使用川哥的 `union_id` 发送时返回业务码 `230013`（Bot 对该用户不可用）。正式真机验收前，必须先发布张雨琦应用的新版本并把川哥加入可用范围；代码会把该错误按永久失败处理，不做三次无效重试。

## 关键机制

1. 每个启用租户在自己的隔离目录拥有一个 `0600` Unix Socket：`.h-s`。
2. 沙箱只获得 `H_SCHEDULE_SOCKET` 与共享只读 CLI 路径，不获得控制面 Token。
3. `h-reminder` Skill 要求模型调用 `h-schedule create/list/cancel`，禁止用 `sleep/nohup/&/at/crontab` 模拟。
4. 控制面用 `data/reminder-recipient-grants.json` 保存跨用户授权；未授权名称在创建时直接拒绝。
5. 本人使用创建者 `open_id`；授权跨用户使用目标 `union_id`，但发送客户端仍是创建者 Bot。
6. 调度器支持 `H_ONCE_REMINDER_UIDS` 灰度名单；未进名单的租户不注入网关，也不触发一次性任务。
7. 固定正文直接发卡，不唤起 LLM；稳定请求 UUID、最多三次临时失败重试、30 分钟迟到窗口、`message_id` 状态回写。
8. 飞书 `230013` 是永久阻断：状态直接写 `failed`，错误明确提示发布应用并扩大可用范围。
9. 无 `once-...` 回执却声称“已设置”，或用 shell 假定时，Bridge 自动纠偏。

## 授权数据

正式文件不进 Git，部署到 `/srv/h-control/data/reminder-recipient-grants.json`，权限 `0600 h-control:h-control`：

```json
{
  "version": 1,
  "grants": [
    {
      "senderUid": "u-9a037b10f7",
      "recipientUid": "rayman.chen",
      "aliases": ["川哥", "陈川", "Rayman"],
      "active": true
    }
  ]
}
```

## 灰度部署顺序

1. CC 精确提交功能文件，不包含既有四个排除目录。
2. 控制面先部署 `v1.41.0`，备份放 `/srv/h-control-backups/`；同步部署 `lib/schedule-contract.mjs` 和 `control-plane/lib/reminder-grants.mjs`。
3. 写入并回读授权文件，验证 `Alex` 创建返回 400 且记录数不变，`川哥` 创建得到 `recipient=user:rayman.chen`、`receiveIdType=union_id`。
4. dev198 只灰度张雨琦 UID：

```bash
H_ONCE_REMINDERS=1
H_ONCE_REMINDER_UIDS=u-9a037b10f7
```

5. 共享 `lib` 已变化，必须 Runner Worker → Bridge 双重启；owner Bot 不迁移，其他租户没有提醒网关。
6. 发布 L0 Skill `h-reminder`，三方 SHA 回读一致。
7. Mini 不参与这次业务验收，保持正式版本不动。

## 飞书侧唯一人工动作

在张雨琦 Bot 对应的飞书开放平台应用中：

1. 创建新版本；
2. 在版本的可用范围中加入“陈川Rayman”（验收后是否扩大到全员另行决策）；
3. 发布版本；
4. 发布完成后先重跑一次 `union_id` 直发探针，必须取得真实 `message_id`，再创建定时提醒。

## 真机验收

1. 张雨琦在她自己的 Bot 中发送：`3 分钟后提醒川哥检查 H 平台跨用户提醒是否正常`。
2. 创建回复必须包含 `once-...`、明确时间、`Asia/Shanghai`、解析后收件人“川哥”、`pending`。
3. 创建后、触发前重启 dev198 Bridge + Runner Worker。
4. 到点川哥只收到一张由“张雨琦yk的智能助手”发送的提醒卡；记录唯一 `message_id`。
5. 控制面状态为 `delivered`，`messageId` 与飞书回执一致。
6. 再创建一条提醒后取消，到点不得发送。
7. 负例：提醒 Alex 必须创建失败、记录数不变、Alex 消息数为 0。
8. 重复 tick 或重启不得产生第二个 `message_id`。

## 回滚

1. `H_ONCE_REMINDER_UIDS=` 或 `H_ONCE_REMINDERS=0` 熔断新能力，保留每日任务。
2. dev198 回退代码并双重启；删除本次新建的 socket/共享 CLI/Skill，仅删除 manifest 或备份证明为本次新增的文件。
3. 控制面回退站外备份；授权文件单独备份后移除。
4. 已送达记录不重放；未送达记录保留证据后按决策取消或重新上线。
5. 回读全平台行为契约唯一、所有 Bot 在线、队列/Outbox/活跃任务为 0。

## 本地验证

- 授权收件人/调度器/网关/防假定时专项：以最终测试日志为准。
- Mini A/B、全量测试：以最终收口日志为准。
- 所有控制面路由必须真起服务、真发请求；不接受只读源码断言作为验收。

## 禁止

- 不向 Alex 发送测试消息。
- 不把控制面 Token、用户凭据、提醒正文或授权文件写入 Git、部署元数据或公开日志。
- 不使用 `git add .`、`git reset --hard`、`git clean`。
- 飞书可用范围未发布前，不得把 `230013` 解释成代码成功或继续重复发送。
