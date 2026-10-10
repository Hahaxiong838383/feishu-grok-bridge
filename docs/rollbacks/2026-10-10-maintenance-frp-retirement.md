# 运维去 FRP 依赖：范围、前置核验与回滚

## 授权与前置结论

用户于 2026-10-10 授权先做运维去 FRP，必须先确认其他功能不受连带影响并留回滚点。

只读实测：默认 `dev198`/`dev198-mesh` 为 Mesh，`dev198-jump` 经 `mini-mesh` 走有线地址，均已真实认证并核对到 dev198。部署脚本用 `dev198` 别名，不需要公网 22198。

dev198 frpc 0.61.1 配置有四项：`dev198-ssh` TCP 22198、`dev198-voice` TCP 17443、`dev198-livekit-tcp` TCP 7881、`dev198-livekit-udp` UDP 7882。配置由 root 持有，webServer 管理/热重载接口未开启。删 SSH 再重启整个客户端会连带影响语音，因此本轮不执行。

保护基线：frpc PID 177802、启动 2026-07-26 12:57:37 CST；LiveKit PID 4592；frpc 配置 SHA256 `a93dceedd6827f2ce187cc21e79122aabf55a94f27c15ba36a7a45ea5def4707`。备份不是故障恢复的替代品，发布后要重新核对这些保护项。

## 本轮执行范围

- 运维默认只走两条已认证私网入口；现场工具不读取或连接旧 FRP，旧入口只在 `--include-legacy-frp` 显式诊断时检查。
- dev198 与控制面设 `H_MAINTENANCE_TRANSPORT=mesh`；仅旧 FRP SSH 探针及对应告警逻辑退役。控制面显示 retired/disabled/ok=null，Mesh 实时健康仍为未核验；外部工具的认证结果才是当次运维证据。
- 旧告警历史与最后故障信息保留，不把退役当成“已恢复”。其他平台告警、站点租约、用户工作区/记忆/凭据和模型配置不改。
- 不关 frpc/frps、不改 FRP 配置/防火墙、域名/Nginx、网卡路由或语音组件，不升级 Mini。
- 物理 22198 及既有 `dev198-frp` 别名暂留作有记录的旧备用。不能将逻辑去依赖写成“公网端口已经关闭”。

## 回滚点

代码基线：`b1cf4b8e8e5100bea6a5abe5d91ebd879f225167`；功能生产基线：`359a118bd849d85e6a2b0da30f653dcf84128b67` / 控制面 v1.69.1。

dev198 站外备份：`/home/chuan/local/h-maintenance-frp-retire-rollback-20261010-230638`，0700，保存代码包、bridge.env.before（0600）、部署 meta、worker commit、frpc 服务信息/配置摘要和 SHA256SUMS。代码包不含 owner 工作区，环境文件不下载到 Air 或提交 Git。

控制面站外备份在发布前新建于 `/srv/h-control-backups/`，必须含旧运行文件、旧 provenance、环境文件及对应摘要，具体生成位置记入最终发布结果。

已建立控制面站外回滚点：`/srv/h-control-backups/app-20261010-231615-frp-retire`，旧两份运行文件及 provenance 经 cmp 对撞；环境备份为 0600，目录为 0700。

## 本地验证完成

专项 38/38，旧手写告警 11/11；全量 `npm test` 实际 exit 0，1559 条 TAP 通过、0 fail/0 not ok，19 个子套件 skipped 全 0。通过数逐套件为 `22/8/16/52/21/455/11/38/3/4/4/16/24/95/9/540/28/65/148`；8 个 JavaScript 文件逐一语法通过，diff 检查通过。

9/9 独立副本负向注入均点名相应行为测试变红：退役后仍探测、退役伪装健康、返回绿色 ok、旧告警仍请求香港、控制面退役证据未识别/矛盾未拦、默认仍检查 FRP、备用身份错误未拦、远端新增写入。每次还原后摘要与原副本一致，主工作树源文件未被注入；副作用审计下模拟服务仍 active。

本轮没有更改租户对话行为，契约保持 `2026-10-10.1`；控制面新版本为 `v1.69.2`。发布结果仍须根据线上回读补记，不能以本地测试代替。

## 发布门与影响核对

