# Mini B2 · 从活动 `1d5ccc5` 升级到 `2eb827d` 的维护窗口方案

> 状态：**仅方案与验证工具已准备，本轮没有执行任何 `limactl`、`systemctl`、
> `launchctl`、服务重启、状态同步或割接动作。**

## 1. 目标与边界

- 目标 Bot：Mini 上的 AI 专家测试 Bot；owner Bot 永远留在 dev198。
- 当前活动 VM：`1d5ccc53872ccd3cb642b468831bf2f58cc7aeb9`、`dirty=false`。
- 目标部署提交：`2eb827dd8aaabee6f5f9e3223d47abe85f6f45a0`。
- `2eb827d` 已包含：
  - `4947889` 的 17 个持久状态路径强制落到 `/srv/h-platform/workspace`；
  - 影子安装与影子验证的 fail-closed 空闸门修复。
- 当前运行时 17 个键已经热修正确，因此本次升级不是线上止血；必须挑低峰，失败立即回原生。
- Mini 不得直连 GitHub。所有代码由 Air `git archive` 后经 `scp mini-pub` 送入。
- 禁止覆盖或删除：
  - `~/local/h-mini-b2-source-1d5ccc53872c`
  - `~/local/h-mini-b2-source-49478898d062`
  - 任何 `h-mini-b2-rollback-*` 历史目录。

## 2. Air 构建精确的 `2eb827d` 影子源

以下命令在 Air 执行。归档只取 Git 对象，不包含工作树脏文件、`.env`、运行数据或凭据。

```bash
set -euo pipefail
REPO=/Users/rayman.chen/mycc/2-Projects/feishu-grok-bridge
COMMIT=2eb827dd8aaabee6f5f9e3223d47abe85f6f45a0
SHORT=${COMMIT:0:12}
ARCHIVE=/tmp/h-mini-b2-source-$SHORT.tar.gz

test "$(git -C "$REPO" rev-parse 2eb827d)" = "$COMMIT"
git -C "$REPO" archive --format=tar.gz --output="$ARCHIVE" "$COMMIT"
shasum -a 256 "$ARCHIVE" > "$ARCHIVE.sha256"
git -C "$REPO" ls-tree -r --name-only "$COMMIT" > "/tmp/h-mini-b2-source-$SHORT.files"

ssh mini-pub "test ! -e \"\$HOME/local/h-mini-b2-source-$SHORT\""
scp "$ARCHIVE" "$ARCHIVE.sha256" mini-pub:/tmp/
ssh mini-pub "
  set -euo pipefail
  cd /tmp
  shasum -a 256 -c h-mini-b2-source-$SHORT.tar.gz.sha256
  target=\"\$HOME/local/h-mini-b2-source-$SHORT\"
  mkdir -m 700 \"\$target\"
  tar -xzf h-mini-b2-source-$SHORT.tar.gz -C \"\$target\"
  test -f \"\$target/deploy/lima/assert-mini-b2-shadow-state.sh\"
  test -f \"\$target/deploy/lima/render-mini-b2-env.mjs\"
  test -f \"\$target/deploy/lima/install-mini-b2-shadow.sh\"
  test -f \"\$target/deploy/lima/verify-mini-b2-shadow.sh\"
  find \"\$target\" -name '._*' -print -quit | grep -q . && exit 1 || true
"
```

验收记录至少保留：完整 SHA、归档 SHA-256、远端目录、文件数，以及以下四个文件的
Air/Mini 哈希对撞：

```bash
deploy/lima/assert-mini-b2-shadow-state.sh
deploy/lima/render-mini-b2-env.mjs
deploy/lima/install-mini-b2-shadow.sh
deploy/lima/verify-mini-b2-shadow.sh
```

## 3. 单独准备已割接态验证工具

`2eb827d` 是部署 payload；本轮新增的 `verify-mini-b2-active.sh` 属于运维验证工具，需在其
提交后从 Air 单独归档并送到 Mini，不能手工拼接进 `2eb827d` 部署目录后再宣称 deploy meta
仍是纯净的 `2eb827d`。

