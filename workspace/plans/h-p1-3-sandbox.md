# H-P1.3 · bwrap 沙箱隔离方案（2026-07-24）

> **触发**：P1.1/P1.2 真机验收（2026-07-24）动作③暴露——user agent 用 `GROK_ALLOWED_ROOTS`+cwd 隔离，但带 shell 的 grok 能 `cat` owner 绝对路径文件。目录隔离 ≠ 文件系统隔离。教训见记忆 `feedback_agent_sandbox_dir_vs_fs_isolation`。
> **决策**：P1.3 从「目录约束」升级为 **bwrap OS 级沙箱**，设为**开通任何真实外部用户的前置门**（无 OS 隔离前不开放）。

## 已验证的隔离原语（2026-07-24 dev198 实测）

环境：`/usr/bin/bwrap` 已装，unprivileged userns 开启（`user.max_user_namespaces=124471`），零安装。

实测 bwrap 命令（只挂用户自己目录 + shared，不挂 /home/chuan、不挂 users/ 父目录）结果：

| 测试 | 路径 | 结果 |
|------|------|------|
| 用户自己目录可读 | `/home/agent`（=`/srv/h-platform/users/u-test`） | ✅ 列出 workspace/.session-map.json |
| **越界 owner 文件** | `/home/chuan/feishu-grok-bridge/workspace/PROMPT.md` | ✅ **No such file**（验收缺口这次挡住）|
| 越界 owner 凭据 | `/home/chuan/.grok/auth.json` | ✅ No such file |
| 越界别的用户 | `/srv/h-platform/users/`（父目录） | ✅ No such file |
| 出网代理 | `127.0.0.1:10808`（宿主 xray） | ✅ reachable（`--share-net` 直达宿主网络栈） |

## 挂载矩阵（已验证骨架 + 实施补全）

```bash
bwrap \
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib \
  --symlink usr/lib64 /lib64 --symlink usr/sbin /sbin \
  --ro-bind /etc /etc \
  --ro-bind <NODE_DIR> /opt/node \                    # ~/.local/node，只读
  --ro-bind <GROK_BIN_REAL> /opt/grok \               # ~/.grok/downloads/grok-* 二进制，只读
  --bind /srv/h-platform/users/<uid> /home/agent \    # 用户目录读写=HOME
  --ro-bind /srv/h-platform/shared /shared \          # L0 平台层只读
  [--ro-bind /srv/h-platform/orgs/<org> /org] \       # L1 组织层只读（有 org 才挂）
  --tmpfs /tmp --proc /proc --dev /dev \
  --unshare-all --share-net \                         # share-net 保出网；其余 ns 全隔离
  --setenv HOME /home/agent \
  --setenv HTTP_PROXY http://127.0.0.1:10808 --setenv HTTPS_PROXY http://127.0.0.1:10808 \
  --setenv NO_PROXY <飞书直连域> \
  --chdir /home/agent/workspace \
  /opt/grok/grok -p "<task>" --no-auto-update ...
```

**不挂 = 物理不可达**：`/home/chuan`、`/srv/h-platform/users/<其他uid>`、owner 的 `~/.grok`、bridge 源码——全部不在挂载列表 → 沙箱内路径不存在。

## 剩余未验证风险（实施第一步先打通，no-guessing）

1. **grok 在 bwrap 内能否 headless 跑通**：需挂 node + grok 二进制 + 用户 `.grok`，验证它不依赖未挂载的东西（DNS `/etc/resolv.conf`、`/proc/self`、写 `.grok/logs`、`models_cache` 等）。**用测试用 `.grok`（非 owner 的）跑，避免污染 owner 的 auth/session 状态**。
2. **用户 `.grok` 凭据目录**：BYOS 下每用户有自己的 `/srv/h-platform/users/<uid>/.grok`（含自己 xAI 凭据）。容器挂它 = **文件隔离与凭据隔离二合一**，天然对齐 P1.4。session/logs 需 rw。
3. **skills 三层合成在容器内**：L0/L1 ro-bind 到固定挂载点 + L2 实体；`.grok/skills` symlink farm 要在容器内视角构建（symlink 目标必须是容器内路径，非宿主路径，否则断链）。或改 grok 的 skills 搜索路径 env。
4. 出网 `--share-net` 共享宿主网络栈 → 沙箱内可访问宿主所有 localhost 端口（含 health :18765、其他服务）。P2 用 `--unshare-net` + slirp/代理收窄，或 seccomp 挡非代理端口。P1 内测可接受（用户 agent 不主动扫本地端口）。

## runner 集成

`lib/grok-runner.mjs` `createGrokRunner`：当 `ctx.kind==='user'` 时，spawn 目标从 `grok` 改为 `bwrap <矩阵> grok`（owner 仍直跑 grok，零变化）。挂载矩阵由 `ctx`（uid/org/engine）生成。P1.4 的 kimi runner 同样套这层 bwrap。

## 验收方法（这次要能挡住 + 功能不退化）

- [ ] 沙箱内 `cat /home/chuan/.../PROMPT.md` → No such file（复现验收动作③，这次必须挡）
- [ ] 沙箱内 grok headless 跑通最小任务（读写自己 workspace、出网调 xAI、回中文）
- [ ] 沙箱内读自己 workspace 文件 ✅、读 owner/别的用户 ✅拒
- [ ] skills：L0 公共 skill 可用 + L2 个人 skill 可用 + 同名 L2 覆盖 L0
- [ ] owner Bot 全程零变化（不套 bwrap）
- [ ] 真实用户（Ryan）开通走完整沙箱链路 = P1 隔离门通过

## 实施顺序

1. **打通 grok-in-bwrap**（消除风险 1，用测试 .grok）→ 2. 挂载矩阵定稿 → 3. skills 合成 → 4. runner 集成 → 5. 越界+功能双验收 → 6. 合 main
