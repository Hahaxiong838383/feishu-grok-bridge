# H 平台 P3：本地记忆与知识库管理 —— 机制调研与方案分析（v2）

> 2026-07-25 · cc · **v2 修正版**。v1 的核心结论被推翻，原因见 §0。
> 全部数据来自 dev198 实测（二进制字符串 / SQLite 词表 / 真实 HTTP 调用），非推测。

---

## 0. v1 错在哪（必读，避免重蹈）

v1 我只看了**多租户沙箱里新生成的空 grok 配置**（`[memory] enabled = false`、无 embedding），
就断言「平台没有可用的 embedding，中文检索是死的，需要自建检索 MCP」。

**川哥指出后全面摸排 dev198 才发现：owner Bot 早已有一整套记忆系统在生产运行。**

| v1 的说法 | 实际 |
|---|---|
| 「没有 embedding 可用」 | 本机 + Studio 两个 ollama 都跑着 `qwen3-embedding:0.6b`，火山 doubao 也通 |
| 「需要自建检索 MCP」 | `ai-memory` 1.14.0 已在跑，功能远超我打算造的 |
| 「grok 中文检索坏 / ai-memory 好」 | **两者用同一个分词器，毛病一样**（见 §2） |
| 「observations 该补向量」 | **完全错**——observations 95% 是工具调用流水，不是检索目标（见 §4） |

**教训**：调研「平台有没有 X」时，只看新建实例的默认配置 = 只看了一个空房间。
必须扫**生产实例**（owner 的 `~/.grok/config.toml`、`~/.local/bin`、`systemctl --user list-units`）。

---

## 1. 现存系统实况（dev198）

```
ai-memory 1.14.0（Rust 单二进制 24MB）
  MCP        127.0.0.1:49374/mcp   ← owner grok config 已挂（Bearer 认证）
  Web UI     127.0.0.1:49374/web   ← 只读 wiki 浏览器（Tailwind SPA）
  只读 API   /api/v1/projects、/api/v1/search（其余 404）
  数据       15MB SQLite + 3.4MB Markdown wiki
  规模       48 页（46 有向量）/ 49 会话 / 19,967 observations
  hooks      ~/.grok/hooks/ai-memory.json（会话生命周期自动灌）
  服务       systemd --user: ai-memory.service + ai-memory-llm-proxy.service
```

**wiki 结构**：`wiki/<workspace-uuid>/<project-uuid>/{plans,sessions,decisions,notes,products,preferences,skills,_lint,_meta.md,log-YYYY-MM.md}`
——`_meta.md` 存 `project: <name>` + `repo_path`，**project 按代码仓划分**（关键，见 §5）。

**LLM 主备**（`llm-proxy.env`，与川哥印象相反，**配置是对的**）：
| | 实际 |
|---|---|
| 主 | Studio 局域网 ollama `10.9.1.155:11436` · qwen2.5:3b · 25s |
| 备 | 火山方舟 `ark.cn-beijing.volces.com/api/coding/v3` · deepseek-v4-flash · 60s |

---

## 2. 中文检索：两套系统同病，且都只是「碰巧能用」

grok 与 ai-memory 的 FTS5 建表：
```sql
-- grok
CREATE VIRTUAL TABLE chunks_fts USING fts5(text, content='')
-- ai-memory
CREATE VIRTUAL TABLE observations_fts USING fts5(title, body, content='observations',
    tokenize="unicode61 remove_diacritics 2 tokenchars '/_-'")
```
**都是 unicode61**。实测同内容同查询，两种配置结果**完全一致**（全 0）。

那 ai-memory 为什么查得到？倒出真实词表（`fts5vocab`）才看清：

```
「飞书」   在词表，89 次   ← 能查到
「记忆」   在词表，88 次   ← 能查到
「机器人」 不在词表        ← 查不到
「飞」     不在词表
最长中文 token：len=26「产品侧提出的需求进入开发排期与交付的周期往往长于预期」
```

**真相**：unicode61 把每段**连续中文**压成一个 token。记忆内容是 Markdown 结构化的
（`**飞书**`、`飞书 ↔ Grok`、`- 飞书通道`），ASCII 与标点把长串切开，
让高频短词**碰巧**独立成词；而整句中文散文变成一个没人会查的巨型 token。