```bash
set -euo pipefail
REPO=/Users/rayman.chen/mycc/2-Projects/feishu-grok-bridge
OPS_COMMIT=<包含 verify-mini-b2-active.sh 的完整提交 SHA>
OPS_SHORT=${OPS_COMMIT:0:12}
OPS_ARCHIVE=/tmp/h-mini-b2-verifier-$OPS_SHORT.tar.gz

git -C "$REPO" archive --format=tar.gz --output="$OPS_ARCHIVE" "$OPS_COMMIT" \
  deploy/lima/verify-mini-b2-active.sh \
  deploy/lima/assert-mini-b2-active-state.sh \
  deploy/lima/preflight-mini-b2-upgrade.sh
scp "$OPS_ARCHIVE" mini-pub:/tmp/
ssh mini-pub "
  set -euo pipefail
  target=\"\$HOME/local/h-mini-b2-verifier-$OPS_SHORT\"
  test ! -e \"\$target\"
  mkdir -m 700 \"\$target\"
  tar -xzf /tmp/h-mini-b2-verifier-$OPS_SHORT.tar.gz -C \"\$target\"
  chmod 755 \"\$target/deploy/lima/verify-mini-b2-active.sh\" \
    \"\$target/deploy/lima/assert-mini-b2-active-state.sh\" \
    \"\$target/deploy/lima/preflight-mini-b2-upgrade.sh\"
"
```

验证工具目录不进入 VM app，不修改 deploy meta，也不覆盖任何 commit 级部署源。

## 4. 割接前静止判据

所有条件必须同时成立；任一不成立，取消窗口，不进入回迁或安装：

1. Mini healthz：`ok=true`、`connected=true`、`executionSite=mini`。
2. 目标 Bot 唯一且 connected，`lastError=null`，owner 不在 Mini。
3. `queueDepthTotal=0`、`activeSessions=0`、`liveGrokSessions=0`。
4. Delivery Outbox：`pending=0`、`retrying=0`。
5. Runner：connected，`pending=0`、`active=0`、`children=0`、`leases=0`。
6. Orphan Recovery：`total=0`。
7. 控制面租约只允许目标 App 位于 Mini 一个站点；与 dev198 App 集合交集为 0。
8. 活动 deploy meta 必须如实为 `1d5ccc5`、`dirty=false`；禁止提前改成目标版本。
9. `/srv/h-platform/config/mini-b2.env` 的 17 个持久键全部位于
   `/srv/h-platform/workspace`。
10. 飞书当前没有尚未完成的用户任务、授权续跑或待补发消息。

健康计数必须取窗口开始后的新快照，禁止拿历史日志或累计总数代替当前状态。

窗口当天先运行只读 dry-run，把十条判据一次性保存为结构化 JSON；脚本只读取 Mini healthz、
VM 内状态，以及控制面的目标 App 租约和 `/internal/users` 站点登记，不调用任何启动、停止、
重启、状态同步或割接动作。dev198 healthz 只监听其本机 loopback，禁止为了预检把它暴露到局域网；
dev198/Mini 的应有 App 集合统一从控制面登记计算：

```bash
OPS_ROOT="$HOME/local/h-mini-b2-verifier-<ops-sha12>"
EVIDENCE_DIR="<第 5 节已建立的站外回滚目录>/evidence"
test -d "$EVIDENCE_DIR"
set +e
"$OPS_ROOT/deploy/lima/preflight-mini-b2-upgrade.sh" \
  --expected-commit 1d5ccc53872ccd3cb642b468831bf2f58cc7aeb9 \
  --target-app-id <AI专家AppID> \
  --target-uid <AI专家UID> \
  --owner-app-id <owner-AppID> \
  --target-source-root "$HOME/local/h-mini-b2-source-2eb827dd8aaa" \
  > "$EVIDENCE_DIR/preflight-before.json"
PREFLIGHT_EXIT=$?
set -e
test "$PREFLIGHT_EXIT" -eq 0
```

`--target-source-root` 必须指向第 2 节建立的**升级目标** commit 级源目录。持久键的双源对撞
比的是目标版本的 `render-mini-b2-env.mjs`，**不是活动 VM 里那份**——活动版正是要被替换掉
的版本。2026-08-05 首次真机 dry-run 就栽在这里：VM 的 `1d5ccc5` renderer 只有 25 个
override、一个持久键都不钉，于是 `rendererCount=0`、`checkerOnly` 是全部 17 个键，这条判据
在升级前必然红。目标 renderer 在 Mini **宿主**执行（对 `/dev/null` 输入只做纯路径计算，
不读 VM 文件系统）；非交互 ssh 的 PATH 常没有 node，脚本会依次尝试 `H_B2_NODE_BIN`、当前
PATH、登录 shell，三条都拿不到就 fail-loud。

