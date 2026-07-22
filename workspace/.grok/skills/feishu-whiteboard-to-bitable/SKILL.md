---
name: feishu-whiteboard-to-bitable
description: >
  将「产品研究部 4.0 2026」飞书画板中的部门目标/子目标/月度里程碑，按 kidshub AI 闭环样板
  搬运到多维表格「2026年公司&部门目标/计划/任务管理表」。用于画板→多维表结构化入库、
  创建 4.x 里程碑树、补全子记录。Triggers: 画板到多维表、搬运目标、bitable 里程碑、
  whiteboard to base、按样板填表、kidshub 样板格式、/feishu-whiteboard-to-bitable。
---

# 飞书画板 → 多维表格（4.x 目标树）

按 **kidshub AI 闭环样板**（用户手工填入的标准格式）搬运。只写画板/用户给定原文，禁止猜补。

## 何时使用

- 用户说：画板搬到多维表 / 按样板创建子目标与里程碑 / 继续 4.1-x 入库
- 源：飞书 wiki 画板（部门 4.0 目标表 + 月度卡片）
- 目标：多维表任务管理表中的 **4.x 里程碑 / 4.x 任务** 树

## 先读参考（必读）

1. `references/template-sample.md` — 金样板字段与树形（recvcCzKMMHWFv）
2. `references/field-mapping.md` — 画板列/月卡 → 表字段映射
3. 需要写记录时：`lark-cli base +record-upsert --help` / `+record-batch-create --help`（CellValue 约定）

## 目标表（默认）

| 项 | 值 |
|---|---|
| 标题 | 🪐 2026年公司&部门目标/计划/任务管理表 - P2 |
| Wiki | `https://futurus.feishu.cn/wiki/OP4wwwuv8iIxHJkRswCccBHbnGe` |
| table | `tblWV1bopvDT6DTr` |
| view（参考） | `vewtgglpKH` |
| base_token | 用 `lark-cli base +url-resolve --url "<url>" --as bot` 解析（当前曾解析为 `UVtzbzTSta1eiMs0Fytcd4BIn7e`，以实时返回为准） |

画板源（参考）：

| 项 | 值 |
|---|---|
| 文档 | 产品研究部 - 4.0 2026 |
| Wiki | `https://futurus.feishu.cn/wiki/Z7Gmw9jMGiHoyrkYt96cLYFtnkg` |
| whiteboard_token | URL 的 `blockToken` 或 `docs +fetch` / 画板节点 |

## 树形结构（样板强制）

三层（可缺任务层，但里程碑层必须按月拆开）：

```
L0  4.1-x 部门年度业务目标（通常已存在；层级=4.1部门年度业务目标）
 └── L1  子目标 / 4.x里程碑（如 kidshub AI 闭环整段 Q3-Q4）
      ├── L2a 月度 4.x里程碑（7–12 月各一条，或画板给出的月份）
      │    └── L3  4.x任务（可选；可先建占位「任务 1：」）
      └── L2b …
```

关系字段（样板实测）：

| 关系 | 字段 | 值 |
|---|---|---|
| L2/L3 → L1 | `承接里程碑` | `[{"id":"<L1_record_id>"}]` |
| L2 → L1 或 L3 → L2 | `父记录 8` | `[{"id":"<直接父级 record_id>"}]` |
| L1 → L0 | `承接4.x` | `[{"id":"<4.1-x record_id>"}]` |

> 样板中 L1 的 `承接里程碑` 曾自指；L2/L3 的 `承接里程碑` 一律指向 **L1**。新建时：L2/L3 必填 `承接里程碑=L1`；L3 的 `父记录 8=对应 L2`；L2 的 `父记录 8=L1`。

## 字段填写规则（按层）

### L1 子目标（4.x里程碑）

| 字段 | 来源 / 规则 |
|---|---|
| `层级分类*` | 固定选项：`4.x里程碑` |
| **`3.1 公司目标`** | **主列**：必须以 **`子目标 N：`** 开头（N=画板 4.x 下子目标序号，如 1/2/3…）+ 全文，例：`子目标 1：Q3-Q4 完成 kidshub AI 闭环…` |
| `目标描述*` | 子目标全文**不加**「子目标 N：」前缀（便于检索） |
| `关键指标*` | 画板「完成标准」条目，多条用换行 |
| `任务/目标交付物要求*` | 画板「指标定义」；**月度拆到 L2，L1 不塞月卡** |
| `责任部门` | 默认 `产品研究部`（除非用户/画板另有） |
| `状态` | 已开始写 `进行中`，否则 `未开始`（勿猜进度） |
| `任务关注度*` | 按用户/组织约定；样板 L1：`公司重点关注工作` + `CEO重点关注工作` |
| `主责人*` | 用户指定；ID 必须已解析，禁止编造 ou_ |
| `预计开始/完成时间*` | L1 可空；月度写在 L2 |
| `下半年调整` | formula 只读时勿写 |
| `承接4.x` | 指向已有 4.1-x 记录 |

