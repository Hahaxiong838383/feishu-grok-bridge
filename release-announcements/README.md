# 上线公告清单

放在这里的文件决定「这次上线要不要主动告诉用户」。**文件存在与否就是开关**——
`ops/announce-release.mjs` 在部署验收后跑一次，查不到对应版本的清单就静默退出，一张卡都不发。

## 文件名 = 行为契约版本号

```
release-announcements/<BOT_BEHAVIOR_CONTRACT_VERSION>.json
```

例如 `2026-08-07.1.json`。触发信号选契约版本号而不是 commit：契约版本本来就是
「用户可感知的行为变了」的标记，改行为必须动它，改错别字不会动它。
拿 commit 当信号会把每次修 bug 都当成新功能推给用户。

## 格式

```json
{
  "contractVersion": "2026-08-07.1",
  "announcements": [
    {
      "announcementId": "release-20260807-example",
      "title": "不超过 40 字的标题",
      "purpose": "这个功能是什么，100 字以内",
      "expectedEffect": "用户能得到什么，120 字以内",
      "actionText": "去看看",
      "actionUrlEnv": "H_SOME_URL",
      "audience": { "uids": ["u-xxxxxxxxxx"], "perBot": false }
    }
  ]
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `contractVersion` | ✅ | 必须与文件名一致。防的是复制上一版清单改了文件名却忘改内容——那会把旧公告挂到新版本上重发一遍 |
| `announcementId` | ✅ | 全局唯一。同 id 同内容重复发布是幂等的；**同 id 异内容会 409**，属于要人来看的冲突，不会静默覆盖 |
| `title` / `purpose` / `expectedEffect` | ✅ | 人写的短文案。**绝不从 commit message 生成**——用户不该收到「fix(card): narrow failure card buttons」 |
| `audience` | ✅ | 必须显式声明。全量就写 `{}`，但那得是白纸黑字，不能靠"字段缺失时默认全量"滑过去 |
| `actionUrl` | ⬜ | 字面地址。**不得包含 `/share/base/form/`**——这类链接走 `actionUrlEnv` |
| `actionUrlEnv` | ⬜ | 环境变量名，发布时解析。与 `actionUrl` 互斥；声明了却解析为空会**报错**，不会悄悄发一张没按钮的卡 |
| `actionText` | ⬜ | 按钮文案，只在有地址时生效 |

## 受众语义

- `uids` 留空 = 全部 active 用户；写了就是白名单
- `perBot: true` = 每个 Bot 一张
- `perBot: false` = **按 person 跨站点去重**，同一人名下多个 Bot 只有最近活跃的那个收到

⚠️ 写 `perBot: false` 前先想清楚目标用户名下有几个 Bot。曾经有一份灰度配置写了
`perBot: false` 却要求「两个 Bot 各收一张」，而那两个 Bot 同属一个 person——
配置和它自己的验收标准不可能同时成立。

## Fail closed

| 情况 | 行为 |
|---|---|
| 没有对应版本的清单 | 静默退 0，零发送（**默认沉默，不是默认发**） |
| 清单 JSON 坏了 / 字段不合法 | 退 2，**部署红灯**。坏清单静默跳过 = 这次上线的公告永远丢了 |
| 线上契约版本 ≠ 仓库里的 | 退 2。部署没生效就发公告，等于告诉用户一个他还用不上的功能 |
| 有清单但控制面凭据缺失 | 退 2。凭据只在**确实要发**时才要求 |
| 同 id 同内容重复触发 | 幂等，零重复发送 |

## 投递

发布之后的事全部复用既有链路，本机制不碰：控制面按站点出 pending → 执行站点领取 →
Delivery Outbox + 稳定 UUID 送达 → ACK。已 ACK 的收件人不会重复收到。

熔断：两站 `H_RELEASE_ANNOUNCEMENTS=0`。