输出中的 `criteria` 必须恰好包含 `criterion01` 至 `criterion10` 十项且顶层 `ok=true`。
失败项会同时给出当次 `current` 和精确错误；缺键与值不符是两种不同错误，不能把上游字段改名
误判成空闲。`snapshotExitCodes` 的 `miniHealth`、`guestAndControl`、`targetRenderer` 必须全为 0，
证明 Mini healthz、VM 状态、控制面和目标 renderer 四路快照都真取到；`targetRenderer` 非 0 时
criterion09 只报 `target renderer snapshot unavailable: exit <code>`，不得写成两源键表不一致
——空的 renderer 集合会让 `checkerOnly` 变成全部 17 个键，读起来像目标版本一个键都不钉。`criterion07` 还必须证明：Mini healthz 的
`apps` 键集等于控制面所有 `active && executionSite==='mini'` 的 App 集合，并与控制面 dev198
集合无交集；owner App 不得出现在 Mini 集合中。

## 5. 站外回滚包

本次需要两个独立目录，均位于部署根、仓库和 commit 级源目录之外：

```text
~/local/h-mini-b2-rollback-<timestamp>-pre-upgrade-to-native/
~/local/h-mini-b2-rollback-<timestamp>-pre-recutover-to-vm/
```

目录权限 700；配置、状态包和校验文件权限 600。每个目录至少包含：

```text
SHA256SUMS
config/
  native.env
  native.deploy-meta.json
  native.users.json
  native.accounts.json                 # 存在才收
  vm.deploy-meta.json
  vm.mini-b2.env
evidence/
  source-commit.txt
  source-critical-files.sha256
  health-before.json
  placement-before.json
  durable-paths-before.txt
  cutover-started-at.txt               # cutover 脚本写
launchd/
  com.hplatform.mini-bot.bridge.plist
  com.hplatform.mini-bot.runner.plist
  com.hplatform.mini-b2-health.plist
  com.hplatform.mini-b2-lima.plist
  com.hplatform.memory.*.plist
state/
  native-state-before.tar.gz
  vm-state-pre-rollback.tar.gz          # rollback 的 reverse sync 写
```

注意：`vm.mini-b2.env` 和 `native.env` 含敏感配置，只保存到 600 的站外回滚目录，不打印、
不传进聊天、不进入 Git。生成 `SHA256SUMS` 后必须执行一次 `shasum -a 256 -c`。

两个 B2 专属 LaunchAgent 不只是备份文件，还必须把窗口前后的加载/启用状态写入
`evidence/launchd-state-before.txt` 与对应的回迁、重割接回读记录：

- `com.hplatform.mini-b2-lima`：回迁原生和重新割接期间都应保持 **enabled + loaded**。
  它只负责保证 Lima VM 可启动，状态同步和影子重建都依赖 VM 在线；不能因为业务暂由原生承载
  就把 VM 自启入口一起关掉。
- `com.hplatform.mini-b2-health`：回迁原生后应为 **disabled + unloaded**，避免健康隧道继续抢占
  `18775`；重新割接到 VM 后应为 **enabled + loaded**，并由它提供 VM healthz 的本机转发。

若实际状态与以上期望不符，先停止窗口并查明是谁改变了 LaunchAgent；不得只凭 healthz 可访问
就跳过该证据，因为残留隧道和错误自启状态都可能制造“看起来正常”的假象。

## 6. 维护窗口执行顺序

> 🔴 **窗口内每一条命令都必须显式 `export NODE_BIN=<绝对路径>`。**
> 非交互 ssh（`ssh mini-pub "..."`）的 PATH 里**没有 node**，而 `install-mini-bot.sh` 用
> `NODE_BIN=${NODE_BIN:-$(command -v node)}` 找它、找不到就 fail。**这一步排在
> 「停 VM 服务 + 删 marker」之后**，所以它失败＝VM 已下线而原生没起来，租户直接无服务。
> 2026-08-05 真机窗口就是这么造成 **19:12:48–19:14:18、90 秒**的计划外停服。
> 取值不要猜：读回滚包里备份的 `launchd/com.hplatform.mini-bot.bridge.plist`，
> 它的 `PATH` 里 `dirname(NODE_BIN)` 就是上一次能跑起来的那个（本机实测
> `/Users/rayman.chen/.local/bin/node`）。
> 只有 `install-mini-b2-shadow.sh` / `verify-mini-b2-shadow.sh` 的 node 调用在
> `limactl shell` 内（Guest 的 PATH 有 node），`sync-mini-b2-state.sh` 与
> `cutover-mini-b2.sh` 不依赖 node——但统一 export 最省事，别逐个记。