### L2 月度里程碑（4.x里程碑）— 字段分工（用户更正 2026-07-17）

| 字段 | 来源 / 规则 |
|---|---|
| `层级分类*` | `4.x里程碑` |
| **`3.1 公司目标`** | **月份标题/里程碑描述**（与 L1 同列），**必须以 `里程碑：` 开头** + 月份标题，如 `里程碑：7 月（现状梳理与体系框架搭建）` |
| **`目标描述*`** | **仅阶段性目标句**（不加「里程碑：」前缀），如 `阶段性目标：体系框架完成，高优先级玩法初步明确。` |
| **`任务/目标交付物要求*`** | **月份标题下的具体动作 bullets**（不要带月份标题行、不要带阶段性目标句） |
| `关键指标*` | 该月若有独立指标则填；否则可空 |
| `预计开始时间*` / `预计完成时间*` | 该月区间；`YYYY-MM-DD HH:mm:ss` |
| `主责人*` / `责任部门` / `状态` | 同组织约定 |
| `承接里程碑` | **L1 子目标 id**（月度挂在子目标下） |
| `父记录 8` | **L1 子目标 id**（子记录关系；树视图靠此嵌套） |
| `承接4.x` | **留空**（勿写 L0；否则月度会与子目标在 4.1 下平级展开） |

> 写入前若 `3.1 公司目标` 已有 `里程碑：` 前缀则不要重复添加。

### L3 任务（4.x任务）

| 字段 | 来源 / 规则 |
|---|---|
| `层级分类*` | `4.x任务` |
| **`3.1 公司目标`** | 任务正文主列（如 `任务 1：…`），与 L1/L2 同列 |
| `目标描述*` | 建议与 `3.1 公司目标` 同步写，便于检索 |
| `承接里程碑` | L1 id |
| `父记录 8` | **对应 L2** id |
| 时间 | 可空 |

## 工作流（严格执行）

### Step 0 — Skills-first + Active Plan + 身份与表确认

1. **Skills-first**：本 skill 已加载；多步任务初始化 `plans/_active-plan.md`（见 `ACTIVE_PLAN_TEMPLATE.md`）
2. `lark-cli base +url-resolve --url "<多维表url>" --as bot`（user 可用时优先 user 写）
3. `+field-list` 核对字段名与 select 选项真实值（`4.x里程碑` / `4.x任务` / `进行中` / `未开始` / 部门名）
4. 定位 L0：`+record-search --keyword "4.1-x…" --search-field 目标描述*`，拿到 `record_id`
5. 预算档：默认 `normal`；批量全树可用 `heavy`；同类 API 失败 ≥3 熔断

### Step 1 — 读画板（只摘目标）

1. `lark-cli whiteboard +query --whiteboard-token <T> --output_as raw --as bot --output ./wb_raw`
2. 解析表单元格：年度目标 / 子目标 / 完成标准 / 指标定义 / 依赖
3. 解析月度 composite 卡：只取**当前子目标**对应 y 层卡片，禁止混入其它子目标月卡
4. 输出「搬运草案」Markdown 给用户确认（或用户说「按样板直接写」再写）

### Step 2 — 建 L1（若不存在）

1. 先 search 是否已有相同 `目标描述*` / kidshub 关键词 → 有则 **update**，禁止重复建
2. `+record-upsert` 或 `+record-batch-create` 写入 L1 字段
3. 记下 `record_id` = L1

### Step 3 — 建 L2 月度（1 月 1 条）

1. 按时间排序 7→12（或画板实际月份）
2. 每条：`承接里程碑=L1`，`父记录 8=L1`，`层级分类*=4.x里程碑`
3. 批量创建后回读校验条数与时间轴

### Step 4 — 建 L3 任务（挂在**各月 L2 下**）

