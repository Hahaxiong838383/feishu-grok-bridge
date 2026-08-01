# B2 路线 A（Mini · Lima VM 承载 bwrap）· POC 完成，割接待做

川哥 2026-08-02 拍板路线 A（详见 `docs/architecture/2026-08-01-b2-isolation-options.md`）。
选型定 **Lima**：VM 内是标准 Linux，`lib/sandbox.mjs` 零改造；CNCF Incubating。
没选 Apple container 的原因：它是每容器一 VM 的模型，与「一台常驻 VM 承载多租户
bwrap」的形态不匹配，且 1.0 才两个月。

## 已完成（2026-08-02 00:2x，全部实测）

| 事实 | 证据 |
|---|---|
| Lima 2.2.0 装好 | `brew install lima` 走 Mini 本机 Xray（`HTTPS_PROXY=http://127.0.0.1:10808`） |
| VM `h-b2` READY | VZ 后端，Ubuntu 26.04 LTS，2C/4G/100G，`limactl start` 12 秒就绪（镜像已缓存） |
| bwrap 0.11.1 可用 | VM 内 apt 直装 |
| **sandbox.mjs 参数形态原样跑通** | `--unshare-all --share-net --ro-bind … --proc --dev --tmpfs --clearenv --die-with-parent --chdir` 执行成功 |
| 越界测试拦截 | 挂载外的 secret 文件 `No such file`（铁律 3 的复验形态） |

### 两个网络坑（重来的人必踩，已各实测一次）

1. **ubuntu 云镜像必须直连**：走 Xray 代理下载 `cloud-images.ubuntu.com` 会
   `unexpected EOF` 断流；直连 840KB/s 且支持断点续传。与 GitHub 的规则**相反**。
2. **默认模板会去 GitHub 拉 nerdctl** 并卡死（Mini 直连 GitHub 不通）。
   我们不需要容器运行时——`limactl create --containerd=none` 直接绕开。
   若将来真要 GitHub 资产，用 `scripts/mini-github-fetch.sh` 拉好后放
   `~/Library/Caches/lima/download/` 对应条目。

## 待完成（割接清单，按序）

1. **资源规格**：2C/4G 是 POC 规格。参考 dev198 的实际负载定正式规格
   （`limactl edit` 可调）。
2. **执行面进 VM 的形态决策**（需要拍板）：
   - a. 整个 bridge + runner-worker 搬进 VM（Mini macOS 侧只留 Lima 守护）
   - b. 只把 runner-worker（bwrap 沙箱面）搬进 VM，bridge 留 macOS
   - b 改造小（runner 与 bridge 已是独立进程 + IPC），但 IPC 要跨 VM 边界改通道；
     a 是 dev198 形态的完整复刻，改造为零但资源占用大。
3. **数据面**：`data/users`、`memory/`（含 per-uid ai-memory 实例）搬 VM 内
   还是 Lima mount 共享？ai-memory 的 sqlite 在 mount 的 9p/virtiofs 上有
   WAL 锁风险——**倾向搬进 VM 内盘**，用 rsync 割接。
4. **VM 出站**：VM 内访问 host 的 Xray 走 `host.lima.internal:10808`（Lima 内置
   host 别名）；grok 出网配置要跟着改。
5. **开机自启**：launchd 拉 `limactl start h-b2`（照 `com.hplatform.*` 现有形态）。
6. **隔离验收**：真实租户跑越界测试（铁律 3）+ 双层验证（VM 边界 + bwrap）。
7. **割接**：`users.json` 的 executionSite 不变（仍是 mini），变的是 Mini 站内
   的执行位置；健康端口/healthz 结构不动最好，动了要同步 `ops/deploy-sites.sh`
   的 MINI_HEALTH。

## 常用命令

```bash
/opt/homebrew/bin/limactl list                 # VM 状态
/opt/homebrew/bin/limactl shell h-b2           # 进 VM
/opt/homebrew/bin/limactl start|stop h-b2
```
