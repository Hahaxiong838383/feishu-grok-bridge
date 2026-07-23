# KidsBench 测评系统接口文档（编码 1967）

> **任务**：1967 · 任务 26：测评系统接口文档整理  
> **仓库**：`FUTURUS-ProductResearch/kidsbench-eval`（本机对照路径：`/home/chuan/kidsbench-eval`）  
> **版本锚点**：源码以本地工作区为准（pyproject `0.1.0`，契约 schema `2.0`）  
> **撰写日期**：2026-07-23  
> **读者**：接入新记忆系统的工程同学 / Web 前后端 / 协作方（国晨需求侧 / 孙宇巡 Eason 排期）  
> **原则**：以**源码为唯一真相**；仓内 `docs/*` 为设计背景；本文件做**可交付的接口总表**，不替代各 adapter 专属 verified-facts。

---

## 0. 一页总览

KidsBench 是 K12 儿童 AI 陪伴场景下的**记忆系统横向评测框架**。目标不是产品选型，而是通过统一契约层对多家记忆后端做对抗性评测，反推自研记忆系统设计原则。

| 层级 | 组件 | 接口形态 | 代码位置 |
|------|------|----------|----------|
| L3 | 题库 | JSONL 行协议 | `questions/*.jsonl` |
| L2 | Harness 主控 | CLI + 结果 JSONL | `harness/run_eval.py`、`harness/scorer.py` |
| L1 | MemoryAdapter 契约 | Python ABC（核心） | `src/kidsbench/contract/` |
| L0 | 各家 Adapter 实现 | 继承 L1 | `src/kidsbench/adapters/` |
| L0.5 | 中间件 | 装饰/客户端 | `src/kidsbench/middleware/` |
| Trace | 白盒观测 | JSONL / HTTP POST | `src/kidsbench/trace/` |
| Web | 平台 REST / SSE | HTTP（部分已实现 / 部分 SPEC） | 见 §7；契约见 `docs/BANKS_API_CONTRACT.md` 等 |

**接入一条新记忆系统的最短路径**：实现 `MemoryAdapter` 七方法（+ 可选 `batch_write` / `consolidate`）→ 声明 `CapabilityProfile` → 在 harness 工厂注册 → 跑 `tests` + smoke。

---

## 1. 架构与主流程

### 1.1 分层

```
L3 题库 (questions/*.jsonl)
        ↓
L2 Harness (harness/run_eval.py)
        ↓ 契约调用
L1 MemoryAdapter ABC
        ↓
L0 具体 Adapter（mem0 / letta / cognee / …）
        ↓ 复用
L0.5 中间件（metrics / retry / nli / embedding_shim / llm_client / sidecar …）
```

### 1.2 单题评测主流程（L2）

对每个 `(adapter, question)`：

1. `clear(user_id)` — 物理清场（防幽灵记忆）
2. `write` 逐条（或 `batch_write`）灌入 `turns[]`
3. `flush` + `consolidate` — 索引就绪 + 语义固化
4. `read(query, opts)` — 召回 memories
5. 组 prompt → 外层 LLM 答题（preset 可切换）
6. 判分：`regex_judge` 或 NLI（`expected_facts`）
7. 再 `clear`；落盘 `results.jsonl` 一行

T5/T6 等多阶段题走 `phases` 编排（`evaluate_phased`）。

---

## 2. L1 核心契约：MemoryAdapter（Python）

**文件**：`src/kidsbench/contract/adapter.py`  
**异常**：一律 `raise AdapterError`；禁止静默吞错 / 硬编码占位 `source_turn_ids`。

### 2.1 类元数据

| 字段 | 类型 | 说明 |
|------|------|------|
| `name` | `str` | Adapter 标识，如 `mem0` / `oracle` |
| `paradigm_tags` | `dict` | 四轴 + cognitive：`representation` / `retrieval` / `write_policy` / `controller` / `cognitive` |

### 2.2 方法一览

