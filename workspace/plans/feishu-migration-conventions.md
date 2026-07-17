# 飞书目标搬运 · 当前约定与进度（落盘）

> 更新：2026-07-17（小可 AI 搬完 + 经验沉淀）

## Skill
- 名称：`feishu-whiteboard-to-bitable`
- 路径：`workspace/.grok/skills/feishu-whiteboard-to-bitable/`（镜像 `~/.grok/skills/…`）
- 对外分享：**仅**用 `workspace/exports/feishu-whiteboard-to-bitable-skill-public.md`（已脱敏）
- 目标表：`tblWV1bopvDT6DTr` · base 以 `+url-resolve` 为准
- 画板源：产品研究部 4.0 2026

## 字段分工（最终）

| 层 | 3.1 公司目标 | 目标描述* | 任务/目标交付物要求* | 关键指标* |
|---|---|---|---|---|
| L1 子目标 | **`子目标 N：`+全文**（N=画板序号） | 全文无前缀 | 指标定义 | 完成标准 |
| L2 月度 | **`里程碑：`+月份标题** 如 `里程碑：7 月（…）` | **阶段性目标**句（无「里程碑：」） | 月卡动作 bullets | 可空 |
| L3 任务 | `任务 1：…` | 同步正文 | 可空 | 可空 |

### 关系（必齐，漏一项树会挂不齐）

| 层 | 承接里程碑 | 父记录 8 | 承接4.x |
|---|---|---|---|
| L1 子目标 | 可自指 | **None** | → L0（4.1-x）**仅 L1 写** |
| L2 月度 | → **L1 子目标** | → **L1 子目标**（子记录） | **留空**（写了会在 4.1 下与子目标平级） |
| L3 任务 | → L1 或月度 L2 | → **对应月度 L2** | 可空 |

## 已搬进度（4.1-1 产品研究部）

| # | 子目标 | L1 | 备注 |
|---|---|---|---|
| 1 | kidshub AI 闭环 | `recvcCzKMMHWFv` | 金样板 |
| 2 | 端侧 App 游戏化玩法 | `recvcCA3GTZmHU` | 替换原 D4 |
| 3 | **小可 AI 交互品质** | `recvpBpYYv5ilF`（原占位「里程碑 3」） | L2 2495–2500 · L3 2501–2506 · 详见 `plans/xiaoke-ai-quality-bitable.md` |
| 4 | **体验迭代与原型验证** | `recvpBtDqes4gP`（原占位「里程碑 4」） | L2 2508–2513 · L3 2514–2519 · 详见 `plans/prototype-validation-bitable.md` |

### 常用人员 open_id（小可 / 原型验证）
- 主责人*：陈川Rayman `ou_6bde3a204c8499a3b6c26677c7c9a070`
- 协作人：刘子贤 `ou_7387f4b9c8b976abf4bdb8c20a15f8ec`；罗哲瑞 `ou_575f94d7244ac3e5b5258238cb681bda`
- 小可延迟完成标准：用户确认按 **≤1000ms（P90）**

## 进度（2026-07-17 更新）
- **4.1-1** 子目标 A–D 已搬完（见上表）
- **4.1-2** 运营推广：已对齐月度任务树（见 `product-ops-41-2-bitable.md`）
- **4.1-3** 50x G2 替换 + 贾维斯子目标：已搬（`50x-baseline-roadshow-bitable.md` / `jarvis-confidential-demo-bitable.md`）
- **4.1-4** AI 专项：格式已对齐（`ai-special-research-414-bitable.md`）
- **待办可选**：旧 G2 任务 270/271 清理；4.2 组织等其它部门目标

## 经验教训（必读）

### 1. 前缀对称
- L1 `3.1` → **`子目标 N：`**（N 对齐画板 4.1-x 下子目标序号，如 A→1、B→2）
- L2 `3.1` → **`里程碑：`**
- 写入前查重前缀，禁止叠写

### 1.1 4.1-1 序号对照
| N | 画板 | L1 |
|---|---|---|
| 1 | A kidshub AI 闭环 | `recvcCzKMMHWFv` |
| 2 | B 游戏化玩法 | `recvcCA3GTZmHU` |
| 3 | C 小可 AI | `recvpBpYYv5ilF` |
| 4 | D 体验原型验证 | `recvpBtDqes4gP` |

### 2. 字段分工不要再混
- L2：`3.1`=标题，`目标描述*`=阶段性目标，`交付物`=当月动作 only  
- 禁止把整年 7–12 月卡粘进 L1 交付物

### 3. 子树关系要「抄样板」不是「只写一半」
- **月度是子目标的子记录**：L2 必须 `父记录 8`+`承接里程碑`→L1，且 **不要** 写 `承接4.x`（否则在 4.1 视图与子目标平级）  
- 仅 L1 子目标写 `承接4.x`→L0  

### 4. 完成标准冲突以用户确认为准
- 画板「完成标准」与「指标定义」数字可能不一致（小可 100ms vs 1000ms）  
- **先标红给用户，确认后再写入**；确认后全字段统一

### 5. 人员字段：禁止编造 ou_
- bot 通讯录 scope 极窄，多数同事 **搜不到**  
- 可靠路径：  
  1) 从本表已有记录读 `主责人*`/`协作人` 的 open_id；或  
  2) 用户在 **L1 手工点选一人** → Agent 读取后 **批量同步整树**；或  
  3) `lark-cli auth login`（user + contact:user:search）  
- `主责人*` multiple=false；`协作人` multiple=true  
- 人员变更时默认同步 L1+L2+L3（用户说「都」）

### 6. 占位行替换
- 用户会先建「里程碑 N」空 L1（自指 承接里程碑/父记录 8）→ **update 该 L1**，再挂 L2/L3，勿另建重复 L1

### 7. 对外 skill 脱敏
- 真实 wiki/base/record/ou_/姓名/企业域名 **不得**进公开导出  
- 公开包：`exports/feishu-whiteboard-to-bitable-skill-public.md`

### 8. Git
- 本仓 remote：`git@github.com:Hahaxiong838383/open-feishu-mcp-server.git`  
- 推送分支：`feishu-grok-bridge`（**不 force 覆盖** 远程 `main`，远程是 MCP server 原历史）  
- SSH 公钥需挂在 GitHub 账号

## 其它本机相关
- ai-memory：LLM 代理 Studio→Ark 兜底；embedding 本地 qwen3-embedding
- feishu-grok-bridge：`bridge.mjs` 飞书卡片排版
