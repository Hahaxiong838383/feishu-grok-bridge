# 全 Bot 运行机制契约

版本由 `lib/bot-behavior-contract.mjs` 的 `BOT_BEHAVIOR_CONTRACT_VERSION` 唯一定义。
`/health`、`/healthz` 与 `/ready` 的顶层和每个 App 都必须返回同一版本；版本不一致即
视为部分实例未生效，不能宣称全用户发布完成。

## 必须统一的平台层

- `short/full` 任务分类与 debounce 附件合并
- 会话队列、自行转后台纠偏、私聊 120 秒后台移交
- 同一私聊有新任务且全局并发未满时，当前任务立即转后台，新任务直接开始
- 最终完成卡、失败卡、权限申请卡与授权后自动续跑
- lark-cli 用户授权必须由当前 Bot 生成 `accounts.* /oauth/v1/device/verify` 直授权卡；旧
  `open.* /page/cli` 通用页必须拒绝，禁止让用户选择已有 Bot 或创建新 Bot
- owner 与注册用户共用同一授权 Broker；注册用户写入各自隔离 HOME，owner 复用当前
  运行账号下已绑定 owner App 的 lark-cli HOME，禁止再创建一套漂移配置
- 文档、知识库、日历、任务、多维表格、通讯录、消息、邮箱、会议等权限缺口必须进入同一
  卡片链路：优先使用错误中的精确 scope，其次识别业务域，无法识别时仅申请飞书官方推荐
  的自动审批权限；授权完成后自动续跑原任务，不要求用户重发
- 同一授权流被多个并发任务复用时，每个等待任务都必须收到授权完成回调；授权过期后必须
  立即释放通知去重键，下一次检测可以生成新卡，禁止被 30 分钟去重窗口误伤
- TaskSessionLog 事件顺序、记忆捕获/镜像触发、错误脱敏

这些能力只能在 Bridge、共享 Runner 接口或 `lib/` 共享模块实现。禁止按 `uid`、
`appId`、用户姓名、测试账号或 Bot 名称添加行为分支；禁止把一次性运维脚本当作长期
产品逻辑。

## 单点缺陷即平台缺陷

任意一个用户 Bot 暴露出的平台机制问题，默认视为**全平台缺陷**，不能只修复该账号。
唯一允许的处理方式是：先验证触发条件，再在 Bridge、共享 Runner 接口或共享 `lib/`
修复；owner、存量用户、新增用户和不同订阅引擎必须走同一修复后的主链。

以下做法不算完成：

- 按 `uid`、`appId`、姓名、Bot 名称或“测试账号”增加永久条件分支
- 只改某个用户的 `SOUL.md`、`AGENTS.md`、本地 skill 或工作区脚本来绕过平台问题
- 只让问题账号验收通过，没有验证其他 Bot 的共享契约版本和真实 Runner 链路
- 只修存量用户初始化结果，未修新用户 scaffold / 热加载 / 运行时注入

完成定义：契约版本提升、全量测试通过、`/healthz` 所有 App 的版本唯一值数量为 1，
并由**每个登记用户的每个 Bot**通过真实 Runner 主动向其绑定用户发送修复/优化完成结果。
禁止等待用户重发、回复“继续”或另行触发测试。任何一项缺失，都只能标记为“局部验证”，
不能宣称“所有用户已修复”。

## 允许的适配差异

- Grok：sticky session、`exit 143` / already-in-use 冲突后 mint 新 session
- Kimi：短 Token 刷新、单轮超时后的有限自动续跑
- OMP：provider 与 model 参数适配
- owner/user：凭据来源、沙箱和隐私边界可以不同
- 群聊/私聊：可因多人语义不同而采用不同交互，但同一 chat type 内不得按用户分叉

引擎差异只能停留在 Runner 适配层；Runner 返回后必须回到同一后台守卫、送达、日志、
记忆和失败处理链路。用户可见行为不得因订阅类型或账号身份无意漂移。

## 变更门禁

1. 修改共享行为时先提升契约版本。
2. 运行 `test/all-bot-mechanism-contract.test.mjs` 与全量测试。
3. 重启前确认队列、运行中子进程与 live session 都为空。
4. 重启后匿名验收所有 App 在线、错误为零、契约版本唯一值数量为一。
5. 每个登记用户的每个 Bot 都必须通过真实 Runner 主动向其绑定用户发送验收结果；不得
   要求用户重发消息、回复“继续”或另行触发测试。发送成功必须有飞书 ACK/message_id；
   漏掉任何 Bot 都不能宣称全量生效。
6. 新增用户必须通过同一注册、scaffold、热加载和运行时注入路径获得该机制；禁止另设
   “存量用户修复脚本”作为长期方案。

同一私聊默认最多并发 `GROK_MAX_PARALLEL` 个真实任务。后台移交只释放同会话串行链，
实际 Runner 未结束前仍计入全局并发；达到上限后才展示“已入队”，避免无限后台膨胀。
线上通过 `/healthz.workConcurrency` 分别观察真实 work 的 `active`、`waiting` 与 `max`。

## 2026-07-28 并发排障经验

- **队列深度不等于算力已满**：`sessionQueue` 的同 key 串行只说明会话链在等待；必须同时
  看 `queueStats.activeGlobal`、`workConcurrency.active` 与 `GROK_MAX_PARALLEL`，不能看到
  “已入队”就直接扩大并发上限。
- **释放会话链不等于任务已结束**：旧任务转后台后，`sessionQueue` 可以让下一任务开始，
  但旧 Runner 仍必须占用真实并发名额，直到进程真实完成，否则会形成无限后台膨胀。
- **同一个 Runner session 不可并发 resume**：旧任务仍占用 sticky session 时，新任务必须
  通过 live-session preflight mint 新 session；禁止两个 Runner 同时 resume 同一 session。
- **owner“零影响”不能变成双重产品逻辑**：owner 只保留沙箱、凭据和隐私边界差异；任务
  分类、后台移交、完成卡、错误处理和并发策略必须与登记用户共用同一实现。
- **验收必须覆盖真实时间顺序**：用一慢一快两个真实任务验证：慢任务先启动，新任务到达
  后出现 `reason=new_task`，快任务在慢任务完成前启动并先送达，最后两张完成卡都可见。
- **远程测试要补完整 PATH**：非交互 SSH 即使用绝对路径启动 `node`，子进程仍可能通过
  `/usr/bin/env node` 启动；全测前应先 `export PATH=/home/chuan/.local/node/bin:$PATH`。
