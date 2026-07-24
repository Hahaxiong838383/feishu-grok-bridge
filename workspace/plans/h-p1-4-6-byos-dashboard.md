# H-P1.4/1.5/1.6 · BYOS OAuth + token-manager + dashboard v0 + 控制面上云（2026-07-24）

> 拍板（川哥 2026-07-24）：P1.4/1.5/1.6 + 控制面上云一批做完；**Kimi 流量直连（不走 xray）**。
> 侦察全部实证（no-guessing）：见下「实证清单」。

## 实证清单（本轮侦察，全部一手验证）

| 项 | 值 | 来源 |
|----|----|------|
| xAI device 端点 | `https://auth.x.ai/oauth2/device/code` + `/oauth2/token`，grant `urn:ietf:params:oauth:grant-type:device_code` 官方支持 | aliyun-hk 直接 curl discovery ✅ |
| xAI client_id / scope | `b1a00492-073a-47ea-816f-4c329264a828` / `openid profile email offline_access grok-cli:access api:access` | grok-xai-token-refresh.py + omp xai-oauth.ts |
| xAI refresh 特性 | refresh_token 每刷轮换旧者立即作废（rotation war）→ **每份用户凭据全平台唯一刷新者=控制面** | omp 记忆 + refresh 脚本 |
| Kimi OAuth | `https://auth.kimi.com/api/oauth/device_authorization` + `/api/oauth/token`；client_id `17e5f671-d194-4dfb-9706-5516cb48c098`；需 X-Msh-* 设备头 | omp kimi.ts + kimi-code 源码 constants.ts 双证 |
| Kimi CLI | v0.29.1 单二进制 `~/.kimi-code/bin/kimi`；**`kimi -p` print 模式**；`-c` 续每 cwd 会话；`kimi login`=device flow；依赖仅 /usr/lib 标准库（bwrap 现有矩阵零新增挂载） | dev198 实装 + --help + ldd ✅ |
| Kimi 凭据落盘 | `~/.kimi-code/credentials/kimi-code.json`（0600）wire：`{access_token, refresh_token, expires_at(unix秒), expires_in}` | kimi-code storage.ts/types.ts |
| Kimi 订阅 API | `https://api.kimi.com/coding/v1`（OpenAI 兼容），模型 `kimi-for-coding`（262K/32K） | omp models.json |
| Kimi 代理行为 | CLI 走标准 HTTP(S)_PROXY env 且尊重 NO_PROXY → **沙箱不注入 proxy env 即直连** | kimi-code main.ts |
| dev198 直连 | api.moonshot.cn ✅ / kimi.com ✅ / **ai.kidshub.cn ✅**（不走代理可达控制面） | dev198 curl --noproxy ✅ |
| aliyun-hk | node v22.22.2 系统装；RAM 紧（1.6G 总/~250M 可用）→ 控制面零框架纯 node；18790 空闲 | ssh 实测 ✅ |

## 架构（两面分工）

```
用户浏览器 ──HTTPS── ai.kidshub.cn (aliyun-hk nginx TLS)
                        │ proxy_pass 127.0.0.1:18790
                   h-control 服务（纯 node，systemd，User=h-control）
                   ├─ dashboard v0（magic link 登录，服务端渲染）
                   ├─ OAuth device flow 服务器化（xAI + Kimi）
                   ├─ vault：/srv/h-control/data/vault/<uid>.json（AES-256-GCM）
                   └─ token-manager：20min 扫全 vault keep-warm（P1.5）
                        ▲ HTTPS + Bearer SERVICE_TOKEN（公网，dev198 直连出站）
dev198 bridge（执行面，不暴露公网）
                   ├─ 「配置」命令 → /internal/magic-link → 回链接
                   └─ 每条消息 spawn 前 → /internal/creds/<uid>（5min 缓存）
                        → 写入用户沙箱 auth 文件 → bwrap spawn 引擎
```

