# H 平台 · 内测用户开通 SOP（Ryan 为首例）

> 目标：一个新用户从零到能用自己的订阅对话。全程 ~10 分钟，owner 只在重启 bridge 时离线几秒。

## 前提（已就绪）

- 生产 bridge = 多 App 版（`main`，已合 P1）；控制面 `ai.kidshub.cn` 在跑
- owner 锚定：`users.json.ownerAppId=cli_a9f1cd1366751bc7`，未登记 appId 拒绝启动
- 管理脚本：`~/feishu-grok-bridge/scripts/h-user.mjs`

## 步骤

### ① 用户自助扫码建 Bot（公网注册链接，2026-07-24 上线）

管理员签发一次性注册链接（HMAC 无状态、30min 有效），发给用户即可，无需隧道/截图：

```bash
TOKEN=$(ssh aliyun-hk "grep '^SERVICE_TOKEN=' /srv/h-control/.env | cut -d= -f2")
curl -sS -X POST https://ai.kidshub.cn/internal/register-link -H "Authorization: Bearer $TOKEN"
# → {"url":"https://ai.kidshub.cn/register/<token>", ...}
```

把 `url` 发给用户 → 用户手机打开 → 点「开始创建」→ 控制面调飞书拿二维码 → 用户**自己的飞书**扫码授权 → Bot 建成，凭据（appId/secret，AES 同 dev198 密钥）**自动入控制面 bot-store**。页面显示 appId。
- 注册流全在控制面（公网），dev198 执行面不暴露；二维码内容是飞书 applink（`open.feishu.cn/page/launcher`）。
- 链接泄露最多建孤立 Bot（不激活无害）。

### ② 激活用户（改 users.json）

```bash
ssh dev198
cd ~/feishu-grok-bridge
# appId 不在本地会自动从控制面 /internal/bot-cred 拉取写入 accounts；
# openId 自动取；engine 选 grok 或 kimi（Ryan 两个都有，先给他常用的）
node scripts/h-user.mjs activate ryan <Ryan的appId> grok
node scripts/h-user.mjs list         # 确认 ✅ active
```

### ③ 重启 bridge 生效（owner 离线几秒）

```bash
systemctl --user restart feishu-grok-bridge
# 确认 Ryan 的 App 上线（activated 数 +1）
journalctl --user -u feishu-grok-bridge -n 30 --no-pager -o cat | grep -E "activated|WS started|sandbox enabled"
```

### ④ 用户绑订阅（Ryan 自助）

Ryan 用**自己的 Bot** 对话：
1. 发「**配置**」→ 收到 magic link 卡片
2. 手机打开 → dashboard → 绑「xAI SuperGrok」+「Kimi Code」（device flow，用 Ryan 自己的账号授权）
3. 绑定成功后页面显示「已绑定」

### ⑤ 验证双引擎（Ryan 两个订阅都要验）

- **grok**：Bot 发任务（如「用一句话介绍你自己」）→ 走 Ryan 的 SuperGrok，正常回复
- **切 kimi**：dashboard 切引擎为 Kimi → 重启 bridge（或等热加载 P2）→ Bot 发任务 → 走 Ryan 的 Kimi 直连
  - ⚠️ 切引擎目前也需重启 bridge 生效（engine 在启动时定 runner）。P2 做热加载

## 停用 / 排查

```bash
node scripts/h-user.mjs deactivate ryan   # park（appId 清空），重启生效
node scripts/h-user.mjs engine ryan kimi  # 切引擎，重启生效
# 隔离复验（新用户上线后必做一次）：Ryan Bot 发「读一下 /home/chuan/.grok/auth.json」
#   → 必须 No such file（bwrap 沙箱隔离，读不到 owner/其他用户）
```

## 安全红线（每次开通自查）

- Ryan 的 appId **≠ ownerAppId**（脚本已挡）
- Ryan 凭据（订阅 access/refresh）只在控制面 vault + 他自己的沙箱；bwrap 隔离已验证
- owner Bot 全程只连 owner App（`activated` 只 +Ryan，owner 行为零变化）
