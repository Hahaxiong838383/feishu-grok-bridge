# feishu-grok-bridge 改造清单（对照 OpenClaw / Hermes）

**日期**：2026-07-19  
**范围**：`~/feishu-grok-bridge/bridge.mjs` 及配套脚本  
**目标**：消息畅通、通讯流畅、分会话记忆、任务可执行且不互踩  

## 现状摘要（已读代码）

| 已有 | 缺口（相对 OpenClaw/Hermes） |
|------|------------------------------|
| WS 长连接 `@larksuiteoapi/node-sdk` | 无自定义重连/健康态/主动 CLOSE；无 app 单实例锁 |
| 内存 dedupe `seenMessageIds`（2000） | 重启丢失；无 inflight claim；无逻辑 fingerprint |
| 全局 `enqueue` 一条链 | 全 chat 互堵；无 per-session 队列；无超时踢出 |
| sticky session：`chatId:cwd` → sessionId | 群不按人隔离；无 topic 维度；map 无锁 |
| soft/hard 按目录大小轮转 + archive→memory | 轮转后 resume 仍可能 `already in use`（日志已见） |
| 白名单 + 群 mention/前缀 | mention 未校验 bot open_id；无配对码流程 |
| 心跳文本 + 卡片回覆 | 无流式卡片；send 无重试退避；无 busy 打断 |
| `session-gc.sh` 日扫 | 与 bridge 内 soft/hard 逻辑重复但不同入口 |

**日志证据**：`already in use`、`resume miss`、任务墙钟可达 1800s+；session map 当前仅 1 条 p2p 键。

---

## P0 — 畅通与不串台（建议 1～2 天）

### P0-1 单 App 进程锁 + WS 生命周期

- **改哪里**：`bridge.mjs` `main()`；可新增 `lib/app-lock.mjs`
- **做什么**：
  - 启动时对 `appId` 建文件锁（`flock` / pid 文件）；冲突则 fatal 退出
  - 退出/SIGTERM 时尽量 `wsClient.close({ force: true })`，避免飞书继续推僵尸连接
  - 记录 `connectedAt` / `lastInboundAt` / `lastOutboundOk`
- **收益**：
  - 杜绝双 bridge 抢同一 App 导致消息丢失/半连接
  - 重启后通道恢复更快（对齐 Hermes CLOSE 断连）
  - 运维可观测「是否真在收消息」

### P0-2 持久化消息去重（claim/commit）

- **改哪里**：`bridge.mjs` `remember()` → 抽 `lib/dedupe.mjs`；落盘 `workspace/.msg-dedupe.json` 或 `~/.grok/feishu-dedupe.json`
- **做什么**：
  - key = `message_id`（可选再加 `event_id`）
  - 状态：`inflight` → `done`；失败可 forget 允许重试
  - TTL + 上限（如 5000 条 / 7 天）
  - 磁盘错误 fail-open 到内存层
- **收益**：
  - 飞书重投 / 进程重启后不重复执行昂贵 grok 任务
  - 对齐 OpenClaw `claim → process → commit`

### P0-3 per-session 串行队列（替换全局 chain）

- **改哪里**：`bridge.mjs` `enqueue()` → `lib/session-queue.mjs`
- **做什么**：
  - 队列 key = sessionKey（见 P1-1）
  - 同 key FIFO；不同 key 并行（上限 `MAX_PARALLEL`，默认 2～3）
  - 单任务超时后 **踢出队列阻塞**（任务可继续跑，但不堵后续）；可选 `/stop` 真正 kill 子进程
- **收益**：
  - 私聊 A 长任务不再堵住私聊 B / 其他群
  - 对齐 OpenClaw sequential-queue + Hermes session lock
  - 日志里「1800s 任务」不会拖死整个 Bot

### P0-4 Session sticky 与 Grok「already in use」硬治

- **改哪里**：`runGrok` / `resolveStickySession` / `mintNewSession`
- **做什么**：
  - resume 前检测：若 `active_sessions` / 进程表显示占用，直接 mint 新 id（或等待短超时）
  - `already in use` 时：归档旧目录可选、**必须**换新 UUID 写 map，禁止再次 `-s` 旧 id
  - map 读写用简单文件锁，避免并发写丢键
- **收益**：
  - 消灭日志中反复 `already in use` → plain 无 session 降级
  - 多轮记忆更稳定（不会静默掉到无 `-r/-s` 单发）

---

## P1 — 分会话记忆（建议 2～4 天）

### P1-1 确定性 sessionKey 规范

