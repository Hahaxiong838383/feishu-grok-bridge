# 记忆协作两缺口调研：反向回流（不摘原生检索）+ 双真源人工仲裁

日期：2026-08-02 · 作者：cc（Claude）· 状态：**调研完成，待川哥拍板**
证据基线：grok-build 源码 [xai-org/grok-build](https://github.com/xai-org/grok-build)（snapshot 0.2.117 / a422116, 2026-07-31）× 生产二进制 **grok 0.2.118**（strings 对撞确认特性一致）× dev198 真机探针（川哥自有租户 `u-001422f6e5`，3 轮，已还原）。

---

## TL;DR

1. **反向回流不需要摘原生检索，也不需要引第三方项目**：grok 官方把「外部直接编辑 `~/.grok/memory/` 文件」当 first-class 接口（手册明文 + watcher + 启动全量重扫三重机制），我们只需给 memory-sync 加一条**导出腿**（ai-memory `_global`/精选 digest → 租户 global `MEMORY.md`）。**已真机验证端到端可行**（探针 #3 PASS：外部写入 → 新进程启动重扫 → `memory_search` score 1.00 命中，`access_count` 0→2）。
2. 探针过程实锤了 4 个 grok-build 的坑（连字符查询静默失败 / 脚手架连坐过滤 / 追加式写法不可用 / chunks 行数不是索引指标），导出器设计已按坑规避。
3. **原生检索腿的真实现状**：0.2.118 是「FTS5(unicode61) + sqlite-vec 混合」架构，但 **embedding 默认 `model=None` = 向量腿出厂关闭**，生产全租户 `chunks_vec` 0 行 → 实际是 FTS-only，中文纯词查询废（真机实证：同一份内容 ASCII 查得到、「听雨轩」查不到）。开向量腿只差一行 config，但 xAI 无公开 embeddings API，BYOS 通道可用性**未知待实测**。
4. **双真源仲裁**：开源生态没有现成可引的「人工仲裁」产品；但 [memorywire](https://arxiv.org/pdf/2606.01138) 的 diff-and-approve、Mnemos 的冲突三分类、graphiti/[TOKI](https://arxiv.org/pdf/2606.06240) 的 bi-temporal「标记失效不物理删」是可直接借的**模式**。方案 = 写侧纪律（防新增）+ reconcile 检测（发现）+ 用户后台仲裁卡（判决）+ 会话级「两处出处都给、请用户定」（零基建过渡）。

---

## 一、grok 原生记忆系统源码级地图（回答「它到底怎么工作」）

核心引擎独立 crate `xai-grok-memory`（~9.9k 行），官方手册 `crates/codegen/xai-grok-pager/docs/user-guide/13-memory.md`。

### 存储与索引

| 部件 | 事实 | 出处 |
|---|---|---|
| 文件布局 | global `MEMORY.md` + `<slug>-<hash8>/MEMORY.md` + `<ws>/sessions/*.md`，全部 markdown | 手册 §How Memory Is Stored |
| 索引 | 每 workspace 一个 `index.sqlite`：`chunks`（blake3 哈希）+ `chunks_fts`（**FTS5 contentless，未指定分词器 = 默认 unicode61**）+ `chunks_vec`（sqlite-vec vec0，1024 维） | `schema.rs` |
| chunking | 1600 字符/chunk，320 重叠 | 手册 §Index Settings |
| **启动全量重扫** | session spawn 时后台 `list_memory_files()` → 逐文件 `reindex_file`（chunk 哈希比对增量）→ **外部写入「下个 session 必然被索引」** | `spawn.rs:1885-1905` |
| **watcher** | notify 递归监听 `memory/` 的 `*.md` 增删改，**每次搜索前**同步脏文件（会话内外部编辑也能被看到） | `watcher.rs` + `backend.rs` sync phase 1 |
| `list_memory_files` 只枚举三类 | global MEMORY.md / workspace MEMORY.md / sessions/*.md——**放独立文件名的导出文件进不了启动重扫** | `storage.rs:320-355` |

### 检索

- `memory_search` = FTS(BM25) + 向量混合：FTS-only chunk 拿**满分不打折**、单结果显式归一 1.0；向量权重 0.7 / 文本 0.3；默认 `min_score=0.35`、`max_results=6`；session 块 7 天半衰期衰减，global/workspace 常青不衰减（`search.rs`）。
- **首轮自动注入**（默认开）：每 session 第一轮自动以**用户第一条真实消息**为 query 搜记忆注入上下文（<20 字符/问候语退化为固定英文词），`min_score` 默认不过滤；headless ACP 一样走，我们 runner 显式传 `--experimental-memory`（`turn.rs:1694-1706`、`grok-runner.mjs:240-252`）。
- 查询先过 `extract_keywords`（去停用词/纯数字/单字符，按非字母数字切分）再 `OR` 连接（`query_expansion.rs:168`）。

### 写侧（自动捕获的真实触发条件）

| 机制 | 触发门槛 | 我们 headless 场景的实况 |
|---|---|---|
| session 归档 | **≥3 条真实用户消息 且 ≥50 字节**（`hooks.rs`） | 一发任务恒 1 条 → **基本从不触发** |
| /flush | 压缩前/手动 | headless 长任务偶发 |
| dream 巩固 | ≥4h 且 ≥3 个 session 归档；**只重写 workspace MEMORY.md，不碰 global**；消化后删 session 源文件（`dream.rs:390-443`） | 无 session 归档 → 无米下锅 |
| remember | 模型被要求记住时写 MEMORY.md | 依赖显式指令 |

**生产实测（2026-08-02）**：10 个 dev198 租户 global/workspace `MEMORY.md` 内容行数**全为 0**（纯脚手架），session 归档 0–4 个；owner（交互式用法）global 335 行、workspace 31 md/30 sessions——**「租户空、owner 富」的不对称就是关键结构事实**：原生写侧为多轮交互会话设计，一发式 bot 任务喂不饱它；这正是平台自建 memory-capture（每轮捕获→ai-memory）存在的理由。

### 向量腿现状（修正 7-25 的「向量零实现」结论）

- 7-25 结论在**当时与现在的生产配置下现象正确、机制过时**：0.2.118 有完整 sqlite-vec 实现，但 `MemoryEmbeddingConfig::default().model = None`，且 `from_config` 对空 model 直接返回 None → **不配 `[memory.embedding].model` 就永远不算向量**（`memory.rs:42-50`、`embedding.rs:66`）。生产全租户 + owner 的 config 都没配 → `chunks_vec` 0 行（真机 sqlite 直查）。
- `provider = "local"` 只是 config 能解析，**实现零消费**——embedding 只有 API 一条路，POST `{session_base}/embeddings`（OpenAI 形状，走会话同源凭据）。
- [xAI 无公开 embeddings API](https://www.promptfoo.dev/docs/providers/xai/)（官方建议用别家做 embedding；[gRPC 文档](https://docs.x.ai/developers/grpc-api-reference)提到按 key 列 embedding models）→ **BYOS 订阅通道上 `/embeddings` 是否可用 = 唯一未知数，一次探针可测**（自己号 config 加 model → 跑一发任务 → 数 `chunks_vec` 行数）。

---

## 二、真机探针记录（3 轮，全部在川哥自有租户上，已还原）

| 轮 | 写法 | 结果 | 教训（全部进导出器设计） |
|---|---|---|---|
| #1 | 追加块，查 `HMEXP-8f2c41` | 空 | **FTS5 查询含连字符 → `no such column` 语法错被 `unwrap_or_default` 吞成「无结果」**（索引本身已更新：chunk `updated_at` 与任务秒级吻合） |
| #2 | 同文件，查「听雨轩」+`HMEXP 8f2c41`（模型自传 `min_score:0`，参数全对） | 双空 | **脚手架连坐过滤**：`is_content_free` → `is_scaffold_template` = trimmed **<500B 且含标记短语**（含脚手架注释 `Add any cross-project preferences here`）→ 追加后整 chunk 475B 仍被滤。**追加式写法不可用** |
| #3 | **整文件重写、去脚手架标记行** | **PASS**：`听雨轩` 空（unicode61 中文单 token 实证）；`HMEXP 8f2c41` score 1.00 + File 行 + snippet 原文；`access_count` 0→2 | 导出器姿势定型 |

另：chunks 行数不是索引更新指标（小文件同 chunk 原地 UPDATE）——验收认 `updated_at`/`access_count`/FTS 直查。
清理状态：文件已还原；index 内探针文本将在该租户**下次任意 session 启动重扫时自愈回滚**（机制自带，无需人工）。

---

## 三、缺口 1 方案：反向导出腿（推荐）

### 为什么不需要开源项目

- GitHub 全网扫描（`gh search repos "grok memory"`）：最高 5★（[grokermes-memory-vault](https://github.com/krisco65/grokermes-memory-vault)），其余 0–4★ 玩具/概念仓——**没有可依赖的成熟适配层**。
- 更根本：**官方适配层就是文件系统**。手册明文「You can edit memory files directly … The file watcher reindexes your changes」+ MEMORY.md 文件头自带「You can also edit it manually — changes will be indexed on next session」。我们的 memory-sync 已经站在这个接口上读，反向只是加一个 ~100 行导出器 + 测试，比引任何外部仓更可控。

### 设计（待批后实施）

```
ai-memory（hub，唯一可编辑真源）
  ├─ 导入腿（已有）：.grok/memory/**/*.md → 隐私卡口 → ai-memory 页
  └─ 导出腿（新增）：_global 页 + 精选 digest → 租户 global MEMORY.md（物化视图）
```

1. **落点**：global `MEMORY.md` 本体（整文件管理式重写）。三个排除项都有源码依据：独立文件进不了启动重扫（`list_memory_files` 白名单）；workspace MEMORY.md 会被 dream 整体重写；sessions/ 会被 dream 消化删除 + 7 天衰减。global 三个都躲开（dream 不碰 global）。
2. **写法四规**（探针换来的）：整文件重写不追加；**剔除脚手架标记行**；保留非托管外来内容（模型 remember/用户手改的段落原样保留在托管区外）；内容行带 **ASCII 关键词别名**（unicode61 下中文纯词查不到，`weekly-review 周复盘` 这类双语行让 FTS 有 token 可咬）。
3. **防回环**：导出区包在 `<!-- h-export:begin/end -->` 注释内，memory-sync 导入侧剥掉该区段再入库（HTML 注释同时天然不参与 `is_structurally_empty` 判定之外的展示）。
4. **触发**：挂在 `syncUserGrokMemory` 头部（与 `ensureGlobalScope` 同位），内容哈希比对幂等——每任务保鲜、无额外进程。
5. **收益的三个消费面**：`memory_search` 命中；**首轮注入**（query=用户消息，注入默认不过滤 min_score——含 ASCII/数字 token 的任务能零工具调用带出偏好；embedding 开通后升级为中文语义级）；`/memory` 浏览 + `memory_get` + 模型「你记得什么」的答案与平台一致。
6. **教法补丁**（共享行为变更 → bump 契约版本）：hint 补一句「memory_search 查询词用空格分隔、不要带连字符」（连字符会让工具静默返回空）。

### 与「取长补短」目标的对齐

| | 写 | 读 |
|---|---|---|
| 原生 | 交互式长会话自动捕获（owner 场景强项，保留不动） | memory_search + **首轮零成本注入**（导出腿把 ai-memory 精华喂进来后才真正有料） |
| ai-memory | 每轮捕获 + bot 显式写 + 后台编辑（租户场景主力） | 中文语义混检（qwen3 向量 + RRF，现在的主力腿，不动） |

原生检索一根手指都不用摘：它从「查空文件」变成「查 ai-memory 的物化视图」。

---

## 四、缺口 2 方案：双真源检测 + 人工仲裁

### 真源格局（导出腿上线后）

- `SOUL.md`：人格/身份/称呼——人编真源（kimi/omp 托管块已有「身份只认 SOUL.md」先例）
- ai-memory `_global`：偏好/常驻事实——bot 写 + 后台编辑真源
- 原生 global MEMORY.md：**单向物化视图，不是第三真源**（导出器整文件管理，冲突不会在这里新生）

冲突真正的产生面只剩 SOUL.md × `_global`（如时间偏好现在两处各一份）。

### 四层方案（可独立拍板）

1. **写侧纪律（防新增，成本≈0）**：`default-behavioral-rules.md` P 段加一条——偏好/事实类只写 ai-memory（`scope:"global"`），SOUL.md 只承载人格与身份；发现自己要往 SOUL.md 写偏好时改写到记忆。
2. **检测（发现存量）**：reconcile 检查挂 memory-sync 顺路——SOUL.md 事实句 vs `_global` 页做对比（LLM 走既有 18241 代理），冲突写 `memory/<uid>/conflicts.json`，`memory-health` 顺带上报 → 控制面已有的健康徽标处多一种「有 N 处待校准」状态。
3. **仲裁（人工判决，川哥要的）**：用户后台「记忆校准」卡：两版本并排 + 来源 + 时间戳，点选定谳；判决写回赢家，输家**标 `superseded` 不物理删**（借 graphiti/TOKI bi-temporal 范式，留审计可回滚）。借 [memorywire](https://arxiv.org/pdf/2606.01138) 的 diff-and-approve 交互形态 + Mnemos 的冲突三分类（偏好演化/事实纠正/上下文相关——只有「事实纠正」类必须上卡，偏好演化默认新值生效、卡上只留通知）。
4. **过渡缺省（零基建，教法即可）**：冲突未仲裁期间，bot 遇到两处不一致时**两个出处都摆出来请用户当场定**——会话内的人工仲裁，发布教法当天生效。

### 为什么不引开源包

冲突处理是各家记忆引擎的**内嵌环节**而非可拆组件：mem0 是单次 LLM 的 ADD/UPDATE/DELETE 自动决策、graphiti 是写入 3–8 次 LLM 的图管线（栈不合 + 成本），OpenViking AGPL；且它们全是**自动**裁决，「人工判别」恰恰是它们没有、我们控制面两天前刚好建好的东西（用户记忆后台）。借模式不引包。

---

## 五、待川哥拍板

| # | 决策 | 建议 | 依据 |
|---|---|---|---|
| D1 | 反向导出腿（§三） | **做** | 已真机验证端到端；~100 行 + 测试；三个消费面 |
| D2 | embedding 探针（自己号 config 加 `[memory.embedding].model` 试 BYOS 通道） | **做**（一次任务成本） | 成 → 原生腿中文语义活了；败 → 关掉零损失，结论也值钱 |
| D3 | 冲突检测 + 后台仲裁卡（§四 2/3） | 做，优先级次于 D1 | 存量冲突目前已知仅时间偏好一处，不急但会累积 |
| D4 | 写侧纪律 P 规则 + 「两处出处请用户定」教法（§四 1/4） | **做**（教法级，当天生效） | 防新增 + 零基建过渡 |
| D5 | memory_search 连字符教法补丁 | 随 D1 一起 | 已实锤的静默失败坑 |

署名：cc（Claude）| 2026-08-02

---

## 附：D2 探针结果（2026-08-02，实施日补记）

用川哥自己号的 BYOS 订阅凭据（OAuth JWT）经 xray 通道实测 `api.x.ai/v1`：

| 请求 | 结果 | 含义 |
|---|---|---|
| `GET /v1/models` | 200，模型清单正常 | 凭据与通道本身是好的（对照组） |
| `GET /v1/embedding-models` | **200 `{"models":[]}`** | 端点存在、鉴权通过，**但该订阅 team 无任何 embedding 模型** |
| `POST /v1/embeddings`（探路名） | 404 `does not exist or your team … does not have access` | 同上 |

**结论：BYOS 通道下 grok 原生向量腿暂不可开启**——不是网络或配置问题，是 xAI 未向该订阅开放 embedding 模型。跟进方式：定期（或用户反馈检索变强时）重打 `GET /v1/embedding-models`，清单非空当天在 `USER_GROK_CONFIG_TEMPLATE` 的 `[memory.embedding]` 配上 model 即点亮。在此之前，导出腿的 **ASCII 锚设计是原生检索的唯一通路**（D1 已按此实现）。