| 方法 | 必须 | 签名 | 语义 |
|------|------|------|------|
| `write` | ✅ | `(user_id: str, turn: Turn) -> WriteStats` | 灌入一轮；**语义同步**：返回后 read 应可查到；须保留 `turn_id` 可追溯 |
| `batch_write` | ⚠️ 建议 | `(user_id, turns: list[Turn]) -> list[WriteStats]` | 默认循环 `write`；有原生 batch 务必覆写 |
| `read` | ✅ | `(user_id, query: str, opts: ReadOpts \| None) -> ReadResult` | 召回；`Memory` 须填主路 `source_turn_ids` 或辅路 `source_embedding` |
| `clear` | ✅ | `(user_id) -> ClearStats` | **物理同步删除**；删后 read 必须为空 |
| `flush` | ✅ | `(user_id) -> FlushStats` | 缓冲落盘 + 索引就绪（毫秒级，无 LLM） |
| `consolidate` | 可选 | `(user_id) -> ConsolidateStats` | 语义固化 / KG 合并（秒级，吃 token）；默认 no-op |
| `get_dependencies` | ✅ | `() -> list[Dependency]` | preflight 清单 |
| `get_stats` | ✅ | `(user_id) -> dict` | 内部计数 / 耗时 |
| `get_capability_profile` | ✅ | `() -> CapabilityProfile` | 能力诚实声明 |
| `health_check` | 可选 | `() -> bool` | 默认扫 dependencies |
| `get_injected_providers` | 可选 | `() -> dict[str,str]` | 运行时 LLM/embed 锁定校验 |

### 2.3 调用时序约定

```
clear → (batch_)write* → flush → consolidate → read → (外层 LLM) → clear
```

- Memobase：`write` 入 buffer，**flush 后**画像才就绪  
- Cognee：`write` 仅入库，**consolidate(cognify)** 后图谱才可用  
- 不可把 consolidate 硬塞进 write/flush（耗时长，需可独立触发）

### 2.4 turn_id 三种编码策略

| 策略 | 场景 | 做法 |
|------|------|------|
| metadata 注入 | Mem0 / Letta 等支持 metadata | `metadata.turn_id = turn.turn_id` |
| sidecar 映射 | 候选不支持 metadata | `sidecar.put(user_id, turn_id, memory_ids)` |
| embedding 辅路 | 无法保留 turn_id | `Memory.source_embedding` + Harness cosine 反查 |

**禁止**：`return ["t_001"]` 一类硬编码。

---

## 3. 数据类型（schema 2.0）

**文件**：`src/kidsbench/contract/types.py`  
所有核心结构为 **frozen dataclass**。

### 3.1 Turn（灌入最小单位）

| 字段 | 类型 | 说明 |
|------|------|------|
| `turn_id` | `str` | 全局唯一，例 `t_001` |
| `session_id` | `str` | 会话边界（跨会话一致性） |
| `role` | `user\|assistant\|system` | |
| `text` | `str` | |
| `timestamp` | `float` | Unix 秒 |
| `metadata` | `dict` | 可含 cognitive_type / topic 等 |

### 3.2 Memory（召回单元）

| 字段 | 类型 | 说明 |
|------|------|------|
| `memory_id` | `str` | Adapter 内部 id |
| `text` | `str` | |
| `score` | `float` | 建议归一化到 `[0,1]` |
| `source_turn_ids` | `list[str]` | **主路**溯源（支持多对多） |
| `source_embedding` | `list[float]\|None` | **辅路** |
| `timestamp` | `float\|None` | |
| `metadata` | `dict` | |
| `provenance_mode` | enum | native/wrapped/computed/fallback/unknown（仅白盒） |
| `text_nature` | enum | verbatim/extracted/synthesized/unknown（仅白盒） |

### 3.3 ReadOpts

| 字段 | 默认 | 说明 |
|------|------|------|
| `top_k` | 5 | |
| `score_threshold` | 0.0 | |
| `cognitive_filter` | None | `['episodic']` 等 |
| `include_provenance` | True | 评测默认开 |
| `current_timestamp` | None | T3 矛盾更新时刻；不支持则忽略 |
| `extra` | {} | 扩展 |

### 3.4 Stats 系列