1. 行为测试真跑 probe、alert、SSH CLI；真实控制面 HTTP 验证退役状态、鉴权、其他 health 字段仍可读，旧探针 TCP 零调用。零命中检查配 frp 正例锚。
2. 在 `/tmp` 独立副本做负向注入；删退役闸门、恢复默认旧入口、把退役伪装为健康等必须让指定测试变红；还原后摘要一致。
3. 独立捕获专项、全量、逐文件语法与 diff 检查退出码，不以外层命令或 grep 退出码代替。
4. 先在 dev198 无在途且静默窗口切换执行面策略，Bridge+Runner 经安全闸门双重启；再发布控制面。这个顺序避免旧执行面将新 retired 状态误报为监测不可用。
5. 只新增/替换环境里的 H_MAINTENANCE_TRANSPORT 一项，非目标键和值逐项保持。长期凭据不轮换。
6. 两条私网入口再真认证；18/18 Bot connected、Runner connected、队列/Outbox 对账；确认 frpc/frps/LiveKit PID、启动时间和 FRP 配置摘要及四项转发保持。
7. HTTP/TLS 可达不等于真实语音通话通过。本轮不制造真实 FRP 断线或通话中断；语音保护证据为未动配置/进程与传输前后对照，不能写成完整通话验收。

## 回滚执行原则

仅策略回滚：在同样的静止窗口把两端 H_MAINTENANCE_TRANSPORT 恢复 frp，使用对应旧代码或兼容的新代码安全重启/回读；不要恢复旧用户会话、授权、Outbox 或记忆。

代码回滚：从以上已推基线恢复本轮精确运行文件并形成新提交，仍走正式部署和安全双重启；控制面恢复旧两份运行文件与 provenance，必要时只恢复该环境键，不盲覆盖后来其他人的配置。

由于 FRP 客户端、服务端和旧 SSH 配置不动，策略回滚不需要重启 FRP，也不需要重建公网 SSH 转发。生产回滚未实际触发的部分必须明确说明。

## 最终发布结果 · 2026-10-10 23:29 CST

- 功能提交 `cccff463b40b144e18cb5b30fff2bbeb98e1f048`，精确 11 文件、237+/20-，已推 `main` 且远端同 SHA。文档收据另行提交，不为文档再次重启生产。
- dev198 经静止闸门 Bridge+Runner 双重启；`FORCE_WORKER_RESTART=1` 仅强制选择立即重启策略，日志中的 `force=0`，没有跳过在途闸门。18/18 connected、Runner connected、队列/Runner pending·active/Outbox pending 全 0；租户契约仍 `2026-10-10.1`。
- 控制面 `v1.69.2`，52 运行文件与源提交对撞；release in_sync，fileSetHash `b05c1b5cc1ffedbc170f6b009a1c69c3ce0a36254e803afc3278934cff0ed595`。云端生产 Node 隔离真实 HTTP/Probe 16/16、skipped 0，96 个候选 MJS 逐文件语法通过；生产环境未载入隔离夹具。
- 线上真实回读 `maintenanceTransport=mesh`、旧 SSH probe `enabled=false/status=retired/ok=null/lastProbeAt=null`。执行面旧告警状态实际落为 retired；没有把旧公网故障当“已经恢复”，也没有把云端未认证的 Mesh 标为健康。
- 默认现场工具真实认证仅两条私网入口：dev198 Mesh、Mini 有线跳板，2/2 登录与身份/site 核对通过；`legacyFrpIncluded=false`，旧公网入口不在日常必需检查内。
- 发布前后逐字段对撞：frpc 配置 SHA256、frpc PID/启动时间、四项代理定义、LiveKit PID 4592、frps 配置 SHA256与 PID/启动时间全部一致。FRP客户端/服务端和语音组件没有重启；未改它们的配置、端口、防火墙、Nginx、网卡路由、其他平台告警或租户模型。
- 语音 HTTPS 入口发布前后都实际返回 200，仅证明传输对照，不等于完成真实通话。公网媒体链路仍有此前的稳定性风险，不能将运维策略退役说成媒体已迁走或 FRP 网络已修复。
- 两端环境只新增/替换 H_MAINTENANCE_TRANSPORT=mesh；剔除该键后的非目标字节一致，长期凭据没有轮换。没有手工覆盖用户工作区或记忆，Mini 未升级。
- 已向绑定管理员通过 Owner Bot 发送蓝色策略说明卡并实际回读：`om_x100b6391d20f40a4de762b2f15a0320`。未向群聊/其他租户广播，未为本轮运维变更调用模型或制造真实 FRP 断线。
- 实际代码/环境回滚点仍为上文的 dev198 `...230638` 与控制面 `...231615`；provenance 工具另留 `/srv/h-control/backups/20261010-232445-h-control-v1.69.2`。生产回滚没有触发，不能声称真实回滚已验。

**本轮闭环边界：日常运维与旧 SSH 告警已解除 FRP 依赖；物理 22198 转发和旧别名仍保留。** 本轮没有无损关闭该端口的条件，因此未为了“彻底删除”而打断共享语音链路。后续物理撤销要另选共享服务窗口或先具备安全热重载条件。

证据位于管理员 Air `/tmp/h-maintenance-frp-retire-20261010-bAnPLU/`，包括测试真实退出码、9项负向证据、保护项逐字段比较、两端环境差异与真正的消息 ACK。临时目录不保证长期保留，本文保存关键已核实结果。
