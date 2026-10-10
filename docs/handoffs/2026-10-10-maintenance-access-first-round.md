# 运维入口与隧道监测首轮修复 · 发布记录与交接

## 2026-10-10 用户授权发布

用户在本轮交接后明确授权 codex 更新记忆、提交、推送及部署。本次按下列 19 文件精确并集收口，包括已验证的昨日模型目录恢复补丁；版本统一为 `v1.69.1`，行为契约统一为 `2026-10-10.1`。执行范围为香港控制面与 dev198，共享库经静止闸门后 Bridge + Runner Worker 双重启；不为本轮修复重建或割接 Mini VM，不升级 FRP、不改网络路由或凭据。

以下“已完成与未部署边界”及测试/现场记录是授权发布前的基线，不代表授权后最终状态。发布结果与实际提交、回滚位置另行记载，不以旧快照替代上线后的回读。

## 已完成与未部署边界

- 本地项目 `/Users/rayman.chen/mycc/2-Projects/feishu-grok-bridge`，分支 `main`，基线 `2035a53007d678828a534813a12f47d766ac60c3`。
- 管理员 Air 的 SSH 入口配置已实际生效，候选配置先验证真实登录与机器身份，再原子替换；其他 Host 配置未改。
- 监控、告警与只读验收工具已在本地完成，尚未提交、推送或部署。生产控制面仍为 `v1.69.0`，不能把本地 `v1.69.1` 写进生产元数据。
- 没有重启 dev198 Bridge、Runner Worker、frpc、香港 frps 或控制面。没有修改 dev198 有线优先路由、Wi-Fi 状态、租户模型、凭据、工作区或记忆；Mini VM 未升级。
- 昨日模型目录恢复补丁仍保留，本轮不覆盖、不回退。两项可在同一待发布 `v1.69.1` 收口，行为契约以本轮 `2026-10-10.1` 为准。

## SSH 入口实际变更

| 别名 | 当前路径 | 用途 |
|---|---|---|
| `dev198` | 独立 Mesh，等价于 `dev198-mesh` | 默认运维 |
| `dev198-jump` | `mini-mesh` → dev198 有线地址 | 第二运维入口 |
| `dev198-frp` | 原香港 FRP 公网地址与 22198 端口 | 保留旧入口 |

新前两条独立于香港 FRP，但不能宣称它们与 Mesh 本身无共同依赖。公网旧入口完整保留，不删除、不换密钥。

私有回滚证据在管理员 Air：`/Users/rayman.chen/.ssh/h-maintenance-20261010-RlmTOo/config.before`，目录 `0700`、文件 `0600`。整份 SSH 配置不进 Git、不复制到执行机、云端或租户目录。

- 原配置 SHA256：`fe33ead2816349b3bcdc8e3f47f04175114c0b1efba57b7ffdbf88df02f7d729`。
- 已安装配置 SHA256：`c01d0b72013eb6035f97568f0e3954b41e5089420fbdf7420fc2d530a50cbad3`。
- 候选配置验收时两条必需入口均登录到实际 dev198，healthz 显示 18/18 Bot connected；Bridge PID `3754860`、Runner PID `3755282` 与变更前一致。

## 监测与告警修复

控制面探针：

- 默认每 60 秒一次，连续 3 次实测失败才确认断开，连续 2 次成功才确认恢复。
- 最新样本 `lastProbeOk`、防抖确认态 `ok/confirmedOk`、`status` 与新鲜度 `fresh` 分开。
- 首次失败与确认断开时间分开，避免把监控确认时刻当真实故障起点。
- 已确认断开的失败计数保留独立检查点，恢复途中一次失败不会因当前连续失败数变小而误报未知。
- 旧样本过期、执行异常、错误配置都明确为未知；不得用默认零值或旧绿色样本当新证据。
- 配置在构造探针时读取，避免 ESM 静态 import 早于环境文件导致配置不生效。
- SSH banner 分片不能误判，TCP 连上但没有 SSH banner 不能判活；并发调用不重复探测。

执行面告警：