1. **默认**：把该月 L2 `任务/目标交付物要求*` 的每条 bullet 拆成一条 L3  
   - 文案：`任务 1：…` / `任务 2：…` / `任务 3：…`（序号按 bullet 顺序）  
2. 每条：`承接里程碑=L1`，**`父记录 8=对应月度 L2`**（禁止挂到 L1），`承接4.x=L0`  
3. 仅当月卡无动作 bullet 时，才允许空占位 `任务 1：`；**不要编造**画板没有的任务

### Step 5 — Auditor 校验（必须全部通过再汇报完成 · BrainPilot）

> **禁止**仅凭 `ok:true` 报完成。必须 list/get **回读**字段。父子字段名以表为准：优先 `产品研究部父记录视图【勿删】`，同步 `父记录 3`；旧文档中的「父记录 8」等同此语义。

```bash
# 子树回读
lark-cli base +record-list --base-token <BT> --table-id <TBL> --as bot \
  --filter-json '{"logic":"and","conditions":[["承接里程碑","==","<L1>"]]}' \
  --limit 100 --format json

# 抽查
lark-cli base +record-get --base-token <BT> --table-id <TBL> --record-id <L1|L2|L3> --as bot --format json
```

校验清单（Auditor）：

- [ ] L1 唯一；`3.1 公司目标` 以 **`子目标 N：`** 开头；`目标描述*` 无前缀全文；`关键指标*`=完成标准
- [ ] L2 条数 = 画板月卡数；`3.1` 以 **`里程碑：`** 开头；父记录 → L1
- [ ] L2/L3 `承接里程碑` → L1；L3 父记录 → **对应 L2**（禁止挂 L1）
- [ ] 抽查 ≥1 L1 + ≥1 L2 + ≥1 L3 字段与前缀
- [ ] 无叠写前缀；无编造 ou_/月卡；未写 formula 字段
- [ ] 更新 `plans/_active-plan.md` Completed 证据 + `plans/<slug>-bitable.md`


### Step 6 — 通知用户

回报：新建/更新了哪些 record_id、树形摘要、校验结果、已知空字段（如实）。

## 进展 / 交付物回填（若用户要求写进展）

默认搬表可不写 `进展`；一旦用户要求补进展/对齐引用：

1. **人话优先（R20）**：写清做了什么、跟谁对齐、卡点、下一步、交付在哪
2. 可带编码/链接作索引，**禁止**只堆「对齐编码 + 原文长标题 + 表侧状态」
3. 引用他人任务：用姓名+编码一句带过，进展空就写「对方还没写进展/还没开始」，不编造完成度
4. `3.1 公司目标` 保留表内/画板**原文**便于搜索；进展字段不要复读整段标题
5. 写后 Auditor 回读 `进展` 是否人类可读

## 禁止事项

1. **禁止猜测**完成标准、指标数字、负责人、时间
2. **禁止**把整块画板所有月卡塞进单条 L1 而不拆 L2（样板 L1 曾混粘，**新建应以拆 L2 为准**）
3. **禁止**覆盖用户已有非空正文，除非用户明确要求 overwrite
4. **禁止**在 user 未授权时反复尝试破坏性写；写失败先报告权限
5. **禁止**把「进展」写成编码/标题机器句（见 R20）

## 命令速查

```bash
# 解析
lark-cli base +url-resolve --url '…' --as bot

# 读画板
lark-cli whiteboard +query --whiteboard-token TOKEN --output_as raw --as bot --output ./raw

# 查重 / 读子树
lark-cli base +record-search --base-token BT --table-id TBL --keyword '…' --search-field '目标描述*' --as bot
lark-cli base +record-list --base-token BT --table-id TBL --as bot \
  --filter-json '{"logic":"and","conditions":[["承接里程碑","==","recXXX"]]}' --limit 100 --format json

# 写（确认后）
lark-cli base +record-upsert --base-token BT --table-id TBL --as bot \
  --json '{"目标描述*":"…","层级分类*":"4.x里程碑","责任部门":"产品研究部","承接里程碑":[{"id":"recL1"}],"父记录 8":[{"id":"recL1"}]}'
```

## 与记忆

- 样板详情：`plans/kidshub-ai-loop-bitable.md`、`plans/kidshub-ai-loop-children.md`
- 画板全量：`plans/product-research-dept-4.0-2026.md`
- 每次成功搬运后更新/追加对应 `plans/*-bitable.md`
