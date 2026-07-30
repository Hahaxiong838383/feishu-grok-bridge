# H 平台五项需求收口交接（2026-07-30）

## 交接结论

- 当前发布版本：`v1.33.1`
- 全 Bot 行为契约：`2026-07-30.1`
- 本轮五项需求均已开发、双端部署并回填飞书 Base，当前统一为“已修复待验收 / 未验收”。
- 生产稳态：9/9 Bot 在线；active、waiting、queue、Delivery Outbox pending、Runner pending 均为 0。
- Kimi 真机模型调用因该用户订阅额度不足返回 403，川哥已明确要求本轮跳过；不得借用其他用户订阅绕过。

## 本轮范围

| 事项 | 结果 | 关键证据 |
|---|---|---|
| H-0027 Pi 本阶段能力 | 完成待验收 | 公平调度、恢复、RPC、SQLite、任务日志与主动送达链均已接线 |
| H-0031 Owner 自进化按钮卡 | 完成待验收 | 建议卡、详情卡均取得飞书 message ID；真实点击“接受建议”回调成功，仅生成提案，未自动应用 |
| H-0011 Base Intake Worker | 完成待验收 | 第二轮真实任务 H-0055 自动完成主表、审计、主动消息和送达回填 |
| H-0037 分层记忆 | 完成待验收 | 两用户独立保存、镜像回读、ai-memory 查询和同步删除均通过；Grok 真实 Runner 命中并主动送达 |
| H-0051 dev198 性能 Tab | 完成待验收 | 管理台提供运行指标入口，控制面与 Bridge 接口、页面和版本专项测试通过 |

最终 Base 审计记录 ID：`recvqOXhfA1wPF`。Base 仅是人类可编辑的需求与验收控制面，真实执行真源仍是 Bridge、SQLite、TaskSessionLog、Delivery Outbox、真实 Runner 与飞书 ACK。

## 验收证据

### 自动化测试

- 本地 Bridge：265/265
- dev198 Bridge：265/265
- 控制面：126/126
- 页面与版本专项：52/52

### 真机链路

- 公平调度：两只自有 Bot、8 个真实任务、全局容量 3，启动顺序严格为 `A/B/A/B/A/B/A/B`；双方都出现真实等待，8/8 均由 Bot 主动送达。
- Owner 自进化：验收只自动打开详情；真实“接受建议”动作由川哥点击，回调成功后生成提案，但没有应用生产变更。
- Base Intake：首轮发现 lark-cli 1.0.x 新建记录 ID 位于 `data.record.record_id_list[0]`，修复适配器后，第二轮完整自动闭环。
- 分层记忆：生命周期与认知类型分别保存；生命周期映射 ai-memory tier，认知类型进入用户私有 sidecar。
- 送达口径：只有真实 Runner 成功、飞书返回 message ID、Delivery Outbox/TaskSessionLog 进入正确终态，才算技术闭环。

## Claude 接手先做

1. 先读本文件、`docs/retrospectives/2026-07-30-h-five-p0-p1-lessons.md`、`docs/all-bot-behavior-contract.md` 和 `docs/pi-inspired-roadmap.md`。
2. 读取实时 Git、服务、版本、健康页和 Base 现状；历史数字只作交接证据，不作实时结论。
3. 不自动接受、应用或忽略 Owner 生产提案；验收入口最多自动打开详情。
4. 继续验收五项需求时，每个 Bot 必须走真实 Runner，并主动向绑定用户送达；缺权则发权限卡，授权后自动续跑。
5. Kimi 订阅恢复前，不继续消耗该通道，也不得借用其他用户订阅。
6. 编辑 Base 前重新读取字段、视图配置与全量记录；同一 Base 串行写入，写后回读主表和审计终态。

## 运行边界

- dev198 非交互 SSH 执行 Node 命令前显式设置：`PATH=/home/chuan/.local/node/bin:$PATH`。
- 版本号唯一真源：`control-plane/lib/version.mjs`。
- 全 Bot 行为契约唯一真源：`lib/bot-behavior-contract.mjs`。
- `.env` 使用 heredoc 或结构化脚本修改；禁止把字面量 `\n` 写入配置，修改后用 `sed -n l` 和健康端点双重回读。
- 运行态 `workspace/evolve/*`、备份、日志、数据库、凭据和用户数据均不得提交。

## 回滚点

| 范围 | 备份 | SHA-256 |
|---|---|---|
| 初始 dev198 | `.ops-backups/five-demand-predev-20260729T235900+0800.tar.gz` | `f6ffe109da8f88e014cd4c5fb35751e0b8f5c28625c9a3c17c10e20fe8a62a88` |
| 初始控制面 | `/srv/h-control/backups/five-demand-predev-20260729T235900+0800.tar.gz` | `947edefcb599273d5bd4d890b960ff3bf3a6d52e916df829c1ab614782ef2d71` |
| Owner 验收增量 | `evolve-card-acceptance-pre-20260730T101020+0800.tar.gz` | `124bae9ebd0aecdb0f8a8d269a423d51f2876a7d8d4c2b234811b3d04a125c36` |
| Base 审计修复增量 | `base-audit-proactive-pre-20260730T103446+0800.tar.gz` | `d745db54968ae50578721472d0019ad573458b5bf388d4695d4b1c544ca8b2f3` |
| 控制面版本增量 | `version-pre-20260730T104623+0800.tar.gz` | `77bc36a885d1cfc412931b40d4fb6433cde1193694ea8f5222222625c250e8d0` |

回滚前先核对实时服务、当前版本和用户任务状态；只回滚对应增量，不覆盖新的人工配置、用户数据或其他 Agent 后续改动。
