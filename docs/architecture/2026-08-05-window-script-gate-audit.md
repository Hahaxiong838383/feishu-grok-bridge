# Mini B2 窗口脚本闸门顺序审计

日期：2026-08-05  
范围：`deploy/lima/*.sh`、`deploy/launchd/*.sh`  
基线：`3606b7c9d5ec0a2e2c657c8c4bf517715bcc6b27`

## 结论

本轮逐一审计了 21 个 Shell 脚本。确认并修复四类真实风险：

1. 影子安装在 `npm ci`、语法检查和环境渲染前覆盖活动 App。
2. 正向/反向状态同步只有停服后的正式执行，没有停服前的真实传输与解包 dry-run。
3. ai-memory 候选二进制在版本确认前覆盖现役二进制。
4. LaunchAgent plist 在语法检查前覆盖现役 plist。

修复后的共同原则是：**所有可提前验证的前提先在候选文件、临时目录或 dry-run 中真跑；
运行态切换只发生在候选通过后。** `launchctl bootstrap`、真实磁盘写入和真实网络切换等无法
完全 dry-run 的动作仍可能出现瞬时失败，但它们不再被可提前发现的文件、依赖、语法或传输
前提阻断。

## 审计口径

- “首个破坏点”指第一次改变现役服务、现役 App、持久状态或现役安装文件的动作；创建
  `mktemp`、候选文件和站外证据不计入运行态破坏。
- “充分”表示破坏点之后不存在本可以在破坏前完成的确定性前提校验。
- 只读验证器即使创建并清理临时探针，也不视为部署状态变更。

## 逐脚本结果