- **凭据两级**：控制面 vault = source of truth（含 refresh_token，唯一刷新者）；dev198 = 运行时副本（**只下发 access token，绝不下发 refresh_token**）。
  - 防 rotation war：token-manager 保 access 剩余 ≥4h（xAI）/≥50% 生命周期（Kimi），沙箱会话 ≤45min 永远碰不到过期 → 引擎进程内不触发 on-use refresh。
  - owner 凭据完全不进此体系（grok-xai-refresh.timer 照旧），互不干扰。
- **通道方向**：只有 dev198→控制面出站 HTTPS（直连实测通），无新 frp 隧道、无控制面→dev198 入站。控制面不可达时用最后一次同步的未过期副本，否则回复用户「订阅服务暂不可用」。

## OAuth：两家统一 device flow（比"贴 code"更顺）

绑定交互（dashboard）：点「绑定 xAI/Kimi」→ 控制面向厂商发起 device authorization → 页面展示 `verification_uri` + `user_code`（xAI 有 complete URL 直接跳）→ 用户自己浏览器登录自己账号授权 → 控制面后台轮询 token 端点 → 成功入 vault → 页面自动刷新为已绑定。平台全程不见密码。
- xAI：授权成功解 id_token/access JWT claims 取 email+user_id（写 grok auth.json 需要）。
- Kimi：请求带 X-Msh-* 设备头（模拟 KimiCLI UA；device_id 每用户生成一次持久化 vault）。
- fallback（本期不做，流被封才启用）：用户本机 CLI 登录后凭据文件上传。

## 执行面写入格式（spawn 前）

- grok：`/srv/h-platform/users/<uid>/.grok/auth.json` = `{"https://auth.x.ai::<client_id>": {key:<access>, expires_at, email, user_id, ...}}`（对齐 owner 文件键名，**无 refresh_token**）。
- kimi：`.kimi-code/credentials/kimi-code.json` = wire 格式（refresh_token 置空）。管理端首跑自动拉托管配置（/login 后自动配置 base_url——源码 refreshProviderModels 支持只有 token 的场景；验收实测，不行则补手写 config.toml `managed:kimi-code`）。

## 引擎适配（P1.4 dev198）

| | grok | kimi |
|---|---|---|
| 二进制 | 既有（static-pie 零挂载） | ro-bind 宿主 `~/.kimi-code/bin/kimi` → `/opt/kimi`（ldd 仅 /usr 标准库，现有矩阵已覆盖） |
| 出网 env | HTTPS_PROXY=127.0.0.1:10808（xray） | **不注入 proxy env → 直连**（川哥拍板） |
| headless | `grok -p ... --no-auto-update` | `kimi -p <task> --output-format text`（print 模式权限=auto） |
| 会话粘滞 | 既有 session-map | `-c`（续本 cwd 上一会话）；首跑无会话失败则去 `-c` 重试 |
| 引擎选择 | ctx.engine = 控制面 creds.engine > users.json engine > 'grok' | 同 |

## dashboard v0（服务端渲染中文单页，零框架）

已登录可见：状态卡（引擎/两家绑定态/过期时间）｜引擎切换（grok/kimi）｜绑定（device flow 弹层轮询）｜解绑。
登录：Bot 即身份——飞书发「配置」→ bridge 取 magic link（一次性/10min/绑 uid）→ `GET /d/<token>` 种 24h 签名 cookie（HMAC session）。用户记录在首次 magic-link 时 upsert（bridge 带 uid/openId/appId 元数据）→ 控制面 users 无需人工同步。

## API 面（h-control）

公网：`GET /d/:token`｜`GET /dashboard`｜`POST /api/engine`｜`POST /api/oauth/start|status|unbind`｜`GET /healthz`
内部（Bearer SERVICE_TOKEN，32B 随机，存两端 .env 不入 git）：`POST /internal/magic-link`｜`GET /internal/creds/:uid`

## P1.5 token-manager（控制面进程内）

20min 扫描 vault：xAI access <4h 剩余 → refresh（轮换写回）；Kimi <50% 生命周期 → refresh。失败 invalid_grant/revoked → 标 needRebind（dashboard 红字提示重绑；推飞书卡片提醒 P2）。日志不落 token 明文。**不碰 owner 凭据。**

