# Mini A/B POC 回滚记录

## 回滚目标

停止 Mini B 组，不影响 dev198 A 组，不删除审计和幂等证据。

## 操作

```bash
ssh mini-pub 'cd "$HOME/local/h-platform-mini-ab" && sh poc/mini-ab/deploy/uninstall-mini.sh'
```

验收六个端口均无监听：

```bash
ssh mini-pub 'for p in 18110 18111 18112 18113 18114 18115; do ! lsof -nP -iTCP:$p -sTCP:LISTEN; done'
```

运行态保留在：

```text
~/local/h-platform-mini-ab/poc/mini-ab/.runtime
```

需要恢复时重新执行：

```bash
ssh mini-pub 'cd "$HOME/local/h-platform-mini-ab" && NODE_BIN="$HOME/.nvm/versions/node/v22.12.0/bin/node" sh poc/mini-ab/deploy/install-mini.sh'
```

## 代码回滚点

- `9b511be`：Mini Node 22 SQLite 兼容。
- `ef6afc3`：完整 Mini B0 POC。
- `620ec76`：仅架构文档，无 POC 实现。

当前 POC 未接生产 App、生产凭据或真实工具，因此停止 LaunchAgent 即完成业务回滚；不得删除 dev198
服务、用户数据、Outbox 或控制面凭据。