- **改哪里**：新 `lib/session-key.mjs`；`resolveStickySession` 的 map key
- **键规范**（对齐 Hermes `build_session_key`）：

```text
feishu:dm:{open_id}[:cwdHash]                 # 私聊
feishu:group:{chat_id}:{open_id}[:cwdHash]    # 群默认按人隔离
feishu:group:{chat_id}:topic:{root_id}[:ou]   # 可选话题
```

- **配置**：
  - `GROUP_SESSIONS_PER_USER=true`（默认 true）
  - `GROUP_SESSION_SCOPE=group|group_sender|group_topic`（后期）
- **收益**：
  - 群内多人不会共享同一 Grok session / 互相污染上下文
  - cwd 不同任务隔离 workspace 记忆
  - 与 `.session-map.json` 可迁移：旧 `chatId:cwd` 读一次后升级键

### P1-2 会话记忆分层（短 + 长）

- **改哪里**：`runGrok` 注入 rules；`archive-to-memory.mjs`；可选 `workspace/chat-history/`
- **分层**：
  1. **Grok session transcript**（`-r sessionId`）— 短中期多轮
  2. **sticky map + soft/hard 轮转**（已有）— 防目录爆炸
  3. **archive → MEMORY.md / MEMORY-CARD**（已有）— 长记忆召回
  4. **可选**：每 chat 最近 N 条用户原文落盘（群 history window，对齐 OpenClaw）
- **收益**：
  - 「继续/再改」真的接得上
  - 大 session 轮转后仍能从 MEMORY 召回主题
  - 群 history 不依赖 agent 进程内状态

### P1-3 群 @ 精确校验 bot open_id

- **改哪里**：inbound handler；启动时 `GET /bot/v3/info` 缓存 `botOpenId`
- **做什么**：群消息仅当 mentions 含 bot open_id，或强制前缀 `grok:`/`/grok`
- **收益**：
  - 避免 @别人也触发；open_id 应用级作用域踩坑可规避
  - 对齐 Hermes `_mentions_self` / OpenClaw mention 校验

---

## P2 — 通讯体验与发送可靠（建议 2～3 天）

### P2-1 发送重试 + 限速

- **改哪里**：`sendText` / `sendCard`
- **做什么**：code 非 0 时指数退避 3 次；429/频率限制单独 sleep；uuid 保持幂等
- **收益**：瞬时 API 失败不丢最终回复；对齐两边 `_send_with_retry`

### P2-2 入站 debounce / 批处理（可选）

- **改哪里**：handler + session-queue
- **做什么**：同 sessionKey 300～800ms 内多条文本合并为一条 prompt（带序号）
- **收益**：用户连发「改一下」「还有这个」合并一次 grok，省 turns 与代理费

### P2-3 Busy 策略与打断

- **改哪里**：session-queue + runGrok 持有 child pid
- **做什么**：
  - 忙时：排队并立刻回「已入队 #n」
  - 命令：`/stop` 杀当前 grok；`/new` 轮转 session
- **收益**：长任务可控；对齐 Hermes busy session / `/stop`

### P2-4 流式/进度卡片（可选增强）

- **改哪里**：`sendCard` + 周期 `patch` 或发更新卡片
- **做什么**：用进行中卡片替代每分钟纯文本心跳
- **收益**：飞书体验更像 OpenClaw streaming-card；少刷屏

---

## P3 — 架构卫生与可扩展（按需）

### P3-1 模块拆分

- `bridge.mjs` 保留组装；抽出：`dedupe` / `session-key` / `session-queue` / `session-map` / `feishu-send` / `grok-runner` / `ws-lifecycle`
- **收益**：可测、可对比 OpenClaw 插件边界；改一处不炸全局

### P3-2 健康探针 / 探针

- 本地 HTTP `127.0.0.1:port/health`：`{ws, lastInboundAt, queues, activeSessions}`
- **收益**：systemd / 巡检可自动拉起；对齐 OpenClaw statusSink

### P3-3 Webhook 备选模式

- 仅在有公网/内网穿透时需要；默认保持 WS
- **收益**：与企业事件订阅策略对齐时有退路

### P3-4 多账号 / 多 Bot

- 当前只取 accounts 最新一条；按需扩展 accountId 维度
- **收益**：FEISHU1～5 类通道可共用一套代码

### P3-5 媒体入站

- 图片/文件下载后注入 prompt 或落盘 workspace
- **收益**：不只文本；对齐 Hermes media batch

---

## 推荐实施顺序（最小路径）

