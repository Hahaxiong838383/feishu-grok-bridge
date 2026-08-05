# Mini B2 · Lima 影子环境与割接回滚记录

## 当前边界

- 目标只涉及 Mini 上的“AI 专家”测试 Bot；owner Bot 固定留在 dev198。
- 当前生产仍由 macOS launchd 承载，Lima `h-b2` 仅做影子准备，不持有飞书长连接。
- 同一 App 任意时刻只能一个执行实例持有租约和 WebSocket；未完成唯一租约核对前禁止割接。
- Mini GitHub 下载必须经过 `scripts/mini-github-fetch.sh`，禁止 VM 或 macOS 直连 GitHub。
- Lima 正式形态不挂载 macOS HOME；代码和数据通过 `limactl copy` 进入 VM 内盘。

## 影子施工前基线

- 分支：`codex/h-mini-ab-poc`
- 基线提交：`04b69429741e3cad4e9cd349b880e7ec5bd20ea0`
- 行为契约：`2026-08-04.2`
- Mini 原生健康：1/1 connected，queue/active session 为 0。
- 站外回滚点：`/Users/rayman.chen/local/h-mini-b2-rollback-20260804-192317-pre-shadow`
  - 包含原生 `.env`、deploy meta、users.json、launchd plist、Lima yaml 和施工前 healthz。
  - 目录位于部署根外，权限 700；secret 文件保持 600，不进入 Git。

## 影子阶段回滚

影子阶段没有停原生服务，也没有创建 `mini-b2-enabled` 标记。出现异常时：

1. `limactl shell h-b2 -- systemctl --user stop h-mini-b2-bridge h-mini-b2-runner`
2. 删除 VM 内 `/srv/h-platform/config/mini-b2-enabled`。
3. `limactl stop h-b2`。
4. 核对 `curl http://127.0.0.1:18775/healthz` 仍由 macOS 原生实例返回且 1/1 connected。

影子环境可整体删除，但删除前先保留 `/srv/h-platform/rollback` 与验收报告；禁止触碰
`~/local/h-platform-mini-bot` 原生部署根。

## 正式割接前必须补的回滚点

1. 确认 queue、activeSessions、Runner child、Outbox pending/retrying 全为 0。
2. 停止原生 Bridge、Runner 与该租户 ai-memory 后，再做一次**静止态完整数据备份**。
3. 记录控制面租约的 `site/instanceId/leaseId`，确认只有 Mini 当前原生实例。
4. 静止态同步 `data/users`、workspace、memory、users.json、accounts.json 到 VM 内盘。
5. VM 启动失败时，先停 VM Bridge/Runner 和 health tunnel，再恢复原生 launchd；禁止双开。

## 回滚验收

- `ssh mini-pub` 上原生 healthz 恢复 1/1 connected。
- 控制面只存在一个 Mini 租约，owner 仍为 dev198。
- Runner socket、queue、Outbox 和 orphan 恢复项均无残留。
- Bot 必须主动发送恢复结果并取得飞书 messageId；只看进程在线不算完成。
- 若 VM 已处理过真实消息，先导出 TaskSessionLog/Outbox 做人工对账，禁止直接用旧备份覆盖新状态。

## 影子验收补充（2026-08-04 19:xx CST）

- `h-b2` 已调整为 4C/8GiB，`mounts: []`；原 Host HOME mount 已移除。
- VM Bridge/Runner 保持 inactive，`mini-b2-enabled` 不存在。
- ai-memory 影子实例启动成功，写入/查询/删除探针通过。
- 真实 `createGrokRunner + bwrap + FD secret` 探针通过，钉定模型为 `grok-4.5`。
- macOS 原生 Bot 全程 1/1 connected，queue、active 与 Outbox 均为 0。

## 首次正式割接尝试与恢复记录（2026-08-04 21:12 CST）

结果：**没有完成割接，已恢复原生生产。**

1. `cutover-mini-b2.sh` 停止原生任务后立即进入 `quiesced` 同步。
2. launchd 的 bootout 尚未在 domain 中完全收口，静止态同步检查发现
   `com.hplatform.mini-bot.bridge` 仍可被 `launchctl print` 查询，因此拒绝继续。
3. 此时 VM Bridge/Runner 均为 inactive，marker absent，不存在双长连接。
4. 自动回滚调用原生安装器时，由于任务已经 disabled，旧逻辑“bootstrap → enable”返回
   `Bootstrap failed: 5: Input/output error`。
