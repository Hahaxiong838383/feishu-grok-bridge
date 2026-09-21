# 2026-09-21 · 控制面短断 → 「Not signed in」事故与三项修复

## 事故
- 09-21 11:38:05 产品专家 bot 任务失败，用户看到 grok 原文「Not signed in… run `grok login --device-code`」。
- 真因：dev198（公司有线网）→ HK 控制面 `8.218.26.17:443` 在 11:33:38–11:39:34 完全不通（出口探针 356 s 超时；
  HK nginx 该时段收到 0 个 `/internal` 请求；HK 服务端无 SYN/队列/负载异常；fail2ban 无 ban）。
  同窗口 dev198 走 xray 的 xAI 探针与飞书长连接全部正常 → **只封一个境外目的地、时长固定 356 s**，
  指向公司出口防火墙的攻击防护策略；09-20 19:41 起共三次（176 s / 356 s / 356 s）。
- 触发条件（推断）：bridge/worker 的 Node fetch 默认空闲 4 s 断连，各轮询 15–30 s 一次，
  对同一境外 IP **每分钟新建 ≈70 条 TLS 连接**（TIME-WAIT 实测 69–71）。
- 放大链：控制面租约 265 s 宽限用尽 → bridge 主动关 18 个 bot 的 WS 71 s；worker 凭据同步失败 →
  端点型租户 key 不落盘、无兜底 → 空手起 grok → 「Not signed in」原文甩给用户。

## 修复（v1.68.x，commit 见 git log）
1. **降噪**（生产手工配置，不在 git）：aliyun-hk `/etc/nginx/sites-enabled/h-ai` 加
   `keepalive_timeout 75s 60s;`（备份 `/root/h-ai.nginx.bak-09211257`）。nginx 对 HTTP/1.1 回
   `Keep-Alive: timeout=60`，undici 据此保活空闲连接 60 s。改后 90 s 内 TIME-WAIT 69→26、ESTAB 4→17。
   回滚：`cp /root/h-ai.nginx.bak-09211257 /etc/nginx/sites-enabled/h-ai && nginx -t && systemctl reload nginx`。
2. **用户文案**：`lib/task-failure.mjs` 新分类 `control_unreachable`（匹配 `H_CONTROL_UNREACHABLE` /
   「Not signed in… grok login --device-code」）：说清本次没发出、无消耗、不是登录问题、稍后重发。
3. **凭据兜底 + fail-fast**：`lib/control-client.mjs` `makeCredentialSync` 内存内 last-good
   （不落盘，TTL `H_CREDS_STALE_TTL_MS` 默认 2 h；device 型令牌过期不用；返回带 `stale` / `transport`）；
   `lib/grok-runner.mjs` 起模型前：控制面不可达（transport）且沙箱无 `auth.json` → 抛
   `CONTROL_UNREACHABLE`（retryable），不再空手起 grok。owner / 业务 4xx / 有 session 三条负锚均放行。

## 验收
- 单测：`test/creds-sync-fallback.test.mjs`、`test/grok-control-unreachable.test.mjs`、`test/task-failure.test.mjs`。
- 生产：nginx 头已验；TIME-WAIT 下降已验；凭据兜底/秒级报错要等下一次断连才有真机样本。
- 巡检判读：出口探针（`ops/egress-probe.mjs`，每 9 s 探 `ai.kidshub.cn`）日志里 `RECOVERED after Nms`
  ≥ 60 s 的条目 = 一次真断连；本周基线是 5 s 级抖动每天 2 次。

## 待办
- 公司防火墙侧：查 09-20 19:41、09-21 05:11、11:33 对 `8.218.26.17` 的封禁日志；能加白最省事。
- 租约丢失就关 WS 的策略：控制面不可达 ≠ 被别的站点接管，可考虑区分。
