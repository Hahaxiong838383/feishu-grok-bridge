# dev198 systemd user drop-in

这里放的是 **dev198 本机的 systemd user unit drop-in 副本**，纳入版本管理只为一件事：
机器重装时这些配置不会随磁盘一起消失。它们**不由部署脚本自动同步**——
`ops/deploy-sites.sh` 只同步应用代码，不碰 systemd 配置。

## 文件与真实路径的对应

| 仓库文件 | dev198 真实路径 |
|---|---|
| `feishu-grok-bridge.service.d-10-proxy.conf` | `~/.config/systemd/user/feishu-grok-bridge.service.d/10-proxy.conf` |

文件名里的 `-` 代表目录分隔（仓库里不建同名目录，避免和部署树混淆）。

## 改动流程

改这类文件**必须两边都动，且以机器上的为准**：

```bash
# 1. 改机器
vi ~/.config/systemd/user/feishu-grok-bridge.service.d/10-proxy.conf
systemctl --user daemon-reload
systemctl --user restart feishu-grok-bridge

# 2. 验证生效（判据用连接去向，不是环境变量字面值）
MAIN=$(systemctl --user show feishu-grok-bridge -p MainPID --value)   # ← 别用 pgrep 猜
ss -tnp | grep "pid=$MAIN,"

# 3. 回抄进仓库并对撞
scp dev198:~/.config/systemd/user/feishu-grok-bridge.service.d/10-proxy.conf \
    deploy/dev198/systemd/feishu-grok-bridge.service.d-10-proxy.conf
```

⚠️ **不要反过来从仓库往机器推**。这些文件的真源是机器——出过事故的修复往往先落在机器上，
仓库副本落后是常态；反向覆盖会把线上正在生效的修复抹掉。

## 当前 proxy 分流（2026-08-07 起）

- **飞书 → 直连**（`NO_PROXY` 含 `.feishu.cn`）。实测直连 0.05–0.10s、经 xray 1.2–1.4s，
  差 15–25 倍，而飞书流量占该机代理连接的 56%。
- **grok / x.ai / GitHub 等 → 经 xray（`127.0.0.1:10808`）出境**。
- 内网与 localhost → 直连。

同一进程内**不同 HTTP 客户端走不同路径**，这不是设计而是事实，改之前先确认：

| 客户端 | 读 proxy 环境变量？ |
|---|---|
| node 内置 `fetch`（undici） | **不读**（Node 22 实测：全套 proxy 变量指向死端口仍 200） |
| `axios` / `ws`（lark-sdk 用） | 读 |
| `curl` | 读 |

所以「用 curl 测出来快/慢」不能代表 bridge 的行为——那是两条不同的路径。

## 已知未覆盖

dev198 上 grok CLI 的子进程（含飞书 MCP）仍继承 proxy 变量走 xray。
要收干净需改 xray 路由规则（给国内域名配 `direct` 出口），代价是重启 xray
会打断全机在途代理连接，须挑无任务窗口。
