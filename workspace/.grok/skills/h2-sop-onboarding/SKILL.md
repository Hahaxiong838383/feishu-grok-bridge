---
name: h2-sop-onboarding
description: |
  H2 高频场景工作流闭环与新人实操 SOP 收口文档维护；同步多维表 265/275 状态字段。
  Triggers: H2, SOP, 新人教程, 实习生照做, 高频场景闭环, 标准作业程序, 编码265, 编码275,
  实际完成时间, H2 收口, 里程碑 H2
version: 1.1.0
metadata:
  role: leader
  records: [recvcDmyt1KLLD, recvcDmMZqY7Em]
  doc: https://futurus.feishu.cn/wiki/M5yRw3RPoimJtqknvb8cza4enQe
---

# H2 SOP / 新人实操收口

## 单一交付文档
https://futurus.feishu.cn/wiki/M5yRw3RPoimJtqknvb8cza4enQe

标题：里程碑 H2：高频场景工作流闭环与标准作业程序发布（历史线收口）

## 多维表锚点
- base `UVtzbzTSta1eiMs0Fytcd4BIn7e` · table `tblWV1bopvDT6DTr`
- 视图 wiki（参考）：`https://futurus.feishu.cn/wiki/OP4wwwuv8iIxHJkRswCccBHbnGe?table=tblWV1bopvDT6DTr`
- 里程碑 H2 编码 **265** · `recvcDmyt1KLLD`（4.x里程碑）
- 任务 H2 编码 **275** · `recvcDmMZqY7Em`（4.x任务，承接里程碑 265）

## 可写字段（收口时必填）

| 字段 | 类型 | 写法 |
|------|------|------|
| `状态` | select | `已完成`（选项：未开始/进行中/已完成/受阻） |
| `进展` | text plain | **人话**（R20）：做了什么、跟谁对齐、卡点、下一步、交付在哪；可带编码/链接索引，禁止只堆「对齐编码XXXX『长标题』」 |
| `交付物` | text url | 字符串 URL 即可；回读多为 `{text, link}` |
| `实际完成时间` | datetime | `YYYY-MM-DD HH:mm:ss`，如 `2026-07-21 00:00:00` |

**进展人话示例**
- ✅ `7 月跟刘子贤同月对齐：他 2482 已挂 P003 小程序 UI 文档；我们据此定原型范围并启动。`
- ❌ `对齐刘子贤编码2482「里程碑：07 月（现状梳理与体系框架搭建）」进展/交付…（表侧进行中）`

**只读勿写**：`完成时间`（公式）、`实际进度`（公式）、`起止状态`（公式）、`编码`（自动编号）

## 当前落库值（2026-07-21 收口）

### 265 里程碑
- 状态：已完成
- 实际完成时间：2026-07-21
- 交付物：https://futurus.feishu.cn/wiki/M5yRw3RPoimJtqknvb8cza4enQe
- 进展摘要：两高频场景证据包 + 新人实操 SOP 已写入收口文档；画板对照证据包 vs 操作手册/SOP；教程可复现。总册 V1.0 可在此文档升版。

### 275 任务
- 状态：已完成
- 实际完成时间：2026-07-21
- 交付物：同上文档
- 进展摘要：场景一（产品定义→原型）与场景二（设计方向→原画）含步骤/提示词/自检/带教；以文档落地为准标记完成。

## 更新命令模板

```bash
export LARK_CLI_NO_PROXY=1
DOC='https://futurus.feishu.cn/wiki/M5yRw3RPoimJtqknvb8cza4enQe'
# 里程碑 265
lark-cli base +record-upsert \
  --base-token UVtzbzTSta1eiMs0Fytcd4BIn7e \
  --table-id tblWV1bopvDT6DTr \
  --record-id recvcDmyt1KLLD \
  --json "{\"状态\":\"已完成\",\"进展\":\"……\",\"交付物\":\"$DOC\",\"实际完成时间\":\"2026-07-21 00:00:00\"}"
# 任务 275
lark-cli base +record-upsert \
  --base-token UVtzbzTSta1eiMs0Fytcd4BIn7e \
  --table-id tblWV1bopvDT6DTr \
  --record-id recvcDmMZqY7Em \
  --json "{\"状态\":\"已完成\",\"进展\":\"……\",\"交付物\":\"$DOC\",\"实际完成时间\":\"2026-07-21 00:00:00\"}"
```

## Auditor 回读（写后必做）

```bash
# 推荐 OpenAPI 按字段名读
lark-cli api GET '/open-apis/bitable/v1/apps/UVtzbzTSta1eiMs0Fytcd4BIn7e/tables/tblWV1bopvDT6DTr/records/recvcDmyt1KLLD'
# 或 projection
lark-cli base +record-get --base-token UVtzbzTSta1eiMs0Fytcd4BIn7e \
  --table-id tblWV1bopvDT6DTr --record-id recvcDmyt1KLLD \
  --field-id 状态 --field-id 进展 --field-id 交付物 --field-id 实际完成时间 --field-id 编码
```

核对：状态=已完成；进展非空；交付物 link 指向 wiki；实际完成时间毫秒戳对应目标日。

## 文档结构要点
1. 里程碑目标/指标/与 4.2-1 关系  
2. 任务执行要求与验收口径  
3. 案例证据（两场景真实 wiki）  
4. 交付物对照画板（证据包 vs 操作手册/SOP）  
5. **实操 SOP 新手教程**（5.0–5.7）：准备、纪律、A1–A6、B1–B5、自检、翻车回退、带教  

## 案例链接
- 场景一：https://futurus.feishu.cn/wiki/CD83wkC2MipbFMkz3JBcSnlVnEf  
- 场景二：https://futurus.feishu.cn/wiki/CjKlwbB4tiYwSlkmFTwcINxgnZd  

## 文风铁律
- 脱敏：不写具体模型/厂商/助手名；用「大模型助手 / 代码辅助 / 设计生成工作流」
- 专业人话，少 AI 空话
- 改文档后回读标题/章节/画板/链接；改表后回读四字段