### 6.1 先从活动 VM 安全回迁到原生

使用目标新源中的回滚器，显式传 `PROJECT_ROOT`、`NODE_BIN` 和第一个回滚目录：

```bash
export PROJECT_ROOT="$HOME/local/h-mini-b2-source-2eb827dd8aaa"
export H_B2_ROLLBACK_DIR="$HOME/local/h-mini-b2-rollback-<timestamp>-pre-upgrade-to-native"
export NODE_BIN=/Users/rayman.chen/.local/bin/node   # 见上方红框，禁止依赖 PATH
"$PROJECT_ROOT/deploy/lima/rollback-mini-b2.sh" --confirm-rollback
```

若仍在 `Mini Bot install failed: node executable not found` 处失败：此时 VM 已停、marker
已删、reverse sync 已完成，**不要重跑整个回滚器**（会重复 reverse sync）。补跑最后两步即可：

```bash
export NODE_BIN=/Users/rayman.chen/.local/bin/node
PROJECT_ROOT="$HOME/local/h-platform-mini-bot" \
  "$PROJECT_ROOT/deploy/launchd/install-mini-bot.sh"
curl -fsS --noproxy 127.0.0.1 http://127.0.0.1:18775/healthz   # 原生判据
```

回迁成功判据：原生 healthz connected、目标 Bot 可用、VM marker absent、VM Bridge/Runner
inactive、最新 VM 状态已归档并同步回原生。失败时停止操作，禁止在状态回迁不完整时继续安装。

### 6.2 在原生承载期间重建影子 VM

```bash
export PROJECT_ROOT="$HOME/local/h-mini-b2-source-2eb827dd8aaa"
export H_DEPLOY_COMMIT=2eb827dd8aaabee6f5f9e3223d47abe85f6f45a0
export H_DEPLOY_BRANCH=codex/h-mini-ab-poc
export H_DEPLOY_SOURCE_HOST=RaymanMacBook-Air
export NODE_BIN=/Users/rayman.chen/.local/bin/node

"$PROJECT_ROOT/deploy/lima/install-mini-b2-shadow.sh"
"$PROJECT_ROOT/deploy/lima/sync-mini-b2-state.sh" shadow
"$PROJECT_ROOT/deploy/lima/verify-mini-b2-shadow.sh"
```

安装后必须真写并回读 `/opt/h-platform/app/.deploy-meta.json`；禁止只执行 `--check` 代替写入。
确认 commit=`2eb827d...`、dirty=false，并再次运行 manifest `--check`。

### 6.3 建立第二个回滚包后重新割接

原生再次满足静止判据后，新建第二个站外回滚目录及 `evidence/`，再执行：

```bash
export PROJECT_ROOT="$HOME/local/h-mini-b2-source-2eb827dd8aaa"
export H_B2_ROLLBACK_DIR="$HOME/local/h-mini-b2-rollback-<timestamp>-pre-recutover-to-vm"
export NODE_BIN=/Users/rayman.chen/.local/bin/node
"$PROJECT_ROOT/deploy/lima/cutover-mini-b2.sh" --confirm-cutover
```

任何一步失败，立即使用同一个 `PROJECT_ROOT` 和第二个回滚目录执行
`rollback-mini-b2.sh --confirm-rollback`；禁止临时改 deploy meta 或手工双开长连接。

## 7. 割接后结构化回读

割接完成后先记录验收起点：

```bash
AFTER=$(date -u +%FT%TZ)
```

随后回读：

