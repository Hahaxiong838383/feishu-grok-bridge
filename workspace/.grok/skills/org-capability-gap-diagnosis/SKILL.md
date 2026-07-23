---
name: org-capability-gap-diagnosis
description: |
  产品研究部 4.2-2 组织能力缺口诊断：机制 V1、访谈人话版、Q3/Q4 执行任务与多维表回写。
  Triggers: 组织能力缺口, 能力诊断, 2770, 2774, 2775, 3176, 3177, 3178, 3179,
  访谈日历, 缺口报告, 专项候选 2771, Q3 诊断, Q4 诊断, 产设AI 诊断,
  /org-capability-gap, 组织能力机制
version: 1.0.0
metadata:
  role: leader
  subgoal: "2770"
  mechanism_wiki: "https://futurus.feishu.cn/wiki/OZqxwQexCimbiEkZDN1czdwXn5J"
  interview_wiki: "https://futurus.feishu.cn/wiki/GXETwR5I4ict1rkVPDacbKycn7b"
---

# 组织能力缺口诊断（4.2-2 / 2770）

## 何时用

- 用户提到：组织能力缺口 / 诊断机制 / Q3·Q4 诊断 / 编码 2774–2775 / 3176–3182 / 访谈三线
- 要排访谈日历、收材料、写评分草稿、出 2775 报告、收敛 2771 专项候选
- 要改机制文档或访谈稿并回写表

## 身份与红线

- 默认 **管理** 身份；交付文档/wiki 节点 **`--as user`**（R21）
- 进展 **人话**（R20）：做了啥 / 跟谁 / 卡点 / 下一步 / 交付在哪；禁止编码标题堆砌
- **不进** 个人绩效 / 360；不编造 ou_ / 进度
- 文中数字 = 多维表字段 **「编码」**
- `export LARK_CLI_NO_PROXY=1`

## 单一事实源（文档）

| 文档 | Wiki | 本地 |
|------|------|------|
| 机制 V1 | https://futurus.feishu.cn/wiki/OZqxwQexCimbiEkZDN1czdwXn5J | `workspace/leader/exports/2774_org_capability_gap_mechanism_v1.md` |
| 访谈人话版 | https://futurus.feishu.cn/wiki/GXETwR5I4ict1rkVPDacbKycn7b | `workspace/leader/exports/2774_interview_guide_plain.md` |
| 任务索引 | — | `workspace/leader/exports/2774_v1_delivery_and_tasks_2026-07-23.json` |

父目录 4.2-2：`V5dNwhZd9if4PAk3QIrcw78Unvf` · space `7094894681045090306`

## 拍板口径（变更须用户重拍）

| 项 | 结论 |
|----|------|
| 产品切片 | **全部必做** 112 / 123 / 2494 / 2507 / 119 / 261 |
| 设计切片 | **全部必做** 2609～2611 + 123/2507 + 2714/M01 + 车载/母品牌/儿童 + 提效有数 |
| 接口人 | 产品 **刘子贤** · 设计 **王宣凯** · AI **陈川** |
| 打分 | 1～5；④a（产设用 AI）/ ④b（AI 自身+赋能）**分行** |
| 出口 | 2775 报告 → 2～3 专项 → **2771** |

### open_id（写协作人用）

| 人 | open_id |
|----|---------|
| 陈川 | `ou_6bde3a204c8499a3b6c26677c7c9a070` |
| 刘子贤 | `ou_7387f4b9c8b976abf4bdb8c20a15f8ec` |
| 王宣凯 | `ou_56ef56b489638f63f1688b13432a9e1c` |

## 多维表锚点

- base `UVtzbzTSta1eiMs0Fytcd4BIn7e` · table `tblWV1bopvDT6DTr`
- L0 4.2-2 编码 15 · `recvcv56Ra74kD`
- 子目标 **2770** · `recvpSD4pO5OBZ`
- 里程碑：**2773** 7 月 `recvpSD6XtlEVC` · **2776** 9 月 `recvpSD8me64RY` · **2779** 10 月 `recvpSD9Sf5lWY`
- 专项子目标 **2771** · `recvpSD5eEGrW5`

### 任务 record_id

