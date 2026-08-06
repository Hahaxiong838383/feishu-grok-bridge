# H-0076 对话式 Skill 创建与更新 v1.42.0 · 收口交接

## 结论

本地已实现租户 Bot 内的 Skill 创建入口与主动发现链路。首期只写用户个人层 L2；平台层和部门层只能直接使用，或复制到个人层后更新。任何创建、更新、复制优化和回滚都必须经过用户本人确认，未确认时不会修改 Skills Store 或执行站点文件。

当前状态仅为本地收口，尚未提交、推送、部署或真机验收。

## 产品规则

1. 自动分析窗口为最近 7 天，只统计 `task_end.ok=true` 的成功任务。
2. 同类成功任务达到 3 次才主动提示；用户主动发送 `/skill` 或“创建 Skill”可随时分析。
3. 同一任务模式最多 7 天主动提示一次。
4. 建议类型只有：创建个人 Skill、更新个人 Skill、复制共享 Skill 到个人层后更新、直接使用共享 Skill。
5. 所有持久修改必须点击确认卡；建议绑定生成者 `open_id`，其他人点击会被拒绝。
6. 群聊命令面板触发时，建议卡只发送到操作者与 Bot 的单聊，避免在群内暴露个人任务样本和配置操作。

## 执行链路

1. `lib/skill-proposal-engine.mjs` 从租户私有 `traces/` 读取成功任务，脱敏后聚类，并与本人可见的 L0/L1/L2 Skill 匹配。
2. `lib/skill-action-gateway.mjs` 将建议保存到租户私有目录，状态文件权限为 `0600`，并执行发起人、过期、幂等和冷却检查。
3. 用户确认后，Bridge 调用控制面 `/internal/skill-action`；控制面强制目标层为 `user:<uid>`，执行安全扫描与 `expectedSha` 并发门。
4. 更新前由 `control-plane/lib/skill-revisions-store.mjs` 保存旧正文，最多保留 10 个版本。
5. `lib/skills-sync.mjs` 把 L2 写入 `<userRoot>/.grok/skills/<name>/SKILL.md`，回报 `installedSha`；Bridge 只有在控制面 SHA 与执行站点 SHA 一致时才反馈“已生效”。
6. 用户后台 Skills Tab 可查看正文、编辑、查看版本和回滚；编辑保留原 `summaryZh`，来源显示“Bot 创建 / Bot 复制优化 / 后台编辑 / 版本恢复”。

## 三引擎一致性证据

- Grok 原生读取沙箱内 `/home/agent/.grok/skills`。
- Kimi Runner 每次显式传入 `/home/agent/.grok/skills`、`/org/skills`、`/shared/skills` 三个 `--skills-dir`。
- OMP 的托管 overlay 同样声明上述三层目录。
- 因此无需新增第二套 Skill Resolver；同一份控制面记录和同一份 L2 落盘即可供 Grok、Kimi、OMP 消费。专项测试会真写 L2 文件并核对 Kimi 参数和 OMP overlay。

## 灰度开关

```text
H_SKILL_PROPOSALS=1
H_SKILL_PROPOSAL_UIDS=<测试 UID，逗号分隔>
H_SKILL_REPEAT_DAYS=7
H_SKILL_REPEAT_MIN=3
H_SKILL_SUGGEST_COOLDOWN_DAYS=7
```

首轮部署只允许测试 Bot UID 进入 `H_SKILL_PROPOSAL_UIDS`。owner Bot 行为不变。

## 部署顺序

1. 精确提交本功能文件，排除既有运行态目录。
2. 先部署控制面 `v1.42.0`，真起隔离实例验证 `/internal/skill-action`、`/api/skill-revisions`、回滚和跨租户 403。
3. 再部署目标执行站点。共享 `lib`、Bridge 和 Runner 相关能力有变化，按站点规范完成必要重启。
4. 回读所有 Bot 的 `behaviorContractVersion`；未灰度 Bot 不应出现 Skill 主动建议。
5. 只用测试 Bot 做真机创建、更新、取消、他人点击拒绝和后台同步验收。

## 真机验收

1. 测试 Bot 连续完成 3 次相似任务，第三次完成后收到一张 Skill 建议卡；7 天内同模式不重复主动提示。
2. 主动发送“创建 Skill”，立即得到建议卡，卡片包含判断类型、依据和正文或变更预览。
3. 不点击确认时，后台 Skills 数量和执行站点目录均不变化。
4. 点击确认后，后台立即出现个人 Skill；同步完成后 Bot 反馈“已生效”，控制面 `sha256=installedSha`。
5. 在后台编辑正文后再次触发旧建议，必须返回陈旧冲突，不得覆盖新内容；简介保持不变。
6. 共享 Skill 只能直接使用或复制到个人层，不能修改共享原件；共享源在确认前变化时旧建议返回 409。
7. 由另一位用户点击确认卡，必须立即提示“只有生成这条建议的用户本人可以确认”，且零写入。
8. Grok、Kimi、OMP 各跑一次能命中新建 Skill 的真实任务，证明三引擎消费一致。

## 后续边界

H-0076 稳定后，复用同一 Action Gateway 协议扩展文件写入、外部 API 和数据库修改等高风险动作。首期不把这些动作混入本次 Skill 上线。