- 通道实测故障与监测数据不可用分流；连续 3 次取不到有效监测数据另发橙色提醒。
- 恢复卡要求新鲜、字段齐全、连续成功达到门限；不由单次成功或旧格式 `ok=true` 触发。
- 删除“用户侧不受影响”与默认重启 FRP 的硬编码建议。业务、模型和其他转发影响未核实就明确写未核实。
- 断开与恢复卡标题明确限定为“公网运维通道”；不能因香港 FRP 失败就把所有运维入口说成已断开。
- 改为独立 Mesh 优先；云端只验证香港侧反向 SSH 协议握手，不宣称管理员公网登录或 Mesh 备用已验收。
- 备用实时状态明确“云端未核验”，不硬编码绿色。新增管理员侧只读工具真实认证登录并核对身份，现场结果有时间戳；首轮不新增常驻 SSH 采集器或复制密钥到云端。
- 告警状态写入采用原子替换、`0600`，同一状态的并发读取/发送串行化。

## 只读现场验收

```bash
node ops/check-maintenance-access.mjs --expected-host chuan-HP
```

可选 `--ssh-config <候选文件>` 验候选配置，不替换原配置；工具不会启动、停止、重启、部署、同步文件、调用模型或发送飞书消息。

JSON 分别输出配置是否取得、是否真正尝试登录、认证与身份结果、业务健康是否核实，以及“取不到”和“值不对”两类计数。两条必需独立入口通过才 `ready=true`；公网旧入口失败不能伪装为全部路径可用，也不阻断独立入口通过。

候选配置安装时三条入口均曾真实登录通过。2026-10-10 16:32 CST 使用最终工具和严格主机密钥校验再测：`dev198`、`dev198-jump` 均认证并核对到同一 dev198，连接快照均为 18/18；`dev198-frp` 此次连接未取得，返回 `SSH_CONNECTION_UNAVAILABLE`。因此 `ready=true`、`allRoutesAvailable=false`、`available=2`、`snapshotUnavailable=1`、`criterionMismatch=0`。不能拿较早全绿覆盖最新失败，也不能把公网仍失败写成底层故障已根治。

同次 dev198 只读复核：Bridge PID `3754860`、Runner PID `3755282`、frpc PID `177802` 与修改前一致，服务启动时间未变化；有线默认路由 metric `100`、Wi-Fi metric `600`，未改网卡或路由。`healthz` 的 18/18 connected 仅证明飞书连接快照，本轮没有额外调用模型，不用它推断全部业务正常。生产行为契约仍为 `2026-09-06.1`，新契约尚未发布。

香港只读复核：frps PID `799`、h-control PID `1821916` 和启动时间均未变。依据 h-control 的实际监听 socket 取得回环 `18790` 的健康快照，版本仍为 `v1.69.0`；旧探针返回 `ok=true`、`consecutiveFails=2`、`lastError=ECONNREFUSED`，最后采样为 `2026-10-10T08:30:04.830Z`。这是旧防抖确认态，不可解释为最新采样成功。一次旧端口假设未取到健康数据，未用该失败推断控制面故障；最终结果以 PID 所属监听 socket 的回读为准。

## 已执行的本地验证

所有退出码直接捕获对应命令，不采用外层工具通知码。最终源码全量回归在卡片标题范围与默认轮询常量接线修正后重新执行。

| 命令/检查 | 真实退出码 | 结果 |
|---|---:|---|
| 四组新专项 `node --test` | 0 | 31/31，skipped 0；含真控制面 HTTP、完整远端 Python 执行 |
| 旧手写 `node test/tunnel-alert.test.mjs` | 0 | 11/11；非 TAP，不并入 TAP 汇总 |
| `npm run test:runtime` | 0 | 28/28，skipped 0 |
| `npm run test:mini-ab` | 0 | 65/65，skipped 0 |
| `npm run test:uncovered-batch` | 0 | 536/536，skipped 0 |
| `npm run test:control-plane-legacy` | 0 | 145/145，skipped 0 |
| 最终 `npm test` | 0 | 19 个 TAP 子套件合计 1552 pass / 0 fail / 0 not ok，逐子套件 skipped 全 0 |
| 逐文件 `node --check` | 0 | 14 个改动/新增 JavaScript 文件逐一执行 |
| `git diff --check` | 0 | 无空白问题 |
| 最终工具真实 SSH 三入口检查 | 0 | 两条必需入口通过，旧 FRP 未通过；非全路径可用 |

