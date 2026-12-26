# 2026-12-26　按引擎判断模型出口

18:30 的定时任务使用 Antigravity。核对 RPC 发现只有请求与 `H_EGRESS_DOWN`，两者相隔 31 毫秒，没有执行器确认。旧网关把 Grok 探针传给每个应用。Grok 发生 TLS 超时时，其他引擎也被拦下。当时没有对应 Google 请求，无法据此判断 Google 当时是否可达。

- 在 dev198，两个引擎的模型和认证域名固定走同一个出口，飞书直连。取消自动切线意味着主线故障可能同时影响两者。用[独立路由回执](https://github.com/Hahaxiong838383/oh-my-ccwork/blob/37af61ba5fbbc089d2e1aef9379e395ed54476c3/tasks/evidence/2026-12-26-dev198-xray.json)核对。真实 CLI 各完成一次无工具回复。未向业务会话发消息。
- 网关按已登记的引擎分配探针。查 `/healthz` 返回的 `egressByEngine` 的目标、最后成功、失败时间及连续失败次数。旧字段 `egress` 仅表示 Grok。TLS 检查不能证明凭据、配额、模型生成或业务写入成功。
- 每日任务遇到本引擎已知异常，保留未派发状态，在后续调度周期重读任务定义，最多等待 5 分钟。恢复后只派发一次，持续异常进入原失败处理。一次性提醒不等待模型。超时后不补发，已交给执行器的业务不因本次改动重放。
- 本机 `npm test` 在 `umask 022` 通过。首次 `077` 下已有的文件模式测试期望 0644，实际 0600。未改变服务权限。Linux 使用待发布网关跑 `egress-health`、`runner-rpc`、`schedule-runner`、`schedule-delivery-watchdog`，原执行器跑 `antigravity-schedule`、`antigravity-workday`，合计 65 项通过。分组件使用 `node --test`，退出码均为 0。旧网关副本不提供在用执行器的工作日接口。
- [部署、版本与回滚](../rollbacks/2026-12-26-dev198-egress.json)按独立组件记录。复用 Mac Studio 上 `h-incident-20261224.QjP6ruLm/fix` 的 `fix/h-agy-feishu-network-20261224`，保留至合入或移交。仅更新网关，未更换执行器。