→ **中文关键词检索能用，但靠的是内容格式而非分词能力，不可依赖。**
→ 真正可靠的中文检索腿是**向量**——ai-memory 有（页级），grok 原生没有（默认 unset）。

---

## 3. Embedding 链路实测对比

测试文本：38 个汉字的中文句子。

| 链路 | 维度 | 冷启 | 热调用 | 结论 |
|---|---|---|---|---|
| 本机 ollama `:11434` qwen3-embedding:0.6b | 1024 | 3251ms | **114 / 123ms** | ✅ 当前在用，最快 |
| Studio ollama `:11436` 同模型 | 1024 | 1950ms | 206 / 102ms | ✅ 通，RTT 58ms；依赖 Studio 开机 |
| 火山 `doubao-embedding-vision` | **2048** | — | 317 / 297ms | ✅ 通，但慢 2.5x + 计费 + 出网 |
| 火山 `doubao-embedding-text-240715` | — | — | — | ❌ `404 UnsupportedModel`（coding plan 端点不支持文本向量模型） |
| kidsbench `BAAI/bge-small-zh-v1.5`（`:18230` shim） | 512 | — | — | ⏸ 未启动；模型已缓存 173MB。注意 `:18231` 跑的是 **chat** shim，不是 embedding |

**结论：保持本地 qwen3-embedding 为主。** 热调用比火山快 2.5 倍、不计费、不出网，
0.6b 对这个用途完全够。**换 doubao 要付出全量重算代价**（2048d vs 现配置 1024d，
`embedding_dim` 一改，46 条页向量全部作废，需重跑 `ai-memory embed`）。

火山那条留作 Studio 关机时的兜底即可——但注意**它是 LLM 兜底链路的配置**，
embedding 目前并没有配兜底（`embedding_base_url` 单指本机 :11434）。

---

## 4. observations 是什么 —— 以及为什么不该给它补向量

```
kind 分布（共 19,967 条）：
  9848  pre-tool-use      ← 工具调用前
  9207  post-tool-use     ← 工具调用后
   473  user-prompt
   224  session-start
   213  stop
     2  pre-compact
```

**95% 是工具调用流水 = 审计轨迹，不是记忆内容。**

ai-memory 的设计本就是两层：
```
observations（原料 / 审计，FTS-only）
      ↓ LLM 巩固
pages（检索面，FTS + 向量）  ← 48 页，46 页有向量
```
`observation_embeddings` 表**根本不存在**，是 by design，不是遗漏。

→ **v1 说的「给 observations 补向量」是错的方向**：给 1.9 万条 `pre-tool-use` 做向量化，
是把审计日志当检索目标，涨存储、召回全噪声。

**真正的瓶颈在别处**：`status` 显示 LLM provider `unknown (no calls yet)`，
48 页 vs 19,967 条原料，比例明显偏低 —— **巩固链路没怎么跑起来**。
该补的是巩固，不是向量。

---

## 5. 接入 H 平台的关键设计点

### 5.1 隔离维度不匹配（第一个必须拍板的点）
ai-memory 的 `project` 按**代码仓**划分（`_meta.md` 里带 `repo_path`），
H 平台的隔离维度是**人**。建议映射：
- `workspace = 用户`（uid）
- `project = 该用户的工作区`

这样 `purge-project` / `move-project` / `rename-project` 的语义都还成立，
且 `ai-memory user add` 的多用户 token 正好按人发。

### 5.2 现成能力 vs 要补的
| 能力 | ai-memory 现成 | H 平台要补 |
|---|---|---|
| 多用户 | `user add` + users 表 + 每人 token + 非 root 403 | 与 H uid 打通、token 托管 |
| 只读浏览 | `/web` UI + `/api/v1/{projects,search}` | 反代 + 鉴权桥接 |
| 编辑 | `write-page`/`read-page`/`delete-page` + git checkpoint 可回滚 | **Web 编辑器（写侧）** |
| 审批 | `pending-writes approve/reject` | 接管理台 UI |
| 遗忘 | `forget-sweep`（salience×衰减+访问提升） | 看板 |
| 隐私 | 内置 secret 剥离（bearer/sk-/JWT/PEM/`~/.ssh` 等） | — |
| 知识库导入 | `bootstrap`（LLM 摘要 git log/README/docs 成种子页） | **飞书文档源** |