全量 TAP 子套件实际通过数：`22/8/16/52/21/455/11/38/3/4/4/16/24/95/9/536/28/65/145`。逐一从日志汇总；新增维护入口、完整 Python、探针、状态机和真实 HTTP 测试在全量中确实执行，不是仅出现在命令行文本中。

负向注入全部在 `/tmp` 独立代码副本进行，不改主工作树或生产。16/16 个真缺陷注入均让指定测试的同一条 `not ok` 记录变红；每次还原后 SHA256 与原副本一致，原工作树代码校验和始终未变。覆盖：三失败门、两成功门、新鲜度、执行失败与实测失败分流、一分钟默认值、备用未核验、缺键、控制面拒绝、监测不可用阈值、被打断的恢复、并发发送串行化、卡片公网范围、SSH 路由前置门、非首位备用身份、业务缺字段、远端只读保护。最后一项注入真实写入，Python 审计钩子拦截，模拟服务哨兵仍保持 active。

另用私有临时候选 SSH 配置把主入口改回公网依赖：真实工具 exit `1`，精确返回 `UNEXPECTED_MAINTENANCE_ROUTE`、`loginAttempted=false`；闸门后未尝试主入口登录，正式 SSH 配置 SHA256 保持本轮安装值。临时候选已移除。

本轮证据目录：`/tmp/h-maintenance-validation-20261010-ORWnpP/`，含最终全量日志、各专项真实退出码、结构化汇总、16 项负向证据和 SSH/服务快照。可复跑的隔离负向驱动在 `/tmp/h-maintenance-negative-check.mjs`，不属于提交清单。临时目录不是长期存档，交接正文保留已核实结果。

## 应提交范围

本轮新增/修改：

```text
.env.example
README.md
bridge.mjs
control-plane/lib/tunnel-probe.mjs
control-plane/lib/version.mjs
control-plane/test/tunnel-probe.test.mjs
control-plane/test/tunnel-status-routes.test.mjs
lib/bot-behavior-contract.mjs
lib/tunnel-alert.mjs
ops/check-maintenance-access.mjs
package.json
test/maintenance-access.test.mjs
test/tunnel-alert.test.mjs
test/tunnel-alert-state.test.mjs
docs/handoffs/2026-10-10-maintenance-access-first-round.md
```

同时保留昨日模型补丁及其测试/交接：

```text
lib/grok-runner.mjs
lib/task-failure.mjs
test/grok-model-catalog-recovery.test.mjs
docs/handoffs/2026-10-09-grok-model-catalog-recovery.md
```

共享的版本、契约和 package.json 以当前工作树为准，不能按昨日交接覆盖回去。CC 提交前核对精确并集，禁止 `git add .`、`git add -A`、`git reset --hard`、`git clean`。SSH 私有配置与回滚副本不在提交范围。

## 发布前置（本轮未执行应用发布）

1. 对完整变更重跑专项、运行时、Mini A/B、控制面测试和全量；新增测试均已登记进 `npm test`，不能只跑未入套件的专项。
2. 控制面路由必须真起隔离服务、真发 HTTP 请求，覆盖鉴权、最新失败与确认态分离、三失败、两成功；不能用源码文本断言代替。
3. 做负向注入，点名对应测试变红，还原后 SHA256 一致。不得故意破坏生产公网线路或密钥。
4. 用户批准应用维护窗口后，控制面先发布 schemaVersion 2，并在生产机隔离实例验证。备份放 `/srv/h-control-backups/`，不能伪写版本。
5. 执行面共享库发布走现有安全闸门和部署脚本，不裸重启、不绕在途检查。只读现场检查工具不需要业务重启；告警新代码需要正式发布才生效。
6. 发布后分别回读版本、行为契约、真实健康、通知收件人和告警 ACK。只向既定管理员验收，不向所有租户发送运维测试消息。
7. 不扩大本轮为 FRP 升级、云迁移、网络接口切换、语音迁移、模型变更或凭据轮换。