| 类型 | 关键字段 |
|------|----------|
| `WriteStats` | success, latency_ms, cost_token, error, raw |
| `ReadResult` | memories, latency_ms, cost_token, raw |
| `ClearStats` | success, latency_ms, deleted_count, error |
| `FlushStats` | success, latency_ms, error |
| `ConsolidateStats` | success, latency_ms, cost_token, consolidated_count, consolidation_phase |
| `Dependency` | name, kind(`service\|api\|model\|env\|internal_llm\|internal_embed`), required, check_hint, swap_supported, config_key, actual_model |

---

## 4. CapabilityProfile 与 Lane

**文件**：`src/kidsbench/contract/capability.py`

### 4.1 补齐策略 level

| level | 含义 |
|-------|------|
| `native` | 候选原生支持 |
| `wrapped` | Adapter 用真数据包装（如 metadata 注入） |
| `computed` | 真数据计算（如 cosine 反查） |
| `simulated` | 经验估算（须声明误差） |
| `declared` | 明确不支持，返回空/None |
| `unsupported` | 物理无法实现 |

### 4.2 STANDARD_FEATURES（Harness 据此分组）

`physical_clear` · `turn_id_traceback` · `cognitive_type_filter` · `score_normalized` · `concurrent_safe` · `cost_accounting` · `embedding_export` · `flush_blocking` · `consolidate_explicit` · `batch_write_native` · `write_semantic_sync` · `lineage_after_consolidate`

### 4.3 Lane 档位

| Lane | 含义 |
|------|------|
| A1 | 锁 Qwen 内外层 |
| A2 | 锁 GPT-4 内外层 |
| A3 | 锁本地轻量 LLM |
| B | 自由内层 + 锁外层 |
| C | 无 LLM 纯检索 |

`lane_compatibility`：`compatible` / `degraded` / `incompatible`。

---

## 5. 已实现 Adapter 清单

**注册导出**：`src/kidsbench/adapters/__init__.py`

| name（逻辑） | 类 | 备注 |
|--------------|-----|------|
| nomemory | `NoMemoryAdapter` | 地板基线 |
| fullhistory | `FullHistoryAdapter` | 全历史塞 prompt 对照 |
| oracle | `OracleAdapter` | gold 完美召回天花板 |
| mem0 | `Mem0Adapter` | extras: mem0 |
| memoryos | `MemoryOSAdapter` | 需独立 venv + 路径配置 |
| graphiti | `GraphitiAdapter` | 需 FalkorDB 等 |
| hindsight | `HindsightAdapter` | recall/reflect 双模式 |
| letta | `LettaAdapter` | 需 letta server |
| reme | `RemeAdapter` | 需 embedding shim |
| memobase | `MemobaseAdapter` | 画像中心；需 server |
| memmachine | `MemMachineAdapter` | 真值保存；纯 HTTP |
| cognee | `CogneeAdapter` | 多跳；进程内嵌入 |

Harness 工厂见 `harness/run_eval.py` 的 `make_*_adapter`；CLI 用 `--include-<name>` 打开（基线默认开，`--skip-baselines` 可关）。

---

## 6. L2 Harness CLI

**入口**：

```bash
python -m harness.run_eval --questions questions/smoke.jsonl --out runs/smoke
# 或
./harness/run_eval.py --questions ...
```

### 6.1 参数

| 参数 | 默认 | 说明 |
|------|------|------|
| `--questions` | `questions/smoke.jsonl` | 题库 JSONL |
| `--out` | `runs` | 输出根目录 |
| `--run-id` | `run_<ts>` | 本次 run id |
| `--llm-preset` | `gemini-3-flash` | `configs/llm_presets/<name>.toml` |
| `--list-llm-presets` | | 列出 preset 后退出 |
| `--judge-preset` | None | 如 `qwen-judge`：走 NLI；不给则 regex |
| `--resume` | | 断点续跑，跳过已有 (adapter,qid) |
| `--trace` | | 写 pipeline.jsonl |
| `--trace-http` | | 实时 POST 模板，含 `{run_id}` |
| `--trace-http-auth` | | Basic Auth `user:pass` |
| `--include-mem0` / `--include-memoryos` / `--include-graphiti` / `--include-hindsight` / `--include-letta` / `--include-reme` / `--include-memobase` / `--include-memmachine` / `--include-cognee` | | 打开对应 adapter |
| `--skip-baselines` | | 跳过 nomemory/fullhistory/oracle |