## 安全

- vault AES-256-GCM，key `/srv/h-control/data/.vault-key`（600，不入 git）；凭据/secret 零入 git（部署脚本只带 .env.example）。
- /internal/* Bearer 强 token；magic link 一次性+10min；cookie HMAC 签名 HttpOnly/Secure/SameSite=Lax。
- 下发面最小化：/internal/creds 永不含 refresh_token。
- 服务 systemd User=h-control 非 root，MemoryMax 兜底（小内存机）。

## 验收（分两段）

机验（cc 自测，不用川哥）：
- [ ] 公网 https://ai.kidshub.cn/healthz 200；magic link E2E（internal 造链→开页→cookie→dashboard 渲染）
- [ ] xAI device flow start 真端点返回 user_code；不授权→pending→expired 路径正确
- [ ] Kimi device flow start 真端点返回 user_code（同上）
- [ ] dev198：kimi 在 bwrap 沙箱内可执行（--version/无凭据时报错可读）；grok 沙箱回归；越界隔离回归
- [ ] token-manager 空扫不炸；服务重启幂等
真机窗口（需川哥，复用 park 测试账号）：
- [ ] 测试 Bot 发「配置」→ 收 magic link → dashboard 打开
- [ ] 真实绑定一家订阅（川哥自己的 SuperGrok 或 Kimi 账号）→ device flow 全程 → 测试 Bot 对话走 BYOS 凭据
- [ ] kimi 引擎切换后对话直连成功（如有 Kimi 订阅）

## 实施结果（2026-07-24 全部机验通过）

**控制面（aliyun-hk /srv/h-control，systemd `h-control`，nginx 反代 18790）**：
- 公网 `https://ai.kidshub.cn/healthz` 200 ✅；首页/landing 200 ✅
- magic link E2E：internal 造链 → `/d/<tok>` 种 24h HMAC cookie → `/dashboard` 渲染中文页 ✅
- **xAI device flow 真端点**返回 user_code（`accounts.x.ai/oauth2/device`）✅
- **Kimi device flow 真端点**返回 user_code（`kimi.com/code/authorize_device`）✅
- engine 切换 grok↔kimi ✅；鉴权回归：no-auth internal=401 / no-cookie dashboard=302 / bad-magic=400 ✅
- token-manager 空扫不炸 ✅；重启幂等 ✅；RSS 58MB（上限 200M）✅

**执行面（dev198 feature/h-p1，f3b0e1b）**：
- kimi 在 bwrap 内 `--version` OK（0.29.1，动态库从 /usr 解析）✅
- **DNS 修复**：`/etc/resolv.conf` 是 systemd stub 符号链接指向未挂载的 `/run`，直连引擎 DNS 失效（`APIConnectionError`）。改挂 `/run/systemd/resolve` 让符号链接解析（stub@127.0.0.53 经 `--share-net` 可达）→ kimi 直连 `api.kimi.com/coding/v1` 返 **401**（bogus token，1.2s 快失败，证端点+config.toml managed provider 正确）✅
- grok 沙箱回归：`--version` OK（0.2.111）+ 代理 env 不变 + **越界隔离不变**（owner auth.json / 其他用户目录 / owner PROMPT.md 全 No such file）✅
- dev198→控制面：magic-link + fetchCreds 直连打通（无代理）✅

**唯一待真机（需川哥真实订阅 token）**：授权后 access token 换取 + 引擎 200 正常对话——device flow 的 token 交换与真实引擎调用。harness 全绿，只差真 token。

**部署拓扑真值**：控制面 `h-control` 用户 systemd 服务，`SERVICE_TOKEN`/`SESSION_SECRET` 在 `/srv/h-control/.env`(600)，vault key `/srv/h-control/data/.vault-key`(600)，均不入 git。dev198 侧走 bridge `.env` 的 `H_CONTROL_URL`+`H_CONTROL_TOKEN`（与控制面 SERVICE_TOKEN 一致），验收窗口前配置。
