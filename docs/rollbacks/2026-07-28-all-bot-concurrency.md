# 全 Bot 统一机制与同会话有限并发回滚记录

## 变更范围

- owner 与登记用户共用私聊 120 秒后台移交、完成卡和失败处理。
- 防止 Runner 自行 `nohup`/后台逃逸后把“已启动”冒充最终完成。
- Grok session 被占用时自动 mint 新 session，不向用户泄露内部 session ID。
- 后台最终结果卡使用横排按钮，不再依赖竖排 follow-up 气泡。
- 同一私聊收到独立新任务且真实并发未满时，当前任务立即转后台，新任务直接开始。

## 部署前基线

- Git：`HEAD=origin/main=7817e74ec252e86851d23b8f8a779702fc2c6e97`。
- 服务：`feishu-grok-bridge.service`，部署前 `NRestarts=0`。
- 顺序备份：
  - `/home/chuan/.h-rollbacks/feishu-grok-bridge/20260728-151143-self-bg-buttons`
  - `/home/chuan/.h-rollbacks/feishu-grok-bridge/20260728-1538-session-conflict`
  - `/home/chuan/.h-rollbacks/feishu-grok-bridge/20260728-160007-all-bot-contract`
  - `/home/chuan/.h-rollbacks/feishu-grok-bridge/20260728-162846-owner-concurrency`

最后一阶段部署前关键文件 SHA-256：

| 文件 | SHA-256 |
|---|---|
| `bridge.mjs` | `25d76f0927a7d94ee065a97f497bbcef3efd2d31471cfa77c1df19c1e4a19cbb` |
| `package.json` | `4502ed834c3707ffceb5cda4ebdc8a6b9ce6e70ad0c78cfe0e5f8ceb212bf6e6` |
| `README.md` | `197c9cea1ea59e6072e96bb252200562237569f6fb864ed8d1fe9edb3cedf67d` |
| `lib/bot-behavior-contract.mjs` | `a95e7cf01c36f4597108d7bc2f20bae475d79a4aa8dac595b1a8f94c3c54cf7a` |

## 回滚方式

提交进入 `origin/main` 后，优先对本次发布提交执行 `git revert`，不要 reset 生产仓；然后运行：

1. `node --check bridge.mjs`；
2. `npm test` 与 `node --test test/*.test.mjs`；
3. 确认队列、实际 work、runtime child、live session 都为 0；
4. 重启 `feishu-grok-bridge.service`；
5. 验证 6/6 Bot 在线、错误 0、契约版本唯一、`NRestarts=0`。

若 Git 回滚不可用，按上面的顺序备份逐阶段恢复。恢复
`20260728-162846-owner-concurrency` 时还要删除部署前不存在的：

- `lib/foreground-yield-controller.mjs`
- `test/foreground-yield-controller.test.mjs`
- `docs/rollbacks/2026-07-28-all-bot-concurrency.md`

## 回滚触发条件

- 同一任务被启动两份或后台实际 work 超过 `GROK_MAX_PARALLEL`；
- 新任务与旧任务错误复用同一 Runner session；
- 完成卡未主动送达、按钮不可用或再次垂直排列；
- owner 与登记用户的 `behaviorContractVersion` 不一致；
- 任一 Bot 断连、持续报错或队列无法回到 0。