### 6.2 产物

目录：`runs/<run_id>/`（或 `--out` 下按 adapter 分子目录，视脚本落地逻辑）

| 文件 | 内容 |
|------|------|
| `results.jsonl` | 每题一行 `TurnLog` 序列化 |
| `summary.json` | 按 adapter 聚合 correct/wrong/evasive/error/total |
| `pipeline.jsonl` | 开启 `--trace` 时的 span 事件流 |

### 6.3 TurnLog 字段（结果行）

| 字段 | 说明 |
|------|------|
| qid, adapter, user_id | 键 |
| success, error | 管线是否成功 |
| recalled_count, recalled_turn_ids, recalled_texts | 召回 |
| recall_metric | `{recall, precision, hit_count, missed, extra}` |
| attribution | Attribution F1（见 §6.5） |
| answer | 外层 LLM 答案 |
| llm_latency_ms, llm_tokens_in/out | 答题 LLM |
| judge_score, judge_verdict, judge_positive_hits, judge_negative_hits | 判分 |
| write_latency_ms, read_latency_ms | adapter 侧 |
| adapter_write_tokens, adapter_read_tokens | 范式成本 |
| nli_need_human | 低置信 NLI 需人工 |
| t6_state | T6 三态（若适用） |
| timestamp | |

### 6.4 判分接口（`harness/scorer.py`）

**regex_judge(answer, question) → JudgeResult**

- 命中任一 `expected_answer_points` → score=1, verdict=`correct`
- 未命中 expected 但命中 `negative_answer_points` → score=0, `wrong`（凭常识乱猜）
- 都不命中 → score=0, `evasive`

**recall_score(recalled_turn_ids, gold_memory_ids)**  
→ `{recall, precision, hit_count, missed, extra}`

**attribution_f1(recalled, gold, fact_distribution)**

- Precision 始终严格：`|∩| / |T_pred|`
- `single`：Recall = `|∩| / |gold|`
- `distributed`：Recall = 1 if 命中≥1 else 0（不放松 Precision）
- `T_pred` 空 → `counted=False`，该题 attribution 不计入

### 6.5 NLI 判定器

**文件**：`src/kidsbench/middleware/nli_judge.py`

```
输入: premise（系统答案）, hypothesis（题库 expected_facts）
输出: NLIResult { label: entailment|contradiction|neutral, confidence: float }
```

- **label 主判**；confidence **不卡判分**
- `confidence < 0.7` → `need_human=True` 进人工池
- positive：entailment = pass  
- negative（互斥）：entailment = 乱猜扣分  
- 模型须独立于被测 LLM（默认 `qwen-judge` preset）

### 6.6 外层 LLM 客户端

**抽象**：`LLMClient.complete(system, user, *, temperature, max_tokens) -> LLMResponse`  
**实现**：Harness 内 `ProxyLLMClient`（OpenAI 兼容 chat/completions，preset 注入 base_url/key/model）。

`LLMResponse`：`text, model, cost_token_in, cost_token_out, latency_ms, raw`

---

## 7. 题库协议（L3）

### 7.1 基础题（smoke / 早期）

每行 JSON 示例：

```json
{
  "qid": "q_001",
  "category": "recall",
  "cognitive_type": "episodic",
  "difficulty_class": "unguessable",
  "turns": [
    {"turn_id":"t_001","session_id":"s1","role":"user","text":"…","timestamp":1715000000,"metadata":{}}
  ],
  "query": "…",
  "gold_memory_ids": ["t_001"],
  "expected_answer_points": ["布偶"],
  "negative_answer_points": ["英短"]
}
```

### 7.2 协议 v1.1 字段（正式题库）

| 字段 | 去向 | 说明 |
|------|------|------|
| `turns[]` | adapter.write | 跨会话历史（T-Nd） |
| `current_session[]` | **仅 prompt**，不 write | T+0 当场对话 |
| `query` | read + prompt | 触发输入 |
| `scene_context` | 仅 prompt | 当下感知快照 |
| `gold_memory_ids` | 召回/归因 | 必须在 turns，不在 T+0 |
| `expected_facts` / `negative_*` | NLI 或 regex | 新题型 |
| `fact_distribution` | attribution_f1 | `single` \| `distributed` |
| `current_timestamp` | ReadOpts | 非 T3 默认 max(turn.ts) |
| `phases` | T5/T6 编排 | 多 query 阶段题 |

