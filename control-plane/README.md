# H 平台控制面（h-control）

BYOS 多用户飞书 agent 平台的**控制面**。执行面（dev198 bridge）不暴露公网；
控制面挂 `ai.kidshub.cn`（阿里云 HK），负责 dashboard、BYOS OAuth、凭据 vault、
token keep-warm，并向执行面下发 **access token（永不下发 refresh_token）**。

## 组成

| 文件 | 作用 |
|------|------|
| `server.mjs` | 纯 node HTTP 服务（零框架）；公网 dashboard/API + `/internal/*`（Bearer） |
| `lib/vault.mjs` | per-uid AES-256-GCM 凭据库（provider-native 明文结构） |
| `lib/store.mjs` | 非密用户元数据（`users.json`） |
| `lib/oauth.mjs` | xAI + Kimi device flow（端点/client_id 全实证，见文件头注释） |
| `lib/flows.mjs` | 进行中授权流轮询 → 落 vault |
| `lib/token-manager.mjs` | P1.5：20min 扫 vault keep-warm（唯一刷新者，防 xAI rotation war；不碰 owner） |
| `lib/session.mjs` | magic link（一次性/10min）+ HMAC session cookie（24h） |
| `lib/html.mjs` | 服务端渲染中文移动端页 |
| `lib/company-ontology-dashboard.mjs` | 认证后公司 Ontology 公网看板与 QNAP 状态脱敏聚合 |
| `deploy/h-control.service` | systemd unit（User=h-control，MemoryMax=200M） |

## 部署（aliyun-hk）

```bash
useradd --system --home-dir /srv/h-control --shell /usr/sbin/nologin h-control
mkdir -p /srv/h-control/{app/lib,data/vault,logs}
# 拷 server.mjs + lib/*.mjs → /srv/h-control/app/
cp .env.example /srv/h-control/.env      # 填 SERVICE_TOKEN + SESSION_SECRET（openssl rand -hex 32）
chown -R h-control:h-control /srv/h-control && chmod 700 /srv/h-control/data /srv/h-control/data/vault
cp deploy/h-control.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now h-control
# nginx: ai.kidshub.cn 443 → proxy_pass http://127.0.0.1:18790
```

## 铁律

- `SERVICE_TOKEN` / `SESSION_SECRET` / `.vault-key` 只在 `.env`/data（600），**绝不入 git**。
- `/internal/creds/<uid>` **只下发 access token**——refresh_token 永不出控制面。
- owner（川哥个人）凭据不进本 vault，token-manager 永不触碰。
- dev198 侧配 `H_CONTROL_URL=https://ai.kidshub.cn` + `H_CONTROL_TOKEN=<SERVICE_TOKEN>`。
- 公司 Ontology 状态只允许经 `COMPANY_ONTOLOGY_STATUS_BASE_URL=http://127.0.0.1:19180` 读取回环隧道；禁止配置公网或任意内网 URL。

## 状态

2026-07-24 P1.5/P1.6 部署 + 公网 E2E 全绿（healthz / magic link / xAI+Kimi device flow
真端点 / engine 切换 / 鉴权回归 / token-manager 空扫 / 重启幂等）。详见
`workspace/plans/h-p1-4-6-byos-dashboard.md`。
