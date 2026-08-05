# Mini B2 · Lima + bwrap 执行面

这套脚本把 Mini 站点从 macOS 原生 Runner 升级为 Linux VM 内的 Bridge + Runner Worker，
并继续复用已经在线验证的 bwrap 沙箱。owner Bot 不迁移，仍固定在 dev198。

## 设计边界

- Lima VM 不挂载 macOS HOME；Host 文件不会自动出现在 Guest。
- VM 内代码位于 `/opt/h-platform/app`，租户数据位于 `/srv/h-platform`。
- SQLite、Outbox、Runner RPC、follow-up、验收请求和进化状态统一落在
  `/srv/h-platform/workspace`；代码目录下的 `workspace` 不得成为权威运行态。
- Bridge、Runner 和 ai-memory 全部在 VM 内运行；macOS 只负责启动 Lima 和转发本机 healthz。
- 影子阶段没有 `mini-b2-enabled` 标记，systemd 即使 enabled 也不会启动 Bridge/Runner。
- GitHub 资产只能由 macOS 的 `scripts/mini-github-fetch.sh` 下载后通过 `limactl copy` 进入 VM。
- xAI/npm 通过 Host 出站入口访问；飞书保持直连。

## 首次建立 VM

```bash
limactl create --name h-b2 --containerd=none deploy/lima/h-b2.yaml
limactl start h-b2
```

已有 POC VM 升级正式资源与边界：

```bash
limactl stop h-b2
limactl edit --tty=false --cpus 4 --memory 8 --mount-none h-b2
limactl start h-b2
```

## 影子准备

```bash
PROJECT_ROOT="$HOME/local/h-platform-mini-bot" \
  H_DEPLOY_COMMIT="$(git rev-parse HEAD)" \
  H_DEPLOY_BRANCH="$(git branch --show-current)" \
  deploy/lima/install-mini-b2-shadow.sh
PROJECT_ROOT="$HOME/local/h-platform-mini-bot" deploy/lima/install-mini-b2-host.sh
deploy/lima/sync-mini-b2-state.sh shadow
deploy/lima/verify-mini-b2-shadow.sh
limactl shell h-b2 -- node --env-file=/srv/h-platform/config/mini-b2.env \
  /opt/h-platform/app/deploy/lima/verify-mini-b2-grok.mjs --uid u-aca292be3f
```

预期：原生 healthz 仍为 1/1 connected；VM Bridge/Runner 均 inactive；真实 bwrap 越界负例、
Host 出站、Ollama、Grok 0.2.118 和 ai-memory 1.14.0 全部通过。
最后一条使用真实租户 access 经过正式 `createGrokRunner + bwrap + FD secret` 链路，
但只输出验收摘要，不输出 prompt、回复或 access token。

## 正式割接

只有在 CC 已提交并把同一提交部署到 Mini 影子目录后执行：

```bash
export PROJECT_ROOT="$HOME/local/h-mini-b2-source-<commit>"
export H_B2_ROLLBACK_DIR="$HOME/local/h-mini-b2-rollback-<timestamp>-pre-cutover"
"$PROJECT_ROOT/deploy/lima/cutover-mini-b2.sh" --confirm-cutover
```

脚本会先验证原生 queue、active session、Runner child 与 Outbox 全为 0，再停止原生服务，
做静止态同步，最后启动 VM 服务和 health tunnel。任何一步失败都不得手工双开两套实例。

## 回滚

```bash
export PROJECT_ROOT="$HOME/local/h-mini-b2-source-<commit>"
export H_B2_ROLLBACK_DIR="$HOME/local/h-mini-b2-rollback-<timestamp>-pre-rollback"
"$PROJECT_ROOT/deploy/lima/rollback-mini-b2.sh" --confirm-rollback
```

回滚先停 VM Bridge/Runner、ai-memory 和 health tunnel，把 VM 内最新的 users、workspace、
memory、shared、orgs 与控制面配置静止态回迁到 macOS 原生目录，并把 VM 权威状态归档进
`$H_B2_ROLLBACK_DIR/state/vm-state-pre-rollback.tar.gz`，然后才恢复 macOS launchd。
回滚目录必须位于原生部署根和当前代码源之外，并预先创建 `evidence/`；缺目录、落入代码源
或回迁失败时 fail-closed，禁止直接启动带旧状态的原生实例。

health tunnel 使用独立、禁止 SSH multiplex 的连接，确保 launchd 卸载时端口随进程释放。
回滚仍会兼容清理旧版复用连接中的 18775 转发，并以端口实际可绑定作为独立闸门；端口未释放
时输出占用进程并中止。状态回迁完成后先恢复每用户 ai-memory，再启动原生 Runner/Bridge。
