# H 平台 · 内测用户开通 SOP（Ryan 为首例）

> 目标：一个新用户从零到能用自己的订阅对话。全程 ~10 分钟，owner 只在重启 bridge 时离线几秒。

## 前提（已就绪）

- 生产 bridge = 多 App 版（`main`，已合 P1）；控制面 `ai.kidshub.cn` 在跑
- owner 锚定：`users.json.ownerAppId=cli_a9f1cd1366751bc7`，未登记 appId 拒绝启动
- 管理脚本：`~/feishu-grok-bridge/scripts/h-user.mjs`

## 步骤

### ① 用户扫码建自己的 Bot（凭据入 accounts）

QR 注册服务在 dev198 `127.0.0.1:3200`（仅本地）。二维码是飞书 PersonalAgent **注册码**——**谁扫谁授权**，扫码人用自己飞书账号建一个 PersonalAgent Bot。

```bash
# cc/川哥：SSH 隧道打开注册页，生成二维码
ssh -f -N -L 3200:127.0.0.1:3200 dev198
open http://127.0.0.1:3200/
```

- 页面出现二维码 → **截图发给 Ryan**（二维码不含本地性，是飞书注册码）
- Ryan 用**自己的飞书**扫码 → 授权 → 后台轮询到授权 → **Ryan 的 Bot appId/secret 自动 AES 入 accounts 库**
- 记下 Ryan 的 **appId**（页面/日志会显示，或 `h-user.mjs` 校验时报）

> 产品化 TODO(P2)：QR 页面公网化（frp / 控制面代理），用户自助扫码，免隧道。

### ② 激活用户（改 users.json）

```bash
ssh dev198
cd ~/feishu-grok-bridge
# openId 自动从 accounts 取；engine 选 grok 或 kimi（Ryan 两个都有，先给他常用的）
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
