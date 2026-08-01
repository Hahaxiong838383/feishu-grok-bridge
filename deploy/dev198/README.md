# dev198 基础设施配置

systemd user unit、drop-in 与 LLM 代理脚本的版本控制入口。这些东西原来只存在于机器上，
手工建的，**丢了没法恢复**。

对撞与同步一律走脚本，别手敲：

```bash
ops/verify-dev198-config.sh          # 仓内 == 机上？（只读，默认）
ops/verify-dev198-config.sh --pull   # 机上 → 仓内（追认手工改动，改完必须 git diff 逐条审）
ops/verify-dev198-config.sh --push   # 仓内 → 机上（先备份，再 daemon-reload）
```

**仓库是真源，机器是部署目标**——与 bridge 代码同一模型。`--pull` 只在「机上手工改过、
要把改动追认进仓库」时用。

## 放了什么

| 位置 | 内容 |
|---|---|
| `deploy/systemd/` | 28 个 unit / timer / drop-in（清单在 `ops/verify-dev198-config.sh` 的 `UNITS`，**只此一份**） |
| `deploy/dev198/ai-memory-llm-proxy/proxy.py` | ai-memory 的 LLM 代理（PRIMARY=Studio Ollama，FALLBACK=火山方舟） |

纳入判据：**丢了没法恢复，且不含任何身份或凭据**。

## 明确没放什么（每条都有理由）

| 排除 | 理由 |
|---|---|
| `hx-permission-after-0900.*` | Description 与脚本名带真实人名，属一次性运维。身份标识只留生产机，不入 Git |
| `kidsbench-ollama-shim.*` | KidsBench 项目的，不属 H 平台 |
| `default.target.wants/` `timers.target.wants/` | 运行态 symlink，由 `systemctl enable` 生成；其中 `h-memory@<uid>` 还带租户 uid |
| `*.bak-*` | 机上备份残留 |

`h-memory@.service` 放的是**模板**。per-uid 实例（`h-memory@u-xxxx.service`）由平台按
`users.json` 动态 enable，属运行态，不进 Git。

## 凭据：只留指针，正文绝不进 Git

以下文件都在 dev198 上、权限 600，**内容一个字都不在这个仓库里**。
下面只记「在哪、有哪些键、怎么恢复」。

| 文件 | 键 | 怎么恢复 |
|---|---|---|
| `~/.config/ai-memory/llm-proxy.env` | `PROXY_HOST` `PROXY_PORT` `PRIMARY_LLM_BASE_URL` `PRIMARY_LLM_MODEL` `PRIMARY_LLM_API_KEY` `PRIMARY_LLM_TIMEOUT` `FALLBACK_LLM_BASE_URL` `FALLBACK_LLM_MODEL` `FALLBACK_LLM_API_KEY` `FALLBACK_LLM_TIMEOUT` `NO_PROXY` | PRIMARY 指本机 Ollama（不校验 key，填占位即可）；FALLBACK 的火山方舟 key 从火山控制台重新签发 |
| `~/.config/ai-memory/env` | `AI_MEMORY_AUTH_TOKEN` `AI_MEMORY_EMBEDDING_*` `OPENAI_API_KEY` `AI_MEMORY_LLM_*` `LLM_API_KEY` | token 自行生成；两个 KEY 是 ai-memory 强制非空的占位 |
| `~/.config/ai-memory/config.toml` | 14 行含 key/token | owner 自己那个 ai-memory 实例的配置 |
| `~/.config/xray/config.json` | 节点 uuid | 从节点提供方重新取 |
| `~/feishu-grok-bridge/.env` | 平台全部 secret | 已在 `.gitignore`；键名清单见仓库根 `.env.example` |
| `/srv/h-platform/memory/<uid>/auth.token` | 每租户实例 token | 由 `ensureUserMemory` 自动生成 |

⚠️ `NO_PROXY` 必须写**具体 IP**，不能写 CIDR——Python 的 urllib 与 httpx 都只做字符串
后缀匹配，`192.168.0.0/16` 对它们完全无效，内网请求会被 Xray 接走并回空 body 的 503。

## 出站代理有三个注入点，改一个不够

2026-07-31 出过事故：`/etc/environment` 指向 Mini 的旧 DHCP 地址，Mini 换手动 IP 后
9 个 Bot 全线不可用 12 分钟。当时只修了其中一个注入点就宣布收工，登录 shell 仍是死地址。

| 注入点 | 位置 | 在不在这个仓库 |
|---|---|---|
| 两个 Bot 服务 | `feishu-grok-{bridge,runner-worker}.service.d/10-proxy.conf` | ✅ 在 |
| 登录 shell | `~/.config/proxy-mini.env`（由 `.profile:36` 加载） | ❌ 不在（用户 dotfile） |
| 系统级 | `/etc/environment` | ❌ 不在（需 root） |

改代理地址时三处都要过一遍。unit 级 `Environment=` 优先于继承来的环境。

## 从零重建的顺序

1. `git clone` 本仓库到 `~/feishu-grok-bridge`
2. `ops/verify-dev198-config.sh --push` 下发 unit（会先备份机上现有的）
3. 按上表补齐各 `.env` / `config.toml` / `config.json`（**这一步必须人来做**，仓库里没有）
4. `systemctl --user daemon-reload`
5. `systemctl --user enable --now` 需要的服务；per-uid 的 `h-memory@<uid>` 由平台自动拉起
6. `ops/verify-dev198-config.sh` 复跑，应 29 项全一致