5. 手工按“enable → bootstrap → kickstart”恢复 Runner、Bridge 和 ai-memory。
6. 恢复验收：原生 healthz `ok/connected=true`，版本仍为 `04b69429741e`，queue/active/children
   均为 0，Outbox pending/retrying 均为 0；VM Bridge/Runner inactive、marker absent。

对应修复要求：

- bootout 后必须轮询 `launchctl print`，确认任务完全卸载再同步。
- 所有被 disable 的 LaunchAgent 恢复时必须先 enable 再 bootstrap，包括原生 Runner、Bridge
  和 macOS ai-memory。
- 回滚入口必须使用当前新提交的 `PROJECT_ROOT` 提供修复后的恢复脚本；`NATIVE_ROOT` 仅作为
  原生 `.env`、代码运行目录和状态数据来源，禁止再次调用旧部署根内的旧版安装器。
- 未包含这些修复的新提交部署前，禁止再次执行正式割接。

新回滚包：
`/Users/rayman.chen/local/h-mini-b2-rollback-20260804-211127-pre-cutover`。目录位于部署根外，
权限 700，secret 配置和校验文件 600；包含 53MB / 2087 个状态文件及完整校验和。

### 回滚入口最终加固

- `PROJECT_ROOT` 不再回退到原生部署根，调用方必须显式传入当前已验证的新影子源。
- 缺 `PROJECT_ROOT`、恢复安装器或 ai-memory provisioner 时，在停止任何服务前 fail-fast。
- Runner IPC 的健康语义同步收紧：socket 已连接但 App 尚未完成重注册时不得报告
  `connected=true`，避免回滚/重启后第一条任务撞上 `app not registered`。

## 正式割接完成与新回滚基线（2026-08-05 CST）

- 正式割接使用提交 `3ba27a555478` 的影子源完成，VM Bridge/Runner 已接管 AI 专家测试 Bot；
  owner Bot 仍固定在 dev198，未发生双长连接。
- 新建站外 pre-cutover 回滚包并保留首次事故包；两者均不在部署根内，禁止清理或覆盖。
- VM 首次启动发现 STATE_ROOT 根目录和 `audit` 父目录属主不正确，已修正并在 bootstrap 中固化。
- VM 记忆 LLM/embedding 地址统一渲染为 `host.lima.internal:11434/v1`，避免把 Host loopback
  误解释为 Guest loopback。
- `cutover-mini-b2.sh` 与 rollback 均要求显式 `PROJECT_ROOT`；事故处理中遗漏时必须在任何
  服务动作前 fail-fast。
- 影子重装的 rsync 必须排除 `.deploy-meta.json`，避免 `--delete` 删除当前部署版本证据。
- 真机长任务在 120 秒转后台、255 秒完成，并取得新的飞书完成消息 ID；TaskSessionLog 和
  Outbox ACK 对账通过，当前生产基线可据此回滚和复验。

## 回滚演练前补强：VM 状态必须反向回迁（2026-08-05）

正式割接后，VM 内的会话、TaskSessionLog、Outbox、用户规则和记忆已经比 macOS 原生副本
更新。旧 `rollback-mini-b2.sh` 只停 VM、删除 marker 并重启原生，会让原生带着割接前旧状态
上线；这会造成任务历史、记忆和幂等送达状态倒退，因此禁止直接用于生产回滚演练。

新增 `sync-mini-b2-state-back.sh`：只有 VM Bridge、Runner 与 ai-memory 全部停止后才导出
VM 权威状态；归档先写入站外回滚目录，再以原子前置校验后的 rsync 镜像回原生 users、
workspace、memory、shared 和 orgs。记忆 `config.toml` 从原生专用的 `config.mini.toml`
恢复，避免把 Guest 的 `host.lima.internal` 地址带回 Host。缺回滚目录、目录结构、users.json
或任一状态目录时全部 fail-closed，原生服务不会启动。

回滚目录同时禁止位于原生部署根或当前代码源之内；路径先做真实路径归一化，避免通过 `..`
或符号链接把包含用户状态的归档写进 Git 工作树。Guest 缺 `config/users.json` 时必须输出明确
错误，不能只留下无上下文的 exit 1。VM stop 继续保留 `|| true`，由下游独立服务状态闸门
判定是否真正停止；这样重复回滚保持幂等，同时停止失败也无法绕过反向回迁门。