| 脚本 | 首个破坏点 | 破坏前校验 | 结论与处理 |
|---|---:|---|---|
| `deploy/launchd/install-ai-memory-macos.sh` | 45：候选二进制替换现役文件 | 架构、下载入口、SHA-256、解包、可执行文件存在、候选 `--version` | **已修复**。版本不符时现役二进制保持不变。 |
| `deploy/launchd/install-mini-bot.sh` | 132：候选 plist 替换现役 plist；165：停现役服务 | `--check-only` 真跑 Node、依赖、env、deploy meta；候选 plist 先 `plutil -lint` | **已修复 plist 后置校验**。服务停止后的 bootstrap/健康检查属于不可脱离真实运行验证的动作。 |
| `deploy/launchd/status-mini-bot.sh` | 无 | 只读 `launchctl print` 和 healthz | **无需修改**，无持久写入。 |
| `deploy/launchd/uninstall-mini-bot.sh` | 7：显式卸载服务 | 参数固定，无后续依赖前提 | **无需修改**。脚本目的就是删除服务；后续只删除 plist/socket，不删除用户数据。 |
| `deploy/lima/assert-mini-b2-active-state.sh` | 无 | marker、服务、env、持久键、deploy meta | **无需修改**，纯只读闸门。 |
| `deploy/lima/assert-mini-b2-shadow-state.sh` | 无 | marker、服务、env 原生路径泄漏 | **无需修改**，纯只读闸门。 |
| `deploy/lima/assert-mini-b2-window-env.sh` | 无运行态破坏 | Node、安装器 `--check-only`、正向或反向同步 `--check-only` | **已加强**。cutover 与 rollback 分别真跑对应同步 dry-run。 |
| `deploy/lima/bootstrap-mini-b2-guest.sh` | 16：更新 Guest 软件包；104：停止影子服务并删 marker | OS/架构/sudo；工具版本在写 systemd 与停服务前验证 | **无需修改**。仅作用于未接管生产的 Guest；包管理失败可幂等重试，停服务后没有新的可提前验证前提。 |
| `deploy/lima/cutover-mini-b2.sh` | 55：禁用并卸载原生 Bridge/Runner | 环境闸门、安装器 check、正向同步 check、影子态、原生健康与空闲 | **已加强**。正式同步仍在静止态重跑；dry-run 已覆盖停服前可验证的传输、解包和目录结构。 |
| `deploy/lima/install-ai-memory-linux.sh` | 37：候选二进制替换 Guest 现役文件 | 下载入口、SHA-256、解包、候选 `--version` | **已修复**。错误版本不会覆盖现役文件。 |
| `deploy/lima/install-mini-b2-host.sh` | 68：候选 plist 替换现役 plist；70：卸载 Lima 自启任务 | OS、limactl、转发器；两份候选 plist 全部 lint 通过后才替换 | **已修复 plist 后置校验**。bootstrap 是真实运行操作，无法由 plist dry-run 等价替代。 |
| `deploy/lima/install-mini-b2-shadow-guest.sh` | 83：活动 App 改名进入回滚位 | shadow 闸门、unit enabled、Node/npm、`npm ci`、deploy meta、env 渲染、两入口语法与候选 env | **新增并修复核心风险**。App 与 env 候选通过后才切换；切换或后验失败会恢复旧 App/env。 |
| `deploy/lima/install-mini-b2-shadow.sh` | 31：启动影子 VM；最终 App 切换委托 Guest helper | 原生健康、commit/branch/sourceHost、影子态；Guest helper 完成全部候选验证 | **已修复**。不再在 `rsync --delete` 后才执行 `npm ci`。Host 生产长连接全程不动。 |
| `deploy/lima/mini-b2-health-forward.sh` | 无持久写入 | SSH 配置存在性由调用方/launchd 验证 | **无需修改**，只以前台 `exec` 建立 loopback 隧道。 |
| `deploy/lima/preflight-mini-b2-upgrade.sh` | 无 | 十项实时快照与双源对撞 | **无需修改**，纯只读升级判据。 |
| `deploy/lima/resolve-node-bin.sh` | 无 | 显式路径、PATH、登录 Shell，且必须为普通可执行文件 | **无需修改**，纯解析 helper。 |
| `deploy/lima/rollback-mini-b2.sh` | 80：关闭健康隧道；83：停 VM 服务；85：删 marker | 环境闸门、安装器 check、反向同步 check、端口与回滚目录 | **已加强**。停 VM 前已真跑反向归档、复制、解包和 rsync dry-run。 |
| `deploy/lima/sync-mini-b2-state-back.sh` | 96：首次 `rsync --delete` 写原生状态 | Guest 结构、归档/复制/解包、目标可写、所有目录 `rsync -an --delete` | **已修复**。`--check-only` 在 VM 仍在线时跑完整临时快照；apply 模式在破坏前再次 dry-run。 |
| `deploy/lima/sync-mini-b2-state.sh` | 61/63：非 check 模式写 Guest `STATE_ROOT` | 原生 `users.json`、Host 打包、Lima copy、Guest 临时解包、必需目录和配置转换 | **已修复**。`--check-only` 只写临时目录，缺文件、传输或解包失败不会改 Guest 状态。 |
| `deploy/lima/verify-mini-b2-active.sh` | 无 | 活动态、health、可选长任务证据 | **无需修改**，只读验证；`--skip-long-task` 明确为 partial。 |
| `deploy/lima/verify-mini-b2-shadow.sh` | 24：创建临时隔离探针文件，30–31 删除 | 工具、env、shadow state、sandbox 测试 | **无需修改**。临时探针在网络检查前已清理，不改变部署或用户持久状态。 |

## 新增保护证据

- 影子 Guest：注入 `npm ci` 失败，活动 App 标记和现役 env 均保持原值；正例才切换候选。
- 正向同步：缺原生 `users.json` 时非零退出，Guest 运行态哨兵不变；正例 dry-run 真复制并解包。
- 反向同步：缺 VM `users.json` 时非零退出，原生目录哨兵不变；正例真归档、复制、解包并执行 `rsync -n`。
- 窗口闸门：正向/反向同步 dry-run 任一失败，marker 与服务状态哨兵保持不变。
- plist：注入 `plutil` 失败，四份现役 LaunchAgent plist 保持原内容，`launchctl` 未被调用。
- ai-memory：候选版本不符时，macOS 与 Linux 两处现役二进制均保持原内容。

## 仍需窗口侧保留的边界

1. dry-run 不能保证正式执行时不会发生瞬时磁盘、网络或进程管理故障；窗口仍必须保留站外
   回滚包和失败即回滚纪律。
2. `launchctl bootstrap`、`systemctl start` 和真实 healthz 是运行态动作，没有等价的无副作用
   预演；本轮只确保它们之前不存在可提前发现而未检查的确定性前提。
3. 本审计不代表执行了任何生产脚本。本轮没有运行 `limactl`、`launchctl`、`systemctl`、
   cutover、rollback 或状态同步的生产实例。
