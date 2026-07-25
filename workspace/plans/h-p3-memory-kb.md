# H 平台 P3：本地记忆与知识库管理 —— 机制调研与方案分析

> 2026-07-25 · cc · 基于 grok 0.2.111 二进制与官方 README 取真值，非推测
> 需求来源：川哥「给管理台和用户后台增加本地记忆管理/编辑，用户可编辑自己的记忆和逻辑；
> 同时增加本地知识库（飞书来源 + 手动上传）与记忆库原始数据的管理编辑」

---

## 0. 一句话结论

**先解决检索，再谈编辑。** 实测 grok 的记忆索引对中文关键词检索**完全失效**（见 §2），
用户编辑得再好也召不回来。建议主体走 **AGENTS.md 常驻注入**（确定性 100% 命中）+
**自建检索 MCP**（知识库，中文分词自己控），grok 原生 memory 暂不作为主力。

---

## 1. grok build 的实际扩展面（源码级取真值）

`grok 0.2.111`。四个可写入 agent 行为的面：

| 面 | 位置 | 生效方式 | 容量约束 |
|---|---|---|---|
| **AGENTS.md**（规则/逻辑） | `~/.grok/` 全局 → repo root → cwd 逐级 | **全文追加进 system prompt** | **每文件 10000 字符**，超出截断告警 |
| **Memory**（跨会话记忆） | `~/.grok/memory/` | 首轮自动检索注入 + `memory_search`/`memory_get` 工具 | 受检索质量约束（见 §2） |
| **Skills** | `~/.grok/skills` / `/shared` / `/org` | 按需加载 | 已实现三层 |
| **MCP servers** | `[mcp_servers.<name>]`（全局或项目级 `.grok/config.toml`） | 注册为工具 | 工具名空间 `<server>__<tool>` |

**AGENTS.md 细节**（README §AGENTS.md）：
- 文件名认 `Agents.md` / `Claude.md` / `AGENT.md` / `AGENTS.md`
- 扫描顺序：`~/.grok/` → （在 git 仓内时）repo root 到 cwd 每一级
- **深层后加载 = 冲突时深层优先**；被 gitignore 的跳过
- `--rules` 是叠加，不是替换

**Memory 存储结构**（README §Memory）：
- 全局 `~/.grok/memory/MEMORY.md`
- 工作区 `~/.grok/memory/<project-slug>-<hash8>/MEMORY.md`（hash 由 **git remote URL** 派生，
  所以同一仓的 clone/worktree 共享同一记忆目录）
- 会话日志 `<slug>-<hash8>/sessions/`
- **`watcher.enabled` 默认 true —— 监听目录外部改动并重建索引**
  ← 这是「Web 编辑器写文件」可行的关键：外部编辑是**设计内的**集成方式，不是 hack

**索引实现**（从二进制 `xai-grok-memory/src/index.rs` 字符串挖出）：
```sql
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(text, content='')
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_vec USING vec0(embedding FLOAT[...])
-- 降级路径："sqlite-vec not available, falling back to FTS-only search"
```

**配置项真值**（二进制里比 README 全）：
| 段 | 键 | 默认 | 备注 |
|---|---|---|---|
| `[memory]` | `enabled` | **false** | 我们当前也是 false |
| `[memory.search]` | `vector_weight` / `text_weight` | 0.7 / 0.3 | 混检，**向量占主导** |
| `[memory.search]` | `max_results` / `min_score` | 6 / 0.35 | |
| `[memory.embedding]` | `provider` | `"api"` | **当前只支持 "api"，无本地 provider** |
| `[memory.embedding]` | `model` | *(unset)* | **unset = 关闭向量检索** |
| `[memory.chunk]` | `max_chunk_chars` / `chunk_overlap_chars` | 1600 / 320 | |
| 另有 | `memory.search.mmr`（多样性重排）、`memory.search.temporal_decay`（时间衰减）、`memory.dream`（后台巩固）、`memory.writeback` | | README 未展开 |

**注意文档与二进制脱节**：README 写有 `grok memory edit` / `grok memory stats`，
但 0.2.111 实际只有 `grok memory clear`。**别照 README 设计 CLI 依赖。**

---

## 2. 致命发现：中文检索现状 ❌

grok 建 FTS5 表时**没有 `tokenize=` 子句** → 走默认 `unicode61` → 一整串中文被当成**一个 token**。

