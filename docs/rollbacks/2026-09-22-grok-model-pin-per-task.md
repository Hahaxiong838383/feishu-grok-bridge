# 执行面 · 订阅模式后台改模型不生效（钉定改为每任务 + 热补丁即刻）

> 桥接 / worker 侧修复，不改控制面；H_VERSION 保持 v1.68.0。写于 2026-09-22 09:22 CST。

## 事故（为什么改）

2026-09-22 08:37:16 川哥在后台把产品专家 Bot 的对话模型从 grok-4.6 切到 grok-4.7（控制面
`user model choice rayman.chen grok-4.7`）。08:37:30 dev198 热补丁 `grokModel:grok-4.6→grok-4.7`，
「什么模型」卡片显示后台设置 grok-4.7 / 本机钉定 grok-4.6，并承诺「新设置从下一条消息起生效」。
08:46 的真实任务与 08:51 的定时任务 trace 均 model=grok-4.6，grok 会话日志实际请求也是 grok-4.6。

根因：订阅模式下 runner 的 `-m` 只读租户 config.toml 的 `[models] default`（`readPinnedModel`），
写这个值的 `ensureGrokModelPin` 只在 `startApp` 跑一次（bridge.mjs 启动装配段）。v1.50.5
（a4e5c80，2026-08-08）把模型字段改成不重启的原地热补丁，注释断言「ensureGrokModelPin 用时才读」——
不成立。结果：v1.50.5 起，订阅模式用户在后台改模型，只有等下次平台重启才真生效。之前没暴露是因为
唯二显式选型的用户选的就是默认值 4.6，且每次上线都重启。

## 变更范围

- `lib/sandbox.mjs`：新增 `desiredGrokModel(ctx)`（取值口径唯一化）与 `syncGrokModelPin(spec, ctx)`
  （算 desired → ensureGrokModelPin → 结果挂回 spec.grokModelPinned）；`ensureGrokModelPin` 写盘改为
  临时文件 + rename（钉定现在会在任务进行中执行，避免 CLI 读到半截 config），沿用原文件模式。
- `bridge.mjs`：startApp 改调 `syncGrokModelPin`；`runTask` 改 async，派发 worker 前重钉（定时任务
  同走此口）；运行句柄携带 `sandbox`；热补丁分支落地后立刻重钉；更正 v1.50.5 的错误注释。
- `lib/grok-runner.mjs`：算出 `effectiveModel` 后同步 `sandbox.grokModelPinned`，trace 的 task_begin
  记本次真正传给 `-m` 的模型（worker 侧 sandbox 是注册时快照，不同步就是「执行对、自述错」）。
- `test/grok-model-pin.test.mjs`：+8（口径纯函数 / 同步函数 / 原子写盘 / 四条接线断言）。三条接线断言
  做过负向验证（分别拆掉 runTask 调用、runner 同步、热补丁重钉 → 各自变红）。

## 发布门禁

- 全量 `npm test` 过；`node --check` 三文件过。
- 部署走 `ops/deploy-sites.sh dev198`，worker 变更需 `WORKER_RESTART_NOW=1`（否则 runner 侧 trace
  同步要等 03:30 夜间窗口）。

## 验收锚点（真机）

1. 重启后 journal 出现 `grok model pinned uid=rayman.chen model=grok-4.7`（startApp 那次）。
2. 后台改模型（不重启）后 journal 先 `hot-patch model fields … grokModel:A→B`，紧接 `grok model pinned … model=B`。
3. 之后第一条真实任务：trace task_begin model=B，`.grok/logs/unified.jsonl` 该任务 model=B。
4. 其他租户：任务 ok、模型不变、无 `grok model pin fail` / `grok model pin sync fail`。

## 回滚

`git revert <本次 commit>` → `WORKER_RESTART_NOW=1 ops/deploy-sites.sh dev198`。回滚后行为回到
「后台改模型要等平台重启才生效」，无数据格式变更，config.toml 内容与旧版写法完全兼容。

## 第二笔（2026-09-22 09:43 CST）· 真机验收发现 trace 落后一格

