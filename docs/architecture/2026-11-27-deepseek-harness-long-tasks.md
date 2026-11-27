# H 平台长任务：DeepSeek Harness 源码对照与接入建议

2026-11-27；设计评估，不是已部署功能。对照 H 仓 `8b24be2`、执行站点的 Grok 1.0.92，以及 [DeepSeek Harness 源码快照](https://github.com/deepseek-ai/deepseek-harness/tree/4b399c39a6d1479cd84ca591b4d7c88e24d38a96)。以下判断不依赖对 Grok 产品路线的猜测。

## 决策

先让 H 自己拥有任务计划、可核验的阶段产物和接续权；保留现有 Grok Runner 与租户订阅。不要为了解决一次任务的 15 分钟上限，把模型、执行框架、数据存储、计费方式同时替换。可选第二条线：隔离验证 DSH 引擎，使用同一阶段接口和同一组验收任务。第一条线不依赖第二条成功。

## 从失败现场反推需求

- 首轮并非挂起：08:05 新会话启动，15 分钟内有 28 次首 token 事件，48 次工具启动、44 次成功、1 次明确错误。剩余启动没有对应完成记录，不能据此判断外部动作没有发生。收尾前在等后台命令结果，08:20 触发硬时限。不能仅凭这些事件断言原任务交付物已正确或马上就能完成。
- 后续是另一种问题：恢复同一会话时停在启动阶段，没有继续推进业务步骤。扩大单轮超时会让这种失败更慢；盲目开新会话重跑则可能重复写入。
- 首次任务的飞书 ACK 和日志终态为成功，交付摘要却是“自动续跑仍未收尾”。**工具有动作、模型有输出、消息已送达、任务达标是四个不同的事实。**

## 上游代码里实际有什么

| 机制与源码（均固定到本次提交） | 能借什么 | 到哪里为止 |
| --- | --- | --- |
| [PlanMode](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/plan/plan-mode/src/index.ts)、[todo_write](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/todo/tool-todo/src/index.ts) | 计划可审核，任务清单以会话事件重建，用户能看到进度。 | plan 模式不是安全边界；todo 是整表替换，最后一次写入生效。勾选“完成”不能证明产物存在，不适合直接当 H 的跨进程工作队列。 |
| [Agent loop](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/core/agent-loop/src/agent.ts)、[Goal round driver](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/goal/goal-round-driver/src/index.ts) | turn 内有 step；续轮绑定目标 ID、版本、轮次，要求 agent 空闲、无竞争消息，重新检查状态，有轮次上限。可防旧计划在用户改口后继续执行。 | driver 是同一会话续轮。目标的持久状态与本进程是否获准自动驱动分离；不是自动修复损坏的 Grok 会话。 |
| [检查点策略](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/session/session-checkpoint-policy/src/index.ts)、[中断尾部修复](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/core/session/src/repair.ts) | 在其覆盖的模型请求和顶层工具执行前等待会话日志持久化；失败则不放行。恢复时区分“没有启动记录”和“已启动，结果未知”。 | 不是每一个嵌套工具都独立落盘，更不是外部系统的事务。发消息、改表格后断电，日志不能替对端回答“写了没有”。H 也只能在自己真正控制的调用边界作保证。 |
| [Workflow 事件](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/workflow/workflow/src/index.ts)、[PTC 执行器](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/workflow/workflow-ptc/src/runtime.ts)、[jobs-local](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/jobs/jobs-local/src/index.ts) | 子任务可限并发、约束结构化结果，区分单项失败和基础设施故障。适合分批读取互不依赖的资料。 | `phase(title)` 是观察事件，不是可重启的业务断点；有结构化输出要求的子任务可以返回空结果，父任务要逐项查验。默认 local job 状态和输出环在进程内；不要用它替换 H 的持久后台任务。 |
| [上下文压缩](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/compaction/compaction-basic/src/index.ts)、[交付物声明](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/deliverables/tool-present/src/index.ts) | 在步骤边界判断上下文压力；交付时明确文件引用，经文件服务核实，而非只输出文本路径。 | 摘要有损；文件存在不等于内容正确。摘要可导航，不能取代行数、校验和、远端回读等证据。 |

## 不更换引擎的首期设计

1. **接单与动态拆段。** `lib/task-budget.mjs` 的评分保留，决定初始预算，不再独自决定任务的命运。多输入、多次外部写入、要求批量核对或明确多交付物，先生成少量可验收阶段；短问答保持直达。低估时，在软时限或批次边界根据剩余清单、已验证产物和当前操作升级成阶段任务。保留硬时限、总轮次和租户成本上限；不能靠重复产生日志无限续命。
2. **H 保存阶段事实。** 扩展 `lib/task-session-log.mjs` 的版本化事件及 reducer，复用现有事件存储与 `lib/recovery-planner.mjs`。阶段记录最少含租户作用域、taskId、planRevision、stageId、attempt、输入引用、完成条件、产物引用、未决操作和下一步。只有执行面验证通过且落盘后才跳过该阶段；失败回执和模型生成的摘要不能推进进度。绑定当前租约或栅栏版本，拒绝旧 Worker 迟到的完成事件。
3. **不要让 Grok 会话成为唯一的恢复依据。** 恢复时向同租户新会话只交接目标、已验证阶段与证据引用、待办及禁止重复的动作，不搬整个上下文、不混入其他租户资料。能继续的后台作业先查其原有任务标识；若进程已死就从阶段边界恢复，不承诺在任意 shell 命令中间恢复。
4. **控制真实副作用。** 对平台代理的写操作，在调用前持久记录稳定操作键；对端支持幂等就复用同一键，对端可查就按业务唯一键核对；无键又无法核对则停在“结果待确认”。对 Grok 自行调用、H 只能事后旁观的 Bash/MCP/飞书工具，不承诺不重放。首期只自动恢复只读步骤和可验证的托管写入，其他步骤显式交人确认。
5. **改交付契约。** `lib/grok-runner.mjs` 的 `resumeContinue` 不应将未收尾片段作为普通成功文本返回。给 `lib/runner-adapter.mjs`、RPC、Bridge、Outbox 和终态归并贯穿结构化结果，例如 `completed / partial / blocked / failed`；另设 delivery 状态。保留“部分成果已送达”，不能让其 ACK 自动完成任务。分类用结构字段，不靠搜索中文后缀。同步处理定时、主动、私聊及重启补送路径。
6. **最后优化重试。** 区分恢复启动、模型推理、工具执行、等待后台结果、等用户授权。先按新鲜工具完成、回读产物或后台状态判断是否有业务进展；超时正在跑的步骤尽量保存断点。恢复卡死时，只有在能安全接续阶段的前提下才换会话；没有安全断点则标明阻塞。没有 stdout、单次无 token 或转入后台都不是挂死证据。

**例：文档与表格核对。** A 枚举输入并保存文档版本和记录 ID；B 分批读取、记录失败项与已验证批次；C 生成草稿和变更清单，核对覆盖率；D 如获授权，按稳定操作键逐批写入并回读；E 交付产物和未解决项。B 中断只补缺失批次；D 外部已写而本地未记账，先读目标，不再写一次。用户中途改范围时递增计划版本，不把旧计划产物静默计为新范围已完成。

## 真正接 DSH 引擎的边界

- [SDK client](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/sdk/client/src/api.ts) 可通过 stdio 子进程驱动会话；如果引入，放在执行面新增可选适配器，沿用 H 的租户身份、bwrap、公平调度和 Outbox，而不是启动共享 Web 控制台替代 Bridge。进程结束按 taskId 清理，不按二进制名批量杀。
- [CLI 引擎约束](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/apps/cli/package.json)是 Node `^24.22.3 || >=26.13.1`；现场 dev198 平台 Node 为 `22.17.0`。PoC 如需整套运行时，使用专属 Node 与隔离目录，不能就地升级生产 Node。[官方安全说明](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/SAFETY.md)将它定位为未完成安全审计的开发者预览。
- [通用 ACP 子代理](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/subagent/subagent-acp/src/index.ts)允许配置外部命令；这不证明当前 Grok CLI 对外提供兼容服务，也不证明 Grok 租户订阅能授权 DeepSeek API。后端、权限、计费需要分别实测。不开启自动批准、不接触生产凭据，不因“都是 agent”就转用另一个模型。
- 上线前先比较“原 Grok”“Grok + H 阶段接续”“DSH + 同一 H 阶段接续”。模型不同时分别记录模型、价格/用量及工具权限，不把模型差异算作框架收益。监测真实交付率、半成品误报、重复写入、恢复后重复工作量、单任务总耗时/用量及其他租户排队时长。

## 实验、灰度与退出条件

| 注入或操作 | 必须看到 | 不算通过 |
| --- | --- | --- |
| 输入 3 批固定样本，第二批开始后停止 Worker，换新会话 | 第一批不重做，余项无缺漏，与不中断基线逐项一致 | 仅成功创建新会话 |
| 写入成功但在回执落盘前停止，另测对端不可查 | 可查时复用同一效果，不可查进入待确认；对端写入数可独立统计 | 只看本地调用数或模型自述 |
| 注入存储失败、已取消或过期计划、旧租约迟到回包 | 可控写操作未发出；旧版本不能推进状态 | 只看返回错误 |
| 未完成文本已送达，或全部产物完成但发送失败 | 前者为部分交付；后者只补发，不重算 | 两者都记 completed 或从头跑 |
| 两租户并行、普通短任务插入、修改计划或取消 | 无跨租户读取、无重复写，短任务未被长任务无限占位，取消后不自启 | 全站队列最终清空 |

建议顺序：脱敏离线复现和只读观察 → 单个测试 Bot、仅只读阶段 → 可查验托管写入 → 单独评估 DSH 引擎。阶段超时阈值用实测分布校准，不设“听到 stdout 就续命”的固定规则。开关按租户；关闭后不接新阶段任务，对在途任务排空或冻结待核对，保留日志与产物，不将未知写操作自动转回旧 Runner 从头执行。

**本次验证边界：** 在本机直接执行上游检查点插件的真实 `apply()`，存储、下游与注册器使用桩：正常先落盘后执行、工具落盘拒绝不执行、已取消不执行、模型请求落盘拒绝不派发、嵌套调用不重复走顶层闸门，5 项通过。阅读了上游 [SIGKILL 实验](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/session/session-checkpoint-policy/tests/crash-recovery.e2e.ts)，未将其计作本机已跑。H 侧 4 个现有专项 17 项通过；另以真实 adapter + 桩 Runner 复现“未收尾文本被记 completed”。dev198 只读核对到 Grok 帮助中有 streaming-json 和 streaming-messages-json；它们是否提供稳定阶段字段、是否泄露租户正文，须先在测试沙箱验证，不直接改生产输出协议。没有安装整套 DSH，没有调用 DeepSeek 模型、接入真实租户或修改线上服务。