真实回滚演练还暴露了 OpenSSH multiplex 代持端口：health LaunchAgent 已卸载，但 Lima 的 SSH
master 仍监听 18775，导致原生 Bridge 只能以 `health=off` 启动。健康转发因此改成独立非复用
连接；回滚兼容向旧 master 发送 cancel，并以端口实际可绑定为 fail-closed 闸门。原生恢复顺序
调整为 ai-memory → Runner → Bridge，ai-memory 的 launchd bootstrap 增加有界重试。

复切真机验收发现，若不显式覆盖路径，VM 的 SQLite、Delivery Outbox、Runner RPC、follow-up
和主动验收文件会默认写进 `/opt/h-platform/app/workspace`，而状态同步与回滚操作的是
`/srv/h-platform/workspace`。空闲切换不会立刻丢数据，但处理过任务后回滚会漏掉最新权威状态。
Lima 环境渲染因此必须把全部持久运维状态显式钉到 `/srv/h-platform/workspace`。

⚠️ **「钉住」必须对空值也成立。** 渲染器有两条覆盖路径，健壮性不同：显式 override 无条件生效；
而 `mapSourcePath` 只在原生 `.env` 给了 `<sourceRoot>/workspace/...` 这类**非空**值时才映射。
`GROK_CWD` 原先只有后一条覆盖——生产恰好非空所以没出事，但 `.env.example` 出厂即为
`GROK_CWD=`，全新部署会让 `bridge.mjs` 回退到 `path.join(ROOT, 'workspace')`，
即 `/opt/h-platform/app/workspace`，而 `ensureWorkspaceScaffold()` 正写在该目录。
现已加入显式 override。判据：**拿一份全部持久键都为空的输入跑渲染器，输出必须仍全部落在
`/srv/h-platform/workspace` 之下**（对应 `test/mini-ab-lima-b2.test.mjs` 的空值用例，
并配了一个未管理键保持空值的锚，防止"渲染器给所有键都填了值"这种假通过）。

⚠️ **端口可绑定闸门必须带 `SO_REUSEADDR`**。健康隧道被关掉后，之前经它 accept 的连接会在
本地端口留下 `TIME_WAIT`，时长 `2*MSL`（macOS `net.inet.tcp.msl=15000` → **30 秒**），而闸门的
重试窗口只有 40×0.25s = **10 秒**——窗口熬不过 TIME_WAIT，裸 bind 必然假报「端口仍被占用」
并中断回滚。macOS 实测：加 `SO_REUSEADDR` 后 TIME_WAIT 下可绑定，但仍被**真实 LISTEN**
拒绝（errno 48），所以不会漏放。

诊断同时要打 `netstat`：`lsof` 看不到无属主的 socket，端口处于 TIME_WAIT 时
`lsof -iTCP:<port>` 与 `-sTCP:LISTEN` **都是 0 行**，只打 lsof 会在事故现场给出
「端口被占用」+ 空白进程列表的自相矛盾输出。

> 备用端口测试（新建 forwarder 持有 18776、杀掉后立即释放）**覆盖不到这个场景**——
> 那条链路上没有先前 accept 过的连接，因而不存在 TIME_WAIT。测试通过是因为
> 测试场景缺少触发条件，不是因为闸门正确。

⚠️ **服务停止闸门禁止写成裸 `! cmd`**。`set -e` 对被 `!` 取反的命令有豁免（POSIX 明文规定），
所以 `! systemctl --user is-active --quiet <unit>` 在服务**仍在运行**时只是返回 1，脚本会
继续往下跑、把一个还在写入的 VM 状态导出并覆盖原生——正是该闸门要拦的那种情况。
Lima Guest 实测（bash 5.3.9）：`! true` 之后的语句照常执行且退出码 0，而同一个 shell 里
裸 `false` 会正常中止，可见不是 `set -e` 没生效。闸门一律写成显式 `if …; then exit 1; fi`
（或 `! cmd || fail "…"`，`sync-mini-b2-state.sh` 用的就是后者）。

对应的测试也不能只断言文件里出现过服务名——那种断言在把整行注释掉之后依然通过。
`test/mini-ab-lima-b2.test.mjs` 里改为抽出 Guest 代码块、桩掉 `systemctl` 真跑：
bridge/runner 任一为 active 时必须非零退出且不产出归档，全部停止时必须产出归档
（正例锚，防闸门恒失败）。