1. 文件通道：`/opt/h-platform/app/.deploy-meta.json` 为完整 `2eb827d...`、dirty=false。
2. manifest 通道：`write-deploy-meta.mjs --check` 通过。
3. healthz 通道：`deploy.commit` 同一 SHA、dirty=false。
4. 17 个持久键全部位于 `/srv/h-platform/workspace`。
5. marker present；Bridge/Runner active；Runner socket 存在。
6. healthz、目标 App、队列、Outbox、Runner、Orphan 全部通过第 4 节判据。

这些结构化检查由新增的只读验证器统一执行；它不包含 start/stop/restart/launchctl/cutover 动作。

## 8. 真实飞书长任务验收

结构化检查通过后，川哥在 AI 专家 Bot 私聊发送一条明确要求持续分析不少于 130 秒的真实任务。
记录发送前的 `AFTER`，等待：

1. 约 120 秒出现转后台卡。
2. 任务完成后会话底部出现一张新的完成卡。
3. 飞书产生独立完成消息 ID。

完成后在 Mini 执行验证工具：

```bash
OPS_ROOT="$HOME/local/h-mini-b2-verifier-<ops-sha12>"
"$OPS_ROOT/deploy/lima/verify-mini-b2-active.sh" \
  --expected-commit 2eb827dd8aaabee6f5f9e3223d47abe85f6f45a0 \
  --expected-contract 2026-08-04.2 \
  --uid <AI专家UID> \
  --after "$AFTER"
```

若已取得明确 taskId，可附加 `--task-id <taskId>`。验证器会同时检查：

- marker、两个服务、env、17 个路径、deploy meta、manifest 和 Runner socket；
- healthz、目标 App、队列、Outbox、Runner、Orphan；
- TaskSessionLog 的 `task_accepted → background_yielded → delivery_started →
  delivery_acked → task_completed` 顺序；
- `background_yielded.elapsedMs >= 120000`；
- Outbox `acked`、飞书 messageId 存在且与 TaskSessionLog 一致；
- 任务来源确为真实飞书入站，不接受 operator 探针冒充。

只有该脚本输出顶层 `ok=true`，本次升级才可判定完成。

## 9. 真机执行记录（2026-08-05 窗口，本方案已实际跑完）

> 上面的方案文本此前带着一节「本轮明确未执行」，那是**方案撰写时**的状态。窗口执行后它
> 逐条变成假话，故整节替换为下面的执行记录。**计划文档一旦被执行，它的「未做」清单就是
> 待失效资产**——别让它留在原地骗下一个读者。

| 时刻（CST） | 事件 |
|---|---|
| 19:08 | 只读 preflight 十项全绿（`c6cd408` 版，含目标源双源对撞修复） |
| 19:11 | 第一个站外回滚包建成并自校验；launchd 四态留证 |
| **19:12:48** | 回滚器停 VM 服务、删 marker → **计划外停服开始** |
| — | `install-mini-bot.sh` 因 `command -v node` 找不到 node 而 fail |
| **19:14:18** | 显式传 `NODE_BIN` 补跑安装，原生 WS started → **停服结束，共 90 秒** |
| 19:16:34 | 影子安装完成，deploy meta 真写 `2eb827d`/dirty=false/492 文件 |
| 19:18 | 第二个站外回滚包建成；原生 23 项静止判据全过 |
| 19:19:14.9 → 19:19:21.3 | `cutover-mini-b2.sh` 切换，**计划内中断 6.3 秒** |
| 19:21:38 | 三通道回读一致；短任务真 Runner 验收通过（`grok-4.5`） |
| 19:23:50 → 19:30:59 | 真实飞书长任务，`elapsedMs=120014`，`durationMs=428160` |
| 19:31:29 | `verify-mini-b2-active.sh` 顶层 `ok=true`，healthChecks 16/16、longTask 10/10 |

真实 messageId `om_x100b6805a1e2b0acb220a7ae1dd9110`；Outbox `delivery_acked`（11:30:59.420Z）
与 TaskSessionLog `delivery_acked`（11:30:59.427Z）同一 ID，`task_completed`（.432Z）严格
晚于送达确认 5ms。

**事故根因与已落的护栏**：见第 6 节顶部红框。一句话——**闸门后置的失败会把「回滚」本身
变成事故**：`install-mini-bot.sh` 排在「停 VM + 删 marker」之后，它一失败就是两边都没有。
这类脚本的环境前提（这里是 `NODE_BIN`）必须在**动任何状态之前**校验，而不是等用到时才发现。