控制面配置：

```dotenv
H_TUNNEL_PROBE_INTERVAL_MS=60000
H_TUNNEL_PROBE_FAILS=3
H_TUNNEL_PROBE_RECOVERIES=2
H_TUNNEL_PROBE_STALE_MS=180000
```

执行面配置：

```dotenv
TUNNEL_ALERT_INTERVAL_MS=60000
H_TUNNEL_ALERT_UNAVAILABLE_FAILS=3
```

显式旧环境值会覆盖新默认。修改软件不等于环境参数已更新；本轮没有手工修改生产环境文件。

## 回滚

- SSH 即时备用已保留为 `dev198-frp`，无需删除新入口即可使用原公网通道。需要恢复默认别名时只回退该 Host 的地址/端口，并保留已修正的有线跳板；不默认恢复历史 Wi-Fi 跳板风险。
- 对整份 SSH 配置回滚前先确认当前 SHA 与本轮记录一致。若已有人修改，停下按 Host 块对撞，不用整份备份覆盖他人新增项。
- 监控代码回退上一版本仍走安全发布流程。告警持久状态兼容旧基本字段，不删除历史状态、Outbox、用户工作区或记忆。
- 回滚不修改有线优先配置、不换密钥、不改变 owner Bot 归属。

## 诚实边界

- SSH 入口已生效；监控/告警代码未部署，不能称生产已经一分钟采样或已经显示新卡片。
- 没在生产故意触发 FRP 断线；故障和恢复分支的本轮证据来自隔离 TCP/HTTP 测试与本地负向注入。
- 云端不实时探测管理员备用入口，现场工具已提供并真跑；持续外部备用观测留待另行明确范围。
- 公网断线更底层责任尚未最终确定，不能把本轮运维加固等同于阿里云/运营商/公司出口根因已修复。

## 授权发布最终结果 · 2026-10-10 17:05 CST

### 提交与生产版本

- 功能发布提交：`359a118bd849d85e6a2b0da30f653dcf84128b67`，`main` 已推送，远端同 SHA；精确 19 文件、1544+/81-，没有提交四个排除目录、私有 SSH 配置、生产环境文件或用户数据。
- 香港控制面 `v1.69.1`，生产 Node `v22.22.2`；线上 52 个运行文件与源提交逐一匹配，公网 release `in_sync`、`mismatchCount=0`。fileSetHash：`539dd9ba3f29ae42c98cfa0bdd0b89e5779890cf4aade1bafe09702baf634517`。
- 控制面重启前在生产机隔离环境真起服务、真 HTTP 验证：13/13，skipped 0；96 个候选 MJS 逐文件语法通过。临时 DATA_DIR、合成 token/用户、临时 HOME，加载器阻止读取生产 `.env`，未复制生产用户数据。
- dev198 经在途、队列、Outbox、follow-up 全零及至少 60 秒静默后，由 `LC_ALL=C WORKER_RESTART_NOW=1 ops/deploy-sites.sh dev198` 完成安全双重启。Bridge 新 PID `2645486`（16:54:40）、Runner 新 PID `2645932`（16:54:49）；没有 force 或杀用户任务。
- dev198 Git HEAD、deploy meta、healthz 版本和 worker-deployed-commit 对撞为发布提交；契约 `2026-10-10.1`、18/18 App connected、Runner registeredApps=18。最终队列/Runner pending·active·children/Outbox pending·retrying 全 0。
- deploy meta `dirty=false` 的证据：排除 owner 工作区等约定目录后，692 个 tracked 文件 0 不一致/0 缺失；404 个额外文件逐一归类且未知项 0，合计 1096 与 fileCount 一致。额外文件含旧日志、历史回滚/代码/环境备份、既有运维辅助文件、控制面子树依赖与私有脱敏词表；没有清理或把这些旧文件提交。
- Mini 本轮没有升级或重启。只读回读为 `37e6db55747053172c441ce2053300f93c59a33a`、deployedAt `2026-08-13T09:29:00.822Z`、dirty=false、executionSite=mini、1/1 connected；不能说两执行站同版本。