| 编码 | record_id | 说明 | 状态口径（2026-07-23） |
|------|-----------|------|------------------------|
| 2774 | `recvpSD7sW9oBP` | 机制设计 | **已完成** |
| 2775 | `recvpSD7XGXUwN` | Q3 报告（锚 7/31） | 进行中 |
| 3176 | `recvqalExupqXS` | 启动会+访谈日历 | 进行中 |
| 3177 | `recvqalEYK4shv` | 扫表+必交材料 | 进行中 |
| 3178 | `recvqalFqQ1Dqt` | 访谈打分+协作三题 | 未开始 |
| 3179 | `recvqalFVMBmVG` | 缺口池+专项候选 | 未开始 |
| 2777 | `recvpSD8U7iaRB` | Q3 跨部门对齐 | 未开始（9 月） |
| 2778 | `recvpSD9ojQbjq` | Q3 复盘 | 未开始（9 月） |
| 3180 | `recvqalGpX5xqf` | 机制 V1.1 | 未开始（9 月） |
| 2780 | `recvpSDankwhwz` | Q4 报告 | 未开始（10 月） |
| 3181 | `recvqalGSQTuMM` | Q4 启动+访谈 | 未开始 |
| 3182 | `recvqalHmQoPXq` | Q4 专项调整建议 | 未开始 |

**父记录写法（L3 任务）**

- `父记录 3` + `产品研究部父记录视图【勿删】` → 当月里程碑 record_id  
- `承接里程碑` → 子目标 2770 `recvpSD4pO5OBZ`  
- `承接4.x` → L0 `recvcv56Ra74kD`  
- `层级分类*` → `4.x任务`

## 执行链（Q3 首诊）

```
3176 启动会+日历
  → 3177 扫表+三线必交材料（不齐项最高 2 分）
  → 3178 访谈打分+协作三题（跟访谈人话版）
  → 3179 缺口池 + 2～3 专项候选（映射编码）
  → 2775 Q3 报告 V1（机制 §10 目录；诊断结束后 5 个工作日内）
  → 2771/2781 8 月立专项
```

访谈时：**打开访谈人话版**，勿只背机制长文。  
会前转发：访谈稿 **第 11 节** 整段。

## 报告固定目录（2775）

1. 一页结论（Top5 缺口带编码；2～3 专项；最大风险）  
2. 业务目标健康度快照（112/123/2494/2507/119/261/2609/2634/2714/2715/2716/1340或2659/1967）  
3. 4.2-1 进度快照（④a/④b 分行）  
4. 三线检查表得分  
5. 协作三个例子  
6. 优先缺口展开  
7. 专项候选与不做清单  
8. 附录：名单/材料索引/原始打分  

## 表回写模板

```bash
export LARK_CLI_NO_PROXY=1
BASE=UVtzbzTSta1eiMs0Fytcd4BIn7e
TABLE=tblWV1bopvDT6DTr
# 例：更新进展+交付物
lark-cli base +record-upsert \
  --base-token "$BASE" --table-id "$TABLE" \
  --record-id <RECORD_ID> \
  --json @exports/p2_task_creates/<file>.json
# Auditor
lark-cli base +record-get --base-token "$BASE" --table-id "$TABLE" \
  --record-id <RECORD_ID> \
  --field-id 编码 --field-id 状态 --field-id 进展 --field-id 交付物 --field-id 实际完成时间
```

可写：`状态` / `进展` / `交付物` / `实际完成时间` / `协作人` / 父记录类 link  
勿写：`编码`（auto）/ 公式字段

## 改文档流程

1. 改本地 md → `docs +update --as user --doc <obj_token> --command overwrite --doc-format markdown --content @相对路径`  
2. 特殊 block（mention-doc 等）≥1 时禁止盲目 overwrite  
3. 回读 needles + 表交付物链接  

机制 obj：`BhgddGTWkofIBgxExdScpjY1nz3`  
访谈 obj：`BvtRdEze4oU5UWxsu4PcQkSEnbg`

## 日历（3176）

- skill `lark-calendar`；邀请刘子贤/王宣凯；备注贴访谈稿链接 + 必交材料清单  
- 每场 30～45 分钟；对齐会另占位

## Auditor 清单

- [ ] 表状态/进展/交付物与文档一致  
- [ ] 切片「全部必做」未被改成「或选」  
- [ ] 访谈产出能进 2775 第 4～7 节  
- [ ] 专项候选每条映射 ≥1 编码  

## 文风

- 专业人话；管理可上会：优先级 / 负责人 / 截止 / 风险  
- 脱敏：不写具体模型厂商名（与 H2 一致时可复用）
