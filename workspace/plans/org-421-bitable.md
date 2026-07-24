# 4.2-1 AI 驱动效能与人才 · 多维表搬运结果

> 时间：2026-07-20  
> 源：画板 `plans/product-research-dept-4.0-2026.md` §4.2-1  
> 表：`UVtzbzTSta1eiMs0Fytcd4BIn7e` / `tblWV1bopvDT6DTr`  
> 视图：`vewyxxBD0z`  
> 写入：`--as bot` · 父子字段 `产品研究部父记录视图【勿删】` + `父记录 3`

## 树形

```
L0 4.2-1：AI 驱动的效能提升与人才储备…≥30%     recvcDmlaVeCQW（编码 259，UPDATE）
 ├── L1 子目标 1：AI 工具链落地                 recvpSwm4EMevN
 │    ├── L2 7 月 工具盘点选型试点               recvpSwPw4xnJ4  + 任务×2
 │    ├── L2 8 月 工具落地与使用指南             recvpSwUbDQn2r  + 任务×2
 │    ├── L2 9 月 覆盖率达规划目标               recvpSwB9bbllo  + 任务×1
 │    ├── L2 10 月 深化工具使用                  recvpSwBDCnFBB  + 任务×1
 │    └── L2 12 月 固化最佳实践                  recvpSwCet7bNP  + 任务×1
 ├── L1 子目标 2：人效专项 / SOP 培训            recvpSwmycqDF7
 │    ├── L2 7 月 SOP 起草                       recvpSwCMU1glq  + 任务×1
 │    ├── L2 8 月 发布 SOP 与首轮培训            recvpSwDhKQkZJ  + 任务×1
 │    ├── L2 9 月 二轮培训与人效/Q3 复盘         recvpSwRwJb2sv  + 任务×3
 │    ├── L2 10 月 人效专项全面推进              recvpSwE5bfw85  + 任务×1
 │    ├── L2 11 月 中期复盘验证人效              recvpSwEBulDiy  + 任务×1
 │    └── L2 12 月 全年人效复盘与机制固化        recvpSwS1Hi9FW  + 任务×2
 └── L1 子目标 3：AI Native 人才                 recvpSwn4ZSA4U
      ├── L2 7 月 人才画像与缺口初析             recvpSwFmUsKz6  + 任务×1
      ├── L2 8 月 缺口报告与培养引进计划         recvpSwFRdEC0n  + 任务×1
      ├── L2 9 月 推进关键岗位补齐               recvpSwGrZSRJ6  + 任务×1
      ├── L2 10 月 加速岗位到位与内培            recvpSwGZbK7hm  + 任务×1
      ├── L2 11 月 岗位补齐接近≥70%              recvpSwSwmwmoB  + 任务×2
      └── L2 12 月 AI Native 年度总结            recvpSwHNfXmW6  + 任务×1
```

## 计数

| 层 | 数量 | 说明 |
|----|------|------|
| L0 | 1 更新 | 目标描述 / 关键指标 / 交付物 / H2 To Do 对齐画板；保留既有复盘字段 |
| L1 | 3 新建 | `子目标 N：` 前缀 |
| L2 | 17 新建 | `里程碑：` 前缀；月卡按子目标主题拆分 |
| L3 | 23 新建 | `任务 N：`；父记录 → 对应 L2 |

## 关系规则（已回读）

| 层 | 承接4.x | 承接里程碑 | 父记录（视图+父记录3） |
|----|---------|------------|------------------------|
| L1 | L0 | 自指 | 空 |
| L2 | L0 | L1 | L1 |
| L3 | L0 | L1 | **对应 L2** |

## 刻意未动

- 历史 H1–H4 里程碑/任务（Q1–Q4 旧树，仍挂 `承接4.x=L0`）**未删除**，避免丢上半年执行痕迹。
- 未编造主责人 ou_。
- 未覆盖 L0 上已有 O1/O2、P1/P2 复盘正文。

## Auditor

- [x] L0 回读：画板三子目标 + 完成标准 + 指标定义 + 7–12 月写入
- [x] L1×3 前缀 `子目标 N：`；承接4.x=L0
- [x] L2×17 前缀 `里程碑：`；父记录→L1
- [x] L3×23 前缀 `任务 N：`；父记录→L2、承接里程碑→L1

## SMART + 主责 + 起止 + 状态（2026-07-20 续）

- 视图 `vewH7XFLGU` 任务填写视图
- 更新 61 条：L0 + 新树 L1×3/L2×16/L3×22 + 历史 H 线与公司侧里程碑
- 主责人：全部 陈川Rayman
- 已完成记录：保留状态，只补主责/日期/描述
- 状态按 2026-07-20 对齐（未开始/进行中）；L1 交付物↔指标已纠正

## 提效阶梯拆任务（2026-07-20 续）

- 目标里程碑：`recvcCjMXoAEVJ`「Q2 30% / Q3 60% / Q4 100%」
- 已更新 SMART：`目标描述*` / 交付物 / **关键指标（分子分母口径）**
- 新建 L3 任务 **11** 条（父=`recvcCjMXoAEVJ`，承接4.x=`recvcDmlaVeCQW`，主责=陈川Rayman）

| # | record_id | 标题要点 | 状态 |
|---|-----------|----------|------|
| 1 | recvpTvfU4Af9h | 对象清单+基线工时（分母） | 进行中 |
| 2 | recvpTvfU4V43i | 【产品】PRD/产品定义 | 进行中 |
| 3 | recvpTvfU4eqq5 | 【产品】反馈→迭代计划 | 进行中 |
| 4 | recvpTvfU4BbPl | 【产品】玩法/路线图材料 | 进行中 |
| 5 | recvpTvfU4XPyL | 【设计】UI/交互改稿 | 进行中 |
| 6 | recvpTvfU4hDZN | 【设计】原型 demo | 进行中 |
| 7 | recvpTvfU4ekCu | 【设计】生图/视觉素材 | 进行中 |
| 8 | recvpTvfU4lqJw | 【设计】文案 | 进行中 |
| 9 | recvpTvfU4EuWo | Q2 核算 ≥30% | 进行中 |
| 10 | recvpTvfU4BFQc | Q3 核算 ≥60% | 未开始 |
| 11 | recvpTvfU4y8l5 | Q4 核算 ≥100% | 未开始 |

**口径**：提效率 = Σ(基线工时−AI后工时) / Σ基线工时；季度阶梯对照 30/60/100%。