### 真实消息与模型验收

- Owner Bot 仅向绑定管理员发上线验收卡，飞书返回并实际回读 `om_x100b63abafd880a0c29fef766575b3c`。没有向其他租户或群聊广播。
- 产品专家请求 `post-release-359a118-1791622675602` completed，2/2 probe ok；消息 ID 为 `om_x100b63abaf23aca4b2c2afd19c6b23d`、`om_x100b63abaf2e80a0b3197fe77d5944c`。`expectText` 留空，仅验模型执行、通道与 ACK，不用固定措辞冒充送达证据。
- 两任务 task_begin 与配对 task_end 均为 `grok-4.7`、ok=true，实际耗时 9950ms / 9668ms。Outbox 与 TaskSessionLog 的两条 delivery_acked 同 messageId，两个 task_completed 均晚于各自 ACK。
- 新告警模块已从真实控制面取得 schemaVersion=2 数据并判 healthy；隔离状态文件下 runOnce 正常不发故障卡。这里不是模拟生产故障，也不表示已在生产触发目录自动恢复分支。
- 最终三条 SSH 入口均真实认证成功、身份/site 一致，三份连接快照均 18/18。16:32 的 FRP 失败记录仍保留；随后恢复不能证明底层抖动根因已消失。

### 回滚与边界

- 控制面代码站外回滚点：`/srv/h-control-backups/app-20261010-164934-maintenance`；旧两份运行文件、旧 provenance、服务/环境哈希及 SHA256SUMS 已保存，部署脚本在失败时恢复旧文件并重启控制面。
- Provenance 独立回滚点：`/srv/h-control/backups/20261010-164940-h-control-v1.69.1`，由既有 attest 工具创建；不把该目录当现役 app。
- dev198 代码回滚点：`/home/chuan/local/h-maintenance-rollback-20261010-165018`，保存部署前已提交代码包、原 meta、worker commit、服务信息与环境哈希；代码包不含 owner workspace，没有复制凭据。业务失败时只回退对应代码/运行元数据，仍需安全双重启，不能恢复旧用户会话、Outbox、授权或记忆。
- 两端 `.env` 哈希发布前后相同；frpc PID `177802`、frps PID `799` 未变。未升级 FRP、切换网卡路由、迁移 owner 或轮换凭据。
- 本轮成功后未在生产触发回滚，也未故意断 FRP；不以“有回滚包”冒充“真机回滚已跑”。共享记忆另存管理员 Air 的 `0-System`，不写到租户工作区。

### 发布过程保留的失败证据

- 首次云端隔离夹具漏了 fs facade 的 default 导出，测试真实 exit 1；这发生在生产文件覆盖前。补齐夹具后 13/13 全绿，没有改业务源码或跳过测试。
- 一次窗口编排在 `/tmp` 中用相对部署路径，退出 127、部署脚本未执行；随后从项目目录运行。保留“未执行”证据，不把它记成部署结果。
- macOS Bash 在 UTF-8 locale 下将 `$worker_reason）` 的非 ASCII 尾部并入变量名，部署脚本在第一次 restart 前 exit 1。当时两旧服务 PID 均未变；隔离复现同表达式为当前 locale exit 127 / `LC_ALL=C` exit 0，采用 C locale 后正式部署 exit 0。源码、meta 曾已更新但进程尚未更新，该中间态没有冒充上线。
- 轨迹的 task_end 不重复 sessionKey，验证必须先由 task_begin 找 taskId 再配对终态；TaskSessionLog 的 messageId 在 payload 内，不在顶层。最终按真实 schema 对撞，不把取错字段的空结果当业务失败。
- 第一版额外文件分类未涵盖历史备份与子树依赖，闭合检查真实 exit 1；确认完整类别及既有 gitignore 脱敏词表后重验 exit 0，不删除旧证据来制造干净版本。

最终发布证据目录：`/tmp/h-maintenance-release-20261010-4IrYwv/`。后续仅记录/交接的文档提交不再次重启生产；生产源版本仍以以上功能提交为准。