**两个现成的口子正好给我们用**：
- `--web-ui-dir <DIR>` — 换成自己的 SPA，`/api/v1` 只读 API 照常挂
- `--base-path` + `--web-slug` — 反代到子路径，注入 `<base href>`，前端不用重编译

### 5.3 规模建议
- **<20 人**：单实例足够。一个 24MB 进程 + 0.6b 模型；SQLite 现在 15MB/2 万条，远未到瓶颈。
- **几十~百人**：先出问题的是**巩固用的 LLM 调用**（每会话一次），不是存储也不是检索。
  扩展顺序：巩固队列错峰/限流 → 按部门拆实例。别过早分库。

---

## 6. 安全项

- `~/.config/ai-memory/config.toml` 的 **`token_pepper` 是明文**，文件权限 664。
  按其自身注释，单用户 bearer 模式下不读取，**但一启用多用户就生效** → 接入 H 前必须 `chmod 600`。
- `--enable-web` 的官方警告：「**能访问 MCP 端点的人就能浏览整个 wiki**」。
  当前 bind 是 loopback，安全；反代出公网前必须在反代层加鉴权。

---

## 7. 修订后的分期建议

| 期 | 内容 | 变化 |
|---|---|---|
| **P3.1** | 三层 AGENTS.md 编辑器 + 生效预览 + 10000 字符预警 | 不变（不依赖任何未验证项） |
| **P3.2** | 接入 ai-memory：uid↔workspace 映射、token 托管、反代 `/web` | **新增，替代 v1 的「自建检索 MCP」** |
| **P3.3** | 写侧编辑器（`write-page`）+ 管理台审批（`pending-writes`） | 复用现成命令 |
| **P3.4** | 巩固链路补跑 + 飞书文档导入（仿 `bootstrap`） | **替代 v1 的「补向量」** |
| ~~自建检索 MCP~~ | — | **取消**，已有更成熟的 |

**不再需要的实验**：v1 列的「验证 grok memory embedding 能否指向自建端点」
——既然 ai-memory 这条腿已经通且更强，grok 原生 memory 可以保持关闭。

---

## 8. 阶段 0 门控结果（2026-07-25 实测）：**隔离不成立**

建两个测试用户后，用 A 自己的 token：

```
GET /api/v1/projects  → HTTP 200，返回全部 5 个 project（与 root 完全相同）
search「飞书」        → 命中 3 条 owner 私有内容
search「记忆」        → 命中 5 条
对照：伪造 token 401 ✓ / 无 token 401 ✓ / owner root 200 ✓
```

→ **ai-memory 的多用户是「归属标注」而非「隔离边界」**。配置注释原文
「Without these, the bearer token authenticates the request but leaves it anonymous.
Set them to label root-token writes in the audit log」已暗示，当时未当作否定证据。
**任何持有有效 user token 的人可读全库。**

### 结论：走预案分支「每用户一实例」

| 维度 | 账 |
|---|---|
| 资源 | 单实例 RSS 48MB × 20 ≈ 1GB；dev198 30GB/16 核/load 0.00 → 充裕 |
| 隔离 | **数据物理隔离**（独立 data-dir + DB），强于应用层 scope |
| 运维 | systemd template unit `ai-memory@<uid>.service` + 端口按 uid 派生，可自动化 |
| embedding | 共享同一 ollama（无状态），不复制模型 |

**残留风险（不阻塞，列为加固项）**：沙箱 `--unshare-all --share-net` 共享宿主 loopback，
用户 agent 可扫到他人实例端口；无对应 token 打不进（401 已验证）。彻底解决需沙箱网络隔离
（`sandbox.mjs` 既有 P2 TODO：slirp4netns 或 proxy-only netns）。

### 本次操作的副作用（已告知川哥）
- users 表非空 → 多用户模式生效且不可逆（除非回滚备份 `/tmp/ai-memory-backup-07251539.tar.gz`）
- owner root token 与 MCP `tools/list` 实测均正常，**owner Bot 不受影响**
- 测试用户只能 `expire` 不能 delete（设计上保留行维持历史归属），现为 expired
- `config.toml` 权限 664 → **600**（token_pepper 随多用户模式生效）
