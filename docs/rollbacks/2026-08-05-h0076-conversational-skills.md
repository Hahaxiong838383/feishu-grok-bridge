# H-0076 对话式 Skill 能力回滚记录

## 熔断优先

1. 设置 `H_SKILL_PROPOSALS=0`，停止自动分析、主动建议和 `/skill` 创建入口。
2. 如只需缩小范围，保留总开关并把 `H_SKILL_PROPOSAL_UIDS` 收窄到测试 UID。
3. 熔断不删除已创建的个人 Skill、版本历史或建议审计文件。

## 代码回滚

1. 控制面回退到部署前站外备份，确认 `/healthz`、登录、Skills Tab 和原有手动安装链恢复。
2. 执行站点回退 Bridge 与共享库；按站点要求重启 Bridge 和 Runner Worker，回读所有 Bot 行为契约一致。
3. 不删除租户 `.grok/skills` 中已存在的个人内容；只有能由 manifest、控制面记录和部署前备份三方证明为本次测试新建的 Skill，才可在用户确认后单独移除。
4. `skill-revisions/`、`.h-skill-actions/` 与建议冷却状态保留审计，不自动清理。

## 回滚验收

- 测试 Bot 发送“创建 Skill”不再触发平台建议卡，普通任务链不受影响。
- 控制面原有 Skills 查看、手动创建、复制和移除功能正常。
- owner Bot、未灰度租户和已有 L0/L1/L2 Skill 内容不变。
- 队列、活跃任务、Delivery Outbox、Runner Worker 与所有 App 连接状态正常。

## 禁止

- 禁止用 `git reset --hard` 或 `git clean` 处理运行态目录。
- 禁止为“回滚干净”批量删除用户 Skill 或版本历史。
- 禁止把提案正文、用户任务样本、Token、用户标识或控制面凭据写入 Git 和公开日志。