实测（node:sqlite，同款建表语句）：
```
MATCH '产品'                       → 0 条      ← 搜不到
MATCH '部门'                       → 0 条      ← 搜不到
MATCH '我的部门是产品部负责智能座舱'  → 1 条      ← 只有整句逐字一致才命中
MATCH 'product'                    → 1 条      ← 英文正常
MATCH 'runbook'                    → 1 条      ← 英文正常
```

向量路能救，但**当前救不了**：
- `[memory.embedding] model` 默认 unset → 向量检索关闭，退化为 FTS-only
- `provider` 只支持 `"api"`，**没有本地 provider**
- **xAI 官方 API 参考里没有 embeddings 端点**（只有 `/v1/chat/completions`、`/v1/responses`）
  → 用户的 BYOS xAI key 换不来 embedding
- 二进制里有守卫：`memory embeddings: session credentials withheld for non-first-party endpoint`
  → 想指向自建端点，凭据不会自动带过去，需单独配 key（**能否配通未验证，见 §5 实验项**）

**结论**：现在把中文记忆写进 grok memory，它首轮注入和 `memory_search` 基本召不回来。
**「能编辑」而「检索不到」= 用户投入了却看不到效果**，这是最伤信任的一类功能。

---

## 3. 三条技术路线与取舍

### 路 A：修好 grok 原生 memory 的中文检索
- **做法**：给 `[memory.embedding]` 配一个 OpenAI 兼容的 embedding 端点（自建 bge-small-zh 或第三方）
- **优点**：完全复用 grok 的分块/混检/MMR/时间衰减/dream 巩固，我们零维护检索逻辑
- **阻塞**：`provider="api"` 能否指向自建 base_url + 独立 api_key，**未验证**（必须先做实验）
- **成本**：dev198 上跑一个 embedding 服务（bge-small-zh 约 100MB，CPU 可跑）

### 路 B：AGENTS.md 常驻注入（推荐作主体）
- **做法**：用户/部门/平台三层 AGENTS.md，Web 编辑器直接编辑，同步到沙箱
- **优点**：**零检索、100% 命中**，所见即所得；正好对应川哥说的「用户可编辑自己的记忆和**逻辑**」
- **约束**：每文件 10000 字符硬上限 → 只装「规则、偏好、角色设定、长期约定」，不装大知识库
- **成本**：最低。复用现有 skills 同步管线（控制面 canonical → 执行面落盘）即可

### 路 C：自建检索 MCP server（知识库走这条）
- **做法**：平台提供 `kb_search` / `kb_get` MCP 工具，索引与分词我们自己控（jieba 或 bigram）
- **优点**：中文分词可控；知识库体量不受 10K 限制；权限可按三层隔离
- **成本**：要写 MCP server + 索引管线 + 入库流程
- **参考**：外部方案里 `ai-memory` 正是这个形态（FTS5 + RRF + 只读 JSON API 供前端）

**推荐组合：B 作主体 + C 承接知识库 + A 作为后续实验。**
理由：B 今天就能做且确定性最高；知识库天然超 10K 必须走 C；A 在验证通过前不该压上业务。

---

## 4. 两端各需要什么

### 用户后台（自助）
| 模块 | 内容 | 备注 |
|---|---|---|
| **我的规则** | AGENTS.md 编辑器 | 实时字符计数 + 10000 上限预警（超了会被静默截断，必须提示） |
| **我的记忆** | 条目式 CRUD，分类：事实 / 偏好 / 项目约定 | 底层仍落 Markdown，条目化只是 UI 形态 |
| **我的知识库** | 上传 .md/.txt + 飞书文档拉取；列表 / 启停 / 预览 / 删除 | 启停很重要——知识过期比没有更糟 |
| **生效预览** ⭐ | 「当前实际注入给 agent 的完整内容」一屏可见 | **消除黑盒**。用户最大的困惑是「我写了它到底看没看到」 |

### 管理台（川哥问的重点）
| 模块 | 为什么管理台需要 |
|---|---|
| **平台级规则（L0）** | 全员继承的底线规则（合规口径、禁区、统一话术） |
| **部门级规则（L1）** | 部门约定；**双审批**沿用 skills 的 pending→批准 |
| **知识库三层** | 平台 / 部门 / 个人，与 skills 同构，同一套权限模型 |
| **配额与体积看板** | AGENTS.md 10K 上限、KB 条目数/字节、个人层 50 条上限——**超限是静默截断，必须可见** |
| **内容安全门** | 直接复用 skills 已有的 13 类危险模式扫描；记忆是进 system prompt 的，注入风险等同 skill |
| **变更审计** ⭐ | 谁在什么时候改了哪条规则/知识。**记忆直接改变 agent 行为，出问题必须能回溯**。skills 目前没有审计，这里要补 |
| **模板下发** | 给新用户预置一份规则起步模板，降低冷启动 |
| **失效巡检** | 知识条目「最后更新时间 / 引用次数」，长期没人用或很久没更新的标出来 |