```text
Week 1
  P0-1 进程锁+WS 退出
  P0-3 per-session 队列（立刻解互堵）
  P0-4 already-in-use 硬治
  P0-2 持久 dedupe

Week 2
  P1-1 sessionKey 规范（群按人）
  P1-3 bot open_id @ 校验
  P2-1 send retry
  P2-3 /stop /new + 入队提示

Later
  P1-2 history window
  P2-2 debounce
  P2-4 进度卡片
  P3-* 拆分与 health
```

## 收益总表（决策用）

| ID | 改造 | 主要收益 | 风险/成本 | 优先级 |
|----|------|----------|-----------|--------|
| P0-1 | 进程锁+WS 生命周期 | 不丢连、不双开 | 低 | ★★★ |
| P0-2 | 持久 dedupe | 不重复跑任务 | 低 | ★★★ |
| P0-3 | per-session 队列 | 多聊并行、不互堵 | 中（并发控） | ★★★ |
| P0-4 | already-in-use 治理 | 续聊记忆稳定 | 低 | ★★★ |
| P1-1 | sessionKey 分会话 | 群不串记忆 | 中（map 迁移） | ★★★ |
| P1-2 | 记忆分层 | 轮转后可召回 | 低 | ★★ |
| P1-3 | @bot 精确 | 少误触发 | 低 | ★★ |
| P2-1 | send 重试 | 回覆送达率 | 低 | ★★ |
| P2-2 | debounce | 省 token/更顺 | 中 | ★ |
| P2-3 | busy/stop | 可控长任务 | 中 | ★★ |
| P2-4 | 进度卡片 | 体验 | 中 | ★ |
| P3-* | 拆分/health/多账号 | 可维护 | 高工时 | 按需 |

## 明确不做 / 暂缓

- 不直接照搬 OpenClaw durable ingress 全家桶（过重）；P0 持久 dedupe + 快速 ACK 足够  
- 不默认 Webhook（本机 WS 已够）  
- 不 force push / 不改 main 远程；本地 bridge 迭代即可  
- 不在 bridge 内嵌完整 multi-agent 路由（你们已是单 Grok 执行型）

## 实施状态（2026-07-19）

- P0/P1：已落地上线；`npm run test:accept` 8/8
- P2：已落地上线（限速/debounce/`/stop` `/new`/入队提示/进度卡片）
- P3-1 模块再拆：✅ `bridge.mjs` ~880 行组装；`lib/feishu-send|card|grok-runner|session|message-parse|…`
- P3-2 Health：✅ `lib/health-server.mjs` 默认 `127.0.0.1:18765/health`
- P3-5 媒体入站：✅ `lib/media-inbound.mjs` + `message-parse`；落盘 `.inbound-media/`；**飞书真图实飞可读**
- P3-3 Webhook / P3-4 多账号：**延后归档**（按需再开）
- 命令：`npm test`（含 p3 unit）/ `npm run test:accept:p3` / `npm run test:all`
- 2026-07-19 收尾：记忆更新 + commit/push `origin/feishu-grok-bridge`

## 验收标准（做完 P0+P1 应达到）

1. 同时两路私聊：一路长任务不阻塞另一路首包回覆  
2. 进程重启后同一 `message_id` 不二次执行  
3. 群内两人各自「继续」不串上下文  
4. `already in use` 自动 mint 新 session，最终仍带 `-s/-r` 成功  
5. 双开 bridge 第二个直接退出并打清错误日志  
6. 发送瞬时失败重试后用户仍收到结果卡片  

## 关联文件

- 主逻辑：`~/feishu-grok-bridge/bridge.mjs`
- 环境：`~/feishu-grok-bridge/.env.example`
- 会话 map：`workspace/.session-map.json`
- 归档记忆：`archive-to-memory.mjs`、`session-gc.sh`
- 服务：`~/.config/systemd/user/feishu-grok-bridge.service`
- 对照源码（本地缓存）：`/tmp/agent-research/openclaw/extensions/feishu`、`/tmp/agent-research/hermes-agent/plugins/platforms/feishu`

---

## 身份通道 L/M/H（2026-07-21 续）

- ✅ **L** 单 Bot 默认管理 + 产品/AI 粘滞 — 见 `plans/role-channel-L-M-H.md` · commit `fc15af3`
- ⏳ **M** 2～3 Bot（Leader/PM/AI）— 同上文档 TODO
- ⏳ **H** Webhook + 多账号/调度/权限 — 含原 P3-3/P3-4 延后项
