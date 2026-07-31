# H 平台 Mini 原生 A/B POC

该目录是新多租户架构的 B 组原生 POC，默认不连接生产飞书长连接、不读取生产凭据、
不修改 dev198 Bridge 主路径。

## 目标

- 签名 Tenant Token 在 Policy 和 Gateway 独立验证。
- owner 与所有租户 Bot 共用 `BOT_BEHAVIOR_CONTRACT_VERSION`、RuleManifest、规则 Gate 和完成条件。
- 计划不合规时返回 rule ID 与纠正要求；多次失败进入 `blocked_by_rule`。
- 权限不足返回结构化权限卡动作。
- 写操作必须经过幂等、回读、脱敏、审计和 delivery ACK Gate。
- Shell、用户 Skill、不可信代码所需隔离在 Mini 原生环境不可用时只能排队或拒绝，禁止降低安全等级。

owner 与租户允许保留的差异只有凭据来源、文件系统隔离实现和身份数据；用户可见任务分类、
权限恢复、日志、记忆、完成卡和终态规则必须一致。

## 服务

| 服务 | 端口 | 作用 |
|---|---:|---|
| router | 18110 | 会话粘性、实验入口、Tenant Token 签发 |
| policy | 18111 | RuleManifest、计划合规、隔离决策、Action Grant |
| gateway | 18112 | 动作、验证、脱敏、审计与 Completion Gate |
| audit | 18113 | SQLite 审计证据 |
| tools | 18114 | 带 Gateway Grant 的持久化 fake tools |
| metrics | 18115 | 匿名聚合健康 |

所有端口只绑定 `127.0.0.1`。

## 本地测试

```bash
npm run test:mini-ab
```

## 前台启动

```bash
H_AB_RUNTIME_ROOT="$PWD/poc/mini-ab/.runtime" node poc/mini-ab/supervisor.mjs
```

另一个终端执行：

```bash
node poc/mini-ab/status.mjs
node poc/mini-ab/acceptance.mjs
```

## Mini LaunchAgent

Mini 上仅放独立部署副本，不写入 Mini 的 mycc 主线。部署目录固定为 HOME 白名单内的：

```text
~/local/h-platform-mini-ab
```

安装：

```bash
NODE_BIN="$HOME/.nvm/versions/node/v22.12.0/bin/node" \
  sh poc/mini-ab/deploy/install-mini.sh
```

卸载只停止服务并删除 LaunchAgent，保留审计和测试证据：

```bash
sh poc/mini-ab/deploy/uninstall-mini.sh
```

## 当前边界

此阶段能验证应用层身份、规则、动作、证据和恢复链，不能证明 macOS 原生具备 Linux netns、
cgroup、gVisor 或 microVM 的物理隔离。原生验收通过后再新增 Linux Tenant Cell，不能把原生
Harness 宣传成最终隔离实现。
