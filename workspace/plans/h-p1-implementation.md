# H-P1.1/P1.2 实施设计 · bridge 多 App 连接池 + 用户模型

> 2026-07-24 · 分支 `feature/h-p1` · 基于 bridge.mjs 主流程通读（凭据加载/启动段/WS 段）
> **兼容硬约束：川哥现有 Bot（owner app）行为零变化**——三身份/现有路径/现有 session-map 全保留。

## 现状关键事实（已验证）

- 凭据库 `accounts.json`（AES-256-GCM）**本来就是多账号设计**；`loadCredential()` 目前 `sort(savedAt)` 后只取 `accounts[0]`（bridge.mjs:140-143）
- `main()` 为 ~1100 行单函数，per-App 状态（cred/client/dispatcher/wsClient/health/mapStore/roleSticky）全部闭包在内
- app-lock 已天然 per-appId（`defaultLockPath(ROOT, cred.appId)`）✅
- dedupe 按 message_id 全局唯一，可跨 App 共享单例 ✅

## 改造方案（最小侵入）

```
async function main() {
  loadEnvFile()
  const creds = await loadAllCredentials()        // 新：返回全部账号（不再只取[0]）
  const registry = await loadUserRegistry()       // 新：/srv/h-platform/users.json
  const shared = { dedupe, sendRate, 全局并发闸门 } // 跨 App 共享单例
  for (const cred of creds) {
    const ctx = resolveUserCtx(cred.appId, registry)  // 无映射 → owner 默认（现有行为）
    await startApp(cred, ctx, shared)             // = 现有 main 主体参数化
  }
}
```

### 新文件 `lib/app-registry.mjs`

- `loadAllCredentials(env)`：现 `loadCredential` 的多账号版，返回数组（含解密）
- `loadUserRegistry(path)`：读 `/srv/h-platform/users.json`；不存在 → 空表（纯 owner 模式）
- `resolveUserCtx(appId, registry)`：返回 ctx——

```js
// owner ctx（appId 不在 registry，= 川哥现有 Bot）
{ kind:'owner', uid:null, cwd:GROK_CWD 现值, allowExtra:ALLOW_OPEN_IDS,
  roleEnabled:true, sessionMapPath:现有路径, allowedRoots:现有, engine:'grok' }
// user ctx（内测用户）
{ kind:'user', uid, cwd:`/srv/h-platform/users/<uid>/workspace`,
  allowExtra:[user.feishuOpenId], roleEnabled:false,
  sessionMapPath:`/srv/h-platform/users/<uid>/.session-map.json`,
  allowedRoots:[`/srv/h-platform/users/<uid>`], engine:user.engine /* grok|kimi */ }
```

### users.json 数据模型（P1 文件级，控制面上云后迁库）

```json
{ "users": [ {
  "uid": "u-ryan", "name": "Ryan", "feishuOpenId": "ou_***",
  "appId": "cli_***", "engine": "grok",
  "subscription": { "provider": "xai|kimi", "status": "created|byos_active|byos_expired" },
  "createdAt": "..." } ] }
```

### startApp 参数化点（逐项，其余闭包逻辑不动）

| # | 现状 | 改为 |
|---|------|------|
| 1 | `parseAllowList(cred.openId)` | + `ctx.allowExtra`（user app 白名单=仅本人） |
| 2 | `sessionMapPath()` 全局单文件 | `ctx.sessionMapPath`（owner 保持旧路径） |
| 3 | `defaultCwd` from `GROK_CWD` | `ctx.cwd` |
| 4 | roleSticky/三身份 | `ctx.roleEnabled=false` 时跳过 role 解析，恒默认 |
| 5 | `GROK_ALLOWED_ROOTS` env | `ctx.allowedRoots` 注入 runner env |
| 6 | health 单 app | health server 单例，state 按 appId 分节 `apps:{<appId>:{...}}` |
| 7 | grok runner env | 追加 `ctx.engine` 分发（P1.4 接 kimi runner 时用） |
| 8 | dedupe/并发闸门 | shared 传入，跨 App 共享 |

### 明确不做（P1.1 范围外）

- 不做 kimi runner 本体（P1.4）、不做 OAuth 绑定（P1.4/P1.5）、不做 dashboard（P1.6）
- 不改 owner app 的任何 env 语义

## 验收清单（P1.1+P1.2 完成定义）

- [ ] `--check` 模式列出全部账号并逐一验 tenant token
- [ ] 仅 1 账号（现状）启动：行为与 main 分支完全一致（日志 diff 验证）
- [ ] 手工向 accounts.json 加第 2 测试账号：两条 WS 同进程共存，互不串消息
- [ ] user app 收到非本人 openId 消息 → 拒绝
- [ ] user app 的 session/cwd 落在 `/srv/h-platform/users/<uid>/`，owner 路径零变化
- [ ] `npm test` 全过 + 新增 `test/app-registry.test.mjs`
- [ ] kill 单 app 的 WS（模拟）不影响其他 app（P2 再做自动重连加固）

## 下一批次执行提示词（可直接粘贴）

> 在 dev198 `~/feishu-grok-bridge` 的 `feature/h-p1` 分支实施 H-P1.1/P1.2：按 `workspace/plans/h-p1-implementation.md` 设计，新建 `lib/app-registry.mjs`（loadAllCredentials/loadUserRegistry/resolveUserCtx）+ 把 bridge.mjs main() 重构为 per-App startApp(cred, ctx, shared)，参数化表中 8 点，owner 行为零变化，过验收清单后停下等验收，不合并 main 不动生产 unit。
