# Pi 架构借鉴路线图

本文记录 `earendil-works/pi` 源码对 H 平台的可复用启发、已验证经验与后续实施顺序。
它不是替换 Feishu Bridge 的方案；现有多租户隔离、权限申请卡、授权后自动续跑、后台完成卡、
记忆/Profile 与 `short/full` 平台逻辑继续作为产品契约。

## 已落地基线

- TaskSessionLog v1：每用户私有 append-only 事件日志，记录任务接收、后台移交、送达开始/
  ACK、完成/失败/取消；敏感正文、Token、授权链接与用户标识不进入通用日志或文档。
- per-file mutation queue：同一 canonical file 的 read-modify-write 串行，不同文件保持并发；
  临时文件加同目录 rename，失败不污染后续队列。
- 全 Bot 统一契约：owner 与登记用户共享任务分类、队列、后台移交、送达、权限恢复、日志、
  记忆与错误脱敏；差异仅限凭据、沙箱、隐私和 Runner 协议适配。
- 同会话有限并发：私聊有新任务且真实容量未满时，旧任务转后台并释放会话链，但旧 Runner
  直到真实结束前仍占并发名额。

## 经验与踩坑

1. **会话队列不是算力队列**：`sessionQueue` 只保证同会话顺序，必须结合真实运行数、子进程与
   live session 判断是否真的满载。
2. **转后台不是完成**：后台移交只能释放交互链，不能提前释放真实 work lease，也不能提前写
   `task_completed`。
3. **Runner session 不可并发 resume**：sticky session 在用时，新任务必须 mint 新 session，
   否则会出现冲突、假失败或串话。
4. **日志不是恢复机制**：只有事件记录没有 reducer、outbox 与 replay，重启后仍无法自动补发。
5. **送达 ACK 才是用户闭环**：Runner 成功不代表用户收到；必须按
   `Runner success -> durable enqueue -> send -> ack -> task_completed` 排序。
6. **单进程队列不是分布式锁**：Promise queue 只能保护单进程，多实例前必须升级 SQLite 事务
   或跨进程锁。
7. **owner 零影响不能产生双轨**：保护 owner 的凭据和隐私边界，不等于保留一套旧的用户可见
   机制。
8. **真实时间顺序不可由单测替代**：并发验收必须用一慢一快任务确认后发任务先启动/先送达，
   且两张最终卡都可见。
9. **远程非交互 PATH 会影响子进程**：测试前显式加入 Node 路径；父命令使用绝对路径并不保证
   `/usr/bin/env node` 子进程可启动。
10. **第三方实验能力不能直接进生产**：Pi Durable Harness 的关键队列仍含进程内状态，必须
    先抽象和补齐恢复语义，再逐步借鉴。

## 后续 TODO 与预期价值

| 优先级 | TODO | 预期收益 / 价值 | 完成判据 |
|---|---|---|---|
| P1 | Delivery Outbox v1 | 消除“Runner 已完成但用户没收到卡”；支持重启补发、幂等重试和送达审计 | 发送前 durable enqueue；ACK 后终结；重启可重放 pending；健康页只暴露匿名聚合 |
| P1 | Task reducer + Recovery Planner | 把 TaskSessionLog 从可查日志升级为可执行恢复状态 | 可归约 pending delivery、待授权续跑、孤儿 running 与 terminal；首版只自动恢复交付 |
| P1 | RunnerAdapter contract | 收敛 Grok/Kimi/OMP 的 run/resume/cancel/progress/usage/session 差异 | Bridge 主流程不识别具体引擎内部状态；三引擎通过同一契约测试 |
| P1 | 容量唤醒与公平调度 | 降低长任务占槽造成的尾延迟，避免会话或引擎饥饿 | 容量释放后显式唤醒；有界并发；可观测等待时长与调度原因 |
| P2 | Durable steer / follow-up queue | 重启不丢“继续、补充、改方向”，减少误判新任务与重复执行 | durable 区分 new task、steer、follow-up，并可重放/去重 |
| P2 | JSONL RPC worker boundary | 隔离 Runner 卡死，形成背压并支持独立升级与多机 worker | Bridge/worker 生命周期分离；RPC 有请求 ID、ACK、超时、取消和恢复语义 |
| P2 | SQLite 事务存储 | 消除多进程 lost-update，为水平扩展提供单一事务真源 | Outbox/task/follow-up 迁移有兼容读写和回滚；并发测试无丢写 |
| P3 | Session compaction + fork | 降低长会话 token/延迟成本，支持并行方案探索 | checkpoint 可追溯；压缩不破坏 sticky session；fork 结果可归并 |
| P3 | Native Kimi Runner 影子测试 | 无用户影响比较成功率、延迟、工具兼容和成本，降低替换风险 | 同输入影子运行但不重复送达；指标达标后才灰度 |

## 推荐顺序

1. Delivery Outbox v1。
2. Task reducer + Recovery Planner。
3. RunnerAdapter contract 与容量公平性。
4. Durable follow-up + JSONL RPC worker。
5. SQLite 事务迁移。
6. Session compaction/fork。
7. Native Kimi Runner 影子测试。

前 3 项直接提升用户可感知的“完成必送达、重启可恢复、三引擎一致”；中间 3 项解决扩展性与
故障隔离；最后 2 项优化长期成本并降低新 Runner 切换风险。

## 明确不采用

- 不直接部署 experimental `pi-server`。
- 不用 Pi project trust 替代现有 bwrap 多租户隔离。
- 不直接替换飞书 Bridge、权限卡、后台完成卡、记忆/Profile 或任务分类逻辑。
- 不直接复用第三方公共 OAuth client identity 作为长期生产身份。