第一笔上线后川哥两步真机（09:36 切 4.6 → 09:37 任务；09:38 切回 4.7 → 09:38 任务）：
`-m` 两次都对（grok unified.jsonl 末条 `model changed` 分别 grok-4.6 / grok-4.7，热补丁后 7 ms 内
`grok model pinned`），但 trace 的 task_begin 分别记成 grok-4.7 / grok-4.6——**落后一个任务**。
原因：runGrokTraced 先写 task_begin（读 worker 侧 sandbox.grokModelPinned 快照）再进 runGrok；
第一笔把回填放在 runGrok 里，对本次 task_begin 永远来不及。第一笔的接线断言拿「跨函数的源码顺序」
当执行顺序，是错误判据。

- `lib/grok-runner.mjs`：runGrokTraced 起跑前直接读 config.toml 的钉定（与 -m 同源）作 task_begin 的
  model；finish 把跑完后的实际模型带进 task_end。
- `lib/trace.mjs`：task_end 新增 `model`（不传为 null）。消费方按需读；老记录无此字段即 null。
- 测试：接线断言改为「同一函数体内的直线顺序」；trace.test.mjs +1。负向验证：拿掉起跑前读取 → 红；
  task_end 不记 model → 红。

验收锚点补充：后台切模型后的**同一条**任务，task_begin.model == task_end.model == unified.jsonl 末条
`model changed`。

## 第三笔（2026-09-22 10:20 CST）· 控制面短断 9 分钟拆掉 17 个 Bot 之后的两条策略（川哥拍板）

事故：09:46:30–09:55:30 公司出口到控制面 8.218.26.17 的 443 被挡（22/80/ping 通、只封 443；控制面
自身健康、nginx 日志里公司 IP 的请求 09:46:14 后消失）。dev198 走 xray 代理能通（curl 200），
但 Node fetch 不读代理环境变量，桥接/worker 对控制面全部直连失败；续租宽限用尽后 09:55:03 按 TTL
放弃、拆掉 17 个租户长连接，27 秒后网络恢复，09:56:26 重连。与本次部署的关系：第二次重启后
的上报洪峰在封堵前约 100 秒，只够说时间相邻。

- `lib/app-placement.mjs`（第三版策略）：传输层失败 / 5xx → 无限期保持服务并继续续租（日志限频）；
  409 held / another site / assignment changed → 权威结论，立刻放弃（拆 WS → 退避重申领，原机制）；
  409 lease lost / renew rejected / 其他 4xx → **先原地 claim**，成功则换新租约长连接不动，
  被明确拒绝才放弃，claim 连不上则保持。status() 新增 unreachableMs。
- `lib/proxy-fetch.mjs`（新）：node:http CONNECT 隧道 + node:tls/https，不引第三方包（仓里的
  https-proxy-agent 只是 lark-sdk→axios 的间接依赖，dev198 未提升到 node_modules 根）。
- `lib/control-client.mjs`：call() 直连传输层失败 → 经 HTTPS_PROXY/HTTP_PROXY 兜底一次；直连失败后
  60s 粘性先走代理；业务 4xx 绝不换路；控制面主机命中 NO_PROXY 不兜底；`H_CONTROL_PROXY_FALLBACK=0`
  整体关闭。可注入 fetchImpl/proxyFetchImpl/proxyUrl/now 供测试。
- `lib/grok-runner.mjs`：本次 -m 的模型经 onModelResolved 回调交给 runGrokTraced（每任务一份），
  不再写共享的 sandbox.grokModelPinned——同租户并发时 task_end 会串（真机 10:01 的 4.6 任务
  task_end 记成 10:03 那条的 4.7）。
- 测试：app-placement.test.mjs 按第三版策略重写（+原地 claim 三种结局）；reclaim 测试改用 409 held
  触发权威丢失；proxy-fetch.test.mjs（本地 CONNECT 假代理）+ control-client-proxy-fallback.test.mjs
  新增并登记；三条负向验证各自变红。

验收锚点：①部署后续租正常（healthz placementLeaseExpiresAt 持续前推，无 lease lost）；②在 dev198 用
生产环境变量经 lib/proxy-fetch.mjs 打一次控制面 GET /internal/users → 200（隧道路径真机可用；触发条件
只能等下一次断连，日志锚 `control call direct failed — 改走代理兜底` / `app placement renew unreachable — 保持服务（不按 TTL 断开）`）；
③下一条任务 task_begin.model == task_end.model。

回滚：`git revert` 本笔 → `WORKER_RESTART_NOW=1 ops/deploy-sites.sh dev198`；无数据格式变更。
临时关代理兜底不用回滚：unit drop-in 加 `Environment=H_CONTROL_PROXY_FALLBACK=0` 后 safe-restart。