---

## 5. 外部方案调研（GitHub / 全网）

### 与本需求直接相关的项目
| 项目 | 形态 | 可借鉴点 | 不建议整包引入的原因 |
|---|---|---|---|
| [ai-memory](https://github.com/akitaonrails/ai-memory) | FTS5 + graph-neighbor RRF + 可选向量 RRF | **只读 JSON API 给前端**——正是我们要的架构；raw-observation 兜底 | 形态耦合其自身 CLI 工作流 |
| [memsearch](https://github.com/zilliztech/memsearch) | Markdown 即真源 + 混检 + 三层召回 | 「Markdown 是 source of truth，人可读可编辑可版本化」的定位与我们完全一致 | 依赖 Milvus，对我们过重 |
| [sqlite-memory](https://github.com/sqliteai/sqlite-memory) | Markdown + 语义检索 + 离线优先同步 | **deferred embeddings**：先入库后补向量，无 embedding 也能先用 | 绑定其 SQLite 扩展生态 |
| [agentmemory](https://github.com/jayzeng/agentmemory) | MEMORY.md + 日志 + scratchpad | MEMORY.md / SCRATCHPAD.md / 按日文件的三分法很清晰 | 面向单机 coding agent，无多租户 |

### 中文分词方案（路 C 会用到）
| 方案 | 说明 |
|---|---|
| [wangfenjin/simple](https://github.com/wangfenjin/simple) | SQLite fts5 扩展，支持中文 + 拼音，附 `simple_query()`/`jieba_query()` |
| sqlite-jieba-tokenizer | 运行时可加载的 fts5 扩展，中英文分词 |
| ICU tokenizer | 需重编 SQLite 并链接 ICU，部署面大 |
| **bigram 预处理** | 中文切成重叠二元组再入库，**零新依赖**，关键词检索质量够用 —— 起步首选 |

### 已有的内部资产（别重复造）
`reference_agent_memory_oss_landscape`（2026-07-07 六仓源码级深读）里的两条结论直接适用：
1. **中文是分水岭**：选型必查中文路径源码，README 不会写 —— 这次 grok 又验证了一遍
2. **「记忆分层」的本体是 schema + 规则 + 批处理，不是服务能力** —— 不需要引入记忆中间件

---

## 6. 建议分期

| 期 | 内容 | 理由 |
|---|---|---|
| **P3.1** | 三层 AGENTS.md 编辑器 + 生效预览 + 字符上限预警 | 确定性最高、成本最低、直接命中「编辑自己的逻辑」 |
| **P3.2** | 知识库：上传 / 三层 / 安全门 / 启停，复用 skills 同步管线 | 管线现成，只是换一种载荷 |
| **P3.3** | 变更审计 + 配额看板 | 规则一旦影响行为，可追溯是刚需 |
| **P3.4** | 中文检索 MCP（bigram 起步，必要时上 jieba） | 知识库体量起来后才需要 |
| **实验** | 验证 `[memory.embedding]` 能否指向自建 embedding 端点 | 通了则路 A 打开，可回收 grok 原生 memory 的全部能力 |

**先做 P3.1 的判断依据**：它不依赖任何未验证的东西，且用户感知最强（写完立刻生效、可预览）。
P3.4 之前不要向用户承诺「记忆能被搜到」。

---

## 附：本次取证方式（可复现）

```bash
# grok 版本与实际子命令（别信 README，README 领先于二进制）
ssh dev198 '$HOME/.grok/bin/grok --version; $HOME/.grok/bin/grok memory --help'

# 索引建表语句与配置项（二进制字符串取真值）
ssh dev198 'B=$(readlink -f $HOME/.grok/bin/grok); strings -n 6 "$B" | grep -oE "CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts[^;]{0,200}"'
ssh dev198 'B=$(readlink -f $HOME/.grok/bin/grok); strings -n 30 "$B" | grep -A14 "Embedding Settings"'

# 中文分词实测（决定性）
ssh dev198 'node -e "... CREATE VIRTUAL TABLE t USING fts5(text, content=\"\") ... MATCH 产品 ..."'
```