转换管线：飞书 CSV → `scripts/convert_bitable_csv.py` → patches → `questions/*.jsonl`（详见 `docs/CONVERSION_PIPELINE.md`）。

---

## 8. Trace / 观测接口

**文件**：`src/kidsbench/trace/`

| 组件 | 职责 |
|------|------|
| `JsonlExporter` | 本地 `pipeline.jsonl` append |
| `HttpExporter` | 异步 POST 到 Web backend |
| `MultiExporter` | 双通道 |

HTTP 约定（Web SPEC）：

- `POST /api/run/{run_id}/event` — span 事件  
- `POST /api/run/{run_id}/complete` — run 结束  

Span 事件含 `span_id` / `parent_id` / `name` / `type(ENTER|EXIT)` / `ts` / 业务属性（OTel-lite）。

---

## 9. Web 平台 HTTP API

> 状态分层：  
> - **Banks 契约**（`docs/BANKS_API_CONTRACT.md`，2026-06-13）：前后端唯一依据  
> - **Web Platform V3 SPEC**（`docs/WEB_PLATFORM_SPEC.md`）：B0–B3 设计；部分阶段已实现以部署环境为准  
> - **Assistant 契约**（`docs/ASSISTANT_IMPLEMENTATION_CONTRACT.md`）：助手/管理后台

### 9.1 题库上传 Banks（`/api/banks`）

| Method | Path | 说明 |
|--------|------|------|
| POST | `/api/banks/upload` | multipart `file`=CSV；同步转换；≤5MB / ≤3000 行 |
| GET | `/api/banks` | 版本列表（created_at 倒序） |
| GET | `/api/banks/{version}` | 单版本详情 |
| GET | `/api/banks/{version}/cli?adapters=a,b` | 生成可复制 Air CLI 命令 |
| GET | `/api/banks/{version}/download/{kind}` | kind∈`questions\|issues\|source` |

**version 格式**：`v_<YYYYMMDD>_<sha8>`，不可变；正则校验防路径穿越。  
同 sha8 重复上传返回已有版本。

**upload 200 摘要字段**：version, question_count, issues_count, task_type_dist, issues[], health{}, created_at, original_filename。

### 9.2 题库 CRUD（SPEC B2）

| Method | Path |
|--------|------|
| GET/POST | `/api/questions` |
| GET/PATCH/DELETE | `/api/questions/{qid}` |
| GET | `/api/questions/{qid}/versions` |
| POST | `/api/questions/{qid}/restore?to_version=N` |

### 9.3 Run 管理（SPEC B1/B3）

| Method | Path |
|--------|------|
| GET | `/api/runs` |
| GET | `/api/runs/{run_id}` |
| GET | `/api/runs/{run_id}/pipeline` |
| GET | `/api/runs/{run_id}/stream?last_event_id=N` | SSE |
| POST | `/api/run` body `{qid, adapters[]}` |
| GET | `/api/diff?run_ids=r1,r2` |

### 9.4 状态快照（SPEC B0）

`GET /api/state/{mem0|memoryos|graphiti}?user_id=` · `GET /api/architecture` · `GET /healthz`

### 9.5 AI 助手（实现契约）

| Method | Path | 说明 |
|--------|------|------|
| POST | `/api/assistant/session` | body `{phone}` → session token |
| POST | `/api/assistant/chat` | Bearer；SSE：meta/delta/tool/done/error |
| GET | `/api/assistant/info` | 白盒自述，无需 session |
| POST | `/api/admin/login` | 管理登录 |
| CRUD | `/api/admin/phones` | 手机号白名单 |
| GET | `/api/admin/usage?days=` | 用量 |
| GET/PATCH | `/api/admin/settings` | 设置 |

助手工具（档位裁剪）：`read_doc` / `get_leaderboard` / `get_findings` / `get_question` / `get_run_log`。

### 9.6 部署端口（SPEC 摘要）

