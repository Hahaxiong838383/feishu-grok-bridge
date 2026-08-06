# H 平台反馈入口与新功能公告回滚记录

## 优先熔断

1. 设置 `H_RELEASE_ANNOUNCEMENTS=0`，停止领取和发送新公告；已 ACK 的公告不得重放。
2. 清空或移除 `H_FEEDBACK_FORM_URL`，终态卡自动隐藏“我要吐槽”，不会退化成 callback 或模型命令。
3. 熔断只停止新动作，不删除控制面公告、ACK、Delivery Outbox 或用户历史证据。

## 代码回滚

1. 控制面回退到部署前的站外备份，确认 `/healthz`、登录和原有内部路由正常。
2. dev198 与 Mini 回退到同一旧 Commit、同一旧行为契约；共享 `lib` 回退后必须按站点规范重启 Runner Worker 与 Bridge。
3. Mini 必须使用既有 B2 回滚/重割接流程，禁止直接覆盖活动 VM、手改 `.deploy-meta.json` 或在部署根留下备份文件。
4. 控制面 `data/release-announcements.json` 先做站外备份再保留；除非有明确数据处置决定，不自动删除。

## 回滚验收

- 新任务成功/失败终态卡不再显示“我要吐槽”，其余配置、新会话、记忆、任务历史和 Skill 按钮正常。
- 两站 `releaseAnnouncements.enabled=false` 或无该字段，且没有新增公告发送任务。
- 已送达公告不重复，未送达公告保留证据且不会继续发送。
- 所有 App 在线，行为契约单一，队列、活跃任务、Outbox 待重试和 Runner Worker 状态正常。
- 控制面公告文件、飞书表单地址、Token 和用户信息未进入 Git、日志或部署元数据。

## 禁止

- 禁止通过删除整个 Delivery Outbox 或公告文件制造“已回滚”的假象。
- 禁止用 `git reset --hard`、`git clean` 或部署目录内备份处理运行态。
- 禁止把熔断后的按钮消失误报为数据丢失；控制面持久记录应继续保留审计。