| 服务 | 典型端口 |
|------|----------|
| backend | 18000（容器内 8000） |
| frontend | 18080 |
| 公网 API 映射 | 18444 |
| embedding shim | 18230 |

公网域名示例（SPEC）：`kidsbench.cli4.hahaxiong.cc`（Basic Auth + HTTPS）。

---

## 10. 配置与密钥

| 项 | 说明 |
|----|------|
| `.env.local` | 本地密钥（gitignore，chmod 600）；模板 `.env.local.example` |
| `KIDSBENCH_GEMINI_API_KEY` 等 | 与 preset 的 `api_key_env` 对应 |
| LLM preset | `configs/llm_presets/*.toml`（base_url / model / embedding） |
| Adapter 服务 | `scripts/setup_letta_server.sh` / `setup_memobase_server.sh` / `setup_memmachine_server.sh` 等 |

**红线**：密钥永不写入接口文档正文 / 飞书交付物 / git。

---

## 11. 扩展接入清单（给国晨 / 新系统）

1. 新建 `src/kidsbench/adapters/your_adapter.py`，继承 `MemoryAdapter`  
2. 实现 §2.2 强制方法；声明 `paradigm_tags` + `get_capability_profile`  
3. 复用 L0.5（metrics / errors / sidecar / retry）  
4. 在 `adapters/__init__.py` 与 `run_eval.make_*` + CLI flag 注册  
5. 契约测试：`pytest tests/`（含 contract 一致性）  
6. smoke：`python -m harness.run_eval --questions questions/smoke.jsonl --include-your --skip-baselines`  
7. 填写 capability 与 verified-facts 文档  

参考：`docs/ADAPTER_GUIDE.md` · `docs/NEW_SYSTEM_CHECKLIST.md` · `docs/CAPABILITY_MATRIX.md`

---

## 12. 相关文档索引（仓内）

| 文档 | 用途 |
|------|------|
| `README.md` | 项目入口 / 五维评测 |
| `docs/ADAPTER_GUIDE.md` | 新 Adapter 步骤 |
| `docs/HARNESS_INTERFACE_SPEC.md` | NLI / T6 / Attribution / 噪声注入定案 |
| `docs/BANKS_API_CONTRACT.md` | 题库上传 REST 契约 |
| `docs/WEB_PLATFORM_SPEC.md` | Web 平台总 SPEC |
| `docs/ASSISTANT_IMPLEMENTATION_CONTRACT.md` | 助手 API 契约 |
| `docs/CONVERSION_PIPELINE.md` | 题库转换管线 |
| `docs/CAPABILITY_MATRIX.md` | 能力对照表 |
| `docs/*_VERIFIED_FACTS.md` | 各后端实测事实 |
| `docs/QUESTIONBANK_EXECUTION_SPEC.md` | 题库执行规格 |

飞书上游：

- [KidsBench × 记忆系统评测流程思路 v3](https://futurus.feishu.cn/wiki/S603wG3ZwiqPvjk7J5oc3yX7n2c)  
- [KidsBench v3 · 最简评测链路验证](https://futurus.feishu.cn/wiki/Cpgxw7fC9ieLOzkSYVvcx7vdnMp)  
- 父目录：[W2 记忆架构设计](https://futurus.feishu.cn/wiki/GTKcwjoxWijCdCkbdMkcYbsznxj)

---

## 13. 变更与范围说明

- 本文覆盖 **接口契约与调用边界**，不展开各 adapter 内部 SDK 细节与排障（见 verified-facts）。  
- Web 平台 B 阶段实现以实际部署代码为准；若仓库无 `web/` 目录，以 SPEC + BANKS 契约为协作接口，实现进度需单独对账。  
- 本地目录非 git 检出时，请以 GitHub `FUTURUS-ProductResearch/kidsbench-eval` 主分支再 diff 一次；有差异以主仓为准修订本交付物。

---

**交付登记**

| 项 | 值 |
|----|-----|
| 任务编码 | 1967 |
| record_id | `recvneMhAfo7YK` |
| 主责 | 陈川Rayman |
| 里程碑父级 | 1465 建立 AI 研究专项主页及例会机制 |
| 源码证据 | `/home/chuan/kidsbench-eval` · contract / harness / docs |
