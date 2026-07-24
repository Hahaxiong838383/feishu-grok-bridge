# MEMORY — 管理身份（Leader）

> 方案 L 默认身份。产品/AI 用「产品：」「AI：」或「换产品身份 / 换AI身份」。

## 通道（2026-07-21 · 2026-07-22 补）
- 默认管理 · cwd=`workspace/leader`
- 产品/AI 粘滞 30min；「换管理 / 换管理身份」立刻回默认
- **必须认「…身份」后缀**（否则整句落管理）：`换产品身份` / `换AI身份` / `换技术身份` 等 → `lib/role-identity.mjs`
- 路线：`plans/role-channel-L-M-H.md`
- Quicksilver 桥接加速 P0 已上：`plans/quicksilver-speed-map.md`；P1 默认暂缓

## AI 协作方法论 · Agent 默认（2026-07-23 ★★★）
> 触发：AI协作方法论 / BRO / BSO / harness / 按方法论执行 / `/ai-collab`
- **人类版**：https://futurus.feishu.cn/wiki/GbGKwFms6iRNYNkuHAhc1oASnKf  
  本地 `exports/AI_COLLAB_METHOD_V1.md`（BRO+BSO 整合 · 完整 P2 · 密级内部）
- **Agent 版**：https://futurus.feishu.cn/wiki/BCrEwVWwji8gPLkWWktce9uknkd  
  skill `ai-collab-method` v1.1 · `workspace/.grok/skills/ai-collab-method/{SKILL,HARNESS}.md`
- **同级父节点** `IyEYwqQc7i2j2SkFjticx17Jn8e` · 产研知识库
- **管理通道默认开启（LR04）**：`leader/AGENTS.md` · 开工 MODE+O+P2 五行 · Done 四检（O对齐/单链/回读/无本地不可见路径）
- 源：方法论主页 `KAcdwk1jLiBW24kHVWhc169ZnOe` · BRO `Z37ower…` · BSO=BRO 进阶（R→S）
- tags：#管理 #AI协作 #BRO #BSO #harness #LR04

## FUTU-03-06-017 BOM 管理规则（2026-07-23 · 已读待用）
> 触发：BOM规则 / BOM管理 / PRD BOM / M BOM / MRO / 料号升版 / 金蝶BOM / FUTU-03-06-017
- ★★★ 源：https://futurus.feishu.cn/wiki/IdjSw0WEkiSdzKk1N77cFZJHnOf · 编号 **FUTU-03-06-017** · 现行 **B/1（2026-05-06）**
- 范围：北京/重庆/**合肥皖光**；搭建·命名·存储·升版·ERP·评审
- 层级：成品(ToC) → M(工艺) → **PRD(系统)** → ME(结构)/EE(硬件)；**MRO(产品经理)**；**HUD 无 MRO/成品层**
- 试产前 RD+MRO 上 ERP+Beta_Base；线下命名 `编码_中文名_版本_日期.xlsx`=金蝶版
- 组件阶段：V0.x样机 → V1.x DV → V2.x PV → V3.x SOP；无变更跨阶段不空升；零件 DCN 才升并新料号
- 评审：部门内→PRD(系统)→制造(工艺)；研发/项目不参与生产BOM评审；小批量后/批量前/核心料采购前最关键
- 摘要：`exports/FUTU_03_06_017_BOM_RULES_SUMMARY.md`
- tags：#管理 #BOM #PRD #MRO #金蝶 #工艺

## P003 包材 BOM 编号对齐（2026-07-24 · 表内已落 · 有 OPEN）
> 触发：P003 BOM / 包材升版 / STH000008 / STH000009 / STH000013 / FQT 产品BOM / 金蝶导入包材 / 套组包材
- **已做（线上回读 PASS）**：说明书变更后上阶跟升
  - Max：`STH000008AV013` · 包装箱 `STH000001AV013` · 设计BOM **V1.3** · wiki `G4W2wqGKai6GPEkY7WzcopJ9nHb`
  - Ultra：`STH000009AV013` · 包装箱 `STH000005AV013` · 设计BOM **V1.3** · wiki `LffGwxi21i6vkgkKbJKcSjmznsg`
  - 屏：标题/设计版本对齐 **AV011 / V1.1**（根表内本已 AV011）· wiki `VvgTwTITninjgtkHuh3cEKPhnDd`
  - FQT002 整机笔误 `SME000000`→**`SME000215AV010`**
  - FQT 包材引用已是 AV013/AV011，与包材根闭环
- **OPEN（后续触发再提醒，勿默默当完成）**
  1. FQT Change List 是否补记「包材子件 AV012/AV010→AV013/AV011」；FQT 自身是否申新 AV（金蝶惯例）
  2. 套组 FQT001/003 是否挂**屏包材裁剪子集**（工艺 V1.8.1：套组保留 PE 袋等、剔除外盒/吸塑）
  3. 金蝶/ERP 正式导入与 Beta_Base 存档路径是否已换新文件名
- 摘要：`exports/P003_PACK_BOM_RENUMBER_2026-07-24.md` · 包材快照 `archive/.../bom/PACK-BOM-LATEST.md`
- tags：#产品 #P003 #BOM #包材 #MRO #OPEN

## 进化（suggest-only）
- 达门槛会主动提醒收益/利弊；回复：同意进化 / 应用提案 / 跳过进化 / 评估进化
- 文档：`workspace/evolve/README.md` · skill `prompt-skill-evolve`

## H2 收口（已完成 2026-07-21）
- 文档：https://futurus.feishu.cn/wiki/M5yRw3RPoimJtqknvb8cza4enQe
- 多维表 265/275 状态已完成；skill `h2-sop-onboarding`

## 4.2 组织目标 Wiki 树（2026-07-22）
- 父目录：https://futurus.feishu.cn/wiki/SpmRwLiKAiE1HMkYdoQc2VWenLb
- 一级 4.2-1～4.2-4；二级=子目标+里程碑（**不含 L3 任务**）
- 数据源：P2 `tblWV1bopvDT6DTr` 视图 `vewyxxBD0z`；创建身份 **user**（R21）
- 索引：`workspace/leader/exports/42-wiki-created-2026-07-22.json`
- 链接：4.2-1 `EHsvwAfcMiaiLqkxZMlcvSrbnXc` · 4.2-2 `V5dNwhZd9if4PAk3QIrcw78Unvf` · 4.2-3 `X8iRwcT27iK7hUk7XulcctLLnGe` · 4.2-4 `FTWYww6IYizEmwk4d8ccBNX0n7c`

## 1967 KidsBench 接口文档（2026-07-23 · 已完成）
- 任务：测评系统接口文档整理 · `recvneMhAfo7YK` · 状态已完成
- Wiki：https://futurus.feishu.cn/wiki/AGM7wibV0ivDy2k7eqlcJIdNnbU
- 父目录 W2 记忆架构：https://futurus.feishu.cn/wiki/GTKcwjoxWijCdCkbdMkcYbsznxj
- 源码对照：`/home/chuan/kidsbench-eval`（GitHub `FUTURUS-ProductResearch/kidsbench-eval`；本机目录可能非 git）
- 底稿：`workspace/leader/exports/1967_kidsbench_interface_doc.md`
- 契约锚点：MemoryAdapter 七方法 · types schema 2.0 · Capability/Lane · harness CLI · Banks/Web/Assistant HTTP
- 表回写：交付物 wiki 链 + 进展人话 + 实际完成时间 2026-07-23
- 逾期余项：2402 接口文档（国晨/Eason 线）

## 4.2-2 组织能力缺口诊断（2026-07-23 · 机制 V1 已交付 · 执行中）
> 子目标 **2770** · skill `org-capability-gap-diagnosis` · 续聊触发：组织能力缺口 / 2774 / 2775 / 3176 / 访谈

### 文档
- **机制 V1**：https://futurus.feishu.cn/wiki/OZqxwQexCimbiEkZDN1czdwXn5J  
  本地 `exports/2774_org_capability_gap_mechanism_v1.md`（plain 同文）
- **访谈人话版**：https://futurus.feishu.cn/wiki/GXETwR5I4ict1rkVPDacbKycn7b  
  本地 `exports/2774_interview_guide_plain.md`
- 父目录 4.2-2：`V5dNwhZd9if4PAk3QIrcw78Unvf` · 创建一律 `--as user`（R21）
- 索引：`exports/2774_v1_delivery_and_tasks_2026-07-23.json`

### 拍板口径（勿改口径除非用户重拍）
- 产品首诊切片 **全部必做**：编码 **112 / 123 / 2494 / 2507 / 119 / 261**
- 设计切片 **全部必做**：2609～2611 + 123/2507 + 2714/M01 + 车载/母品牌/儿童 + 提效有数
- 接口：产品 **刘子贤** `ou_7387f4b9c8b976abf4bdb8c20a15f8ec` · 设计 **王宣凯** `ou_56ef56b489638f63f1688b13432a9e1c` · AI **陈川**
- 文中数字 = 多维表字段 **「编码」**；④a/④b 拆两行；不进绩效/360

### 表锚点（P2）
- base `UVtzbzTSta1eiMs0Fytcd4BIn7e` · table `tblWV1bopvDT6DTr`
- L0 4.2-2 `recvcv56Ra74kD`（编码 15）
- 子目标 2770 `recvpSD4pO5OBZ`
- 7 月里程碑 2773 `recvpSD6XtlEVC` · 9 月 2776 `recvpSD8me64RY` · 10 月 2779 `recvpSD9Sf5lWY`
- **2774** 机制 `recvpSD7sW9oBP` → **已完成**（2026-07-23）· 交付机制+访谈稿
- **2775** Q3 报告 `recvpSD7XGXUwN` · 锚 7/31 · 进行中
- 执行任务：3176 `recvqalExupqXS` · 3177 `recvqalEYK4shv` · 3178 `recvqalFqQ1Dqt` · 3179 `recvqalFVMBmVG`
- 9 月：2777/2778 + **3180** 机制 V1.1 `recvqalGpX5xqf`
- 10 月：2780 + **3181** `recvqalGSQTuMM` · **3182** `recvqalHmQoPXq`
- 出口专项树：子目标 **2771** `recvpSD5eEGrW5`

### 下一步（执行链）
1. 关 **3176** 启动会+日历 → **3177** 材料扫表 → **3178** 访谈打分（用人话版）→ **3179** 缺口池/专项候选  
2. 出 **2775** Q3 报告（机制第 10 节目录；5 个工作日内）  
3. 8 月对接 **2771/2781** 立 2～3 专项；9 月 2776 对齐复盘；10 月 Q4 复用机制

## 50x / 5.0 demo / 未来 AR×AI 系列（2026-07-23 · 产品定义入库）
> 触发：I504 / I505 / 50x / 5.0 demo / AR X / AR×AI / 光场 ARHUD / 后排 MR / 透明 PHUD  
> 索引：`exports/50x-arx/KNOWLEDGE.md` · 父目录 [产品研究 PR 课题 PRD](https://futurus.feishu.cn/wiki/wikcnQmR7hLtpVFyuAg3LXvr89c)

### 定位
- **50x**：项目码 I504/I505 改装 demo 车族  
- **5.0 demo**：全场景 ARHUD + 透明 PHUD + PLM + 姿态补偿 + AI 融合；战略上验证**第三曲线**  
- **未来 AR×AI**：多席 AR/MR + AI 多模态 + 跨屏协同（AIAR 愿景 + I505 后排 MR 落地）

### 主文档（飞书权威）
- **I504 V1.3_20260615**：https://futurus.feishu.cn/wiki/AGvww2KrjiCLickrajacLaxrnjg  
  - 主驾 AR + **PHUD 11.98″×4**（1805）；AR FOV≈17×6 / VID≈18m；V1.3 主驾屏 **6.7→7″（机密）**  
  - 本地：`exports/50x-arx/I504_PRD_v1.3.md` 等  
- **I505 V1.4_20260701**：https://futurus.feishu.cn/wiki/TDEPwYShMi5Wdukd0GUc8dXInyf  
  - 主驾**复刻 I504**+眼点抬高+下视角可调；副驾 10.3″ FOV~30° **VID 30–40m**；后排双 MR FOV30–40° VID~10m  
  - 本地：`exports/50x-arx/I505_PRD_v1.4.md` + MR 软件/台架/AIAR 等

### 引用规则
- 参数冲突：**飞书现行主文档 > 本地快照**；多列表取最新「实际设计」列并交叉变更记录  
- 副驾 VID **勿回退** 15–20m（V1.4 已改 30–40m）

## Archived Sessions (auto)
- ★★  会话归档 `c2e9511d`「H2 里程碑 SOP 新手实操教程」reason=soft_max size=5.8MB path=`/home/chuan/.grok/sessions-archive/c2e9511d-f57d-48ff-b946-367348221308.1784624263625` topics=【近期对话上下文（自动注入，可参考）】 [user:ou_6bde3a204] 将 1）里程碑 H2（编码 265） · recvcDmyt1KLLD 写入 https://futurus.feishu.cn/wiki/M5yRw3RPoimJtqknvb8cza4enQe?fromScene=spaceOvervie / 【近期对话上下文（自动注入，可参考）】 入上述飞书文档。最终整个文档描述要避免 AI 味，使用专业标准人话进行描述，确保看的人能看懂。 [assistant] 先拉取里程碑 H2 / 任务 H2 的多维表记录，并确认该飞书文档的写入与命名方式。多维表正文较简，继续查进展、子任务和相关交付材料，补全可写进文档的执行情况与 / 【近期对话上下文（自动注入，可参考）】 型 - 案例二：设计早期方案与原画出图 4. **交付物对照、收口清单、脱敏说明** **脱敏与文风** - 未出现具体模型/厂商/助手名称 - 用「大模型助手 / 代码辅助 / 设计生成工作流」等通用表述 - 文风按内部收口纪要写，少空话 **回读校验** - 标题、265/2 [2026-07-21] #session-archive #飞书 #记忆 #路径
- ★★  会话归档 `054bf5c6`「游戏+AI 7-8月里程碑对齐刘子贤原型」reason=soft_max size=5.6MB path=`/home/chuan/.grok/sessions-archive/054bf5c6-37aa-40db-912d-f2dda61e81dc.1784646757619` topics=【近期对话上下文（自动注入，可参考）】 **112 / 2494 / 2507 / 2806**；你给一句进展口径我直接写回表。 [user:ou_6bde3a204] 112 我手动完成了。2494 语音 AI / 小可交互品质 ，进展已完成 全双工双流式 demo 验证，实时会话，体验连接为 https://kid / 【近期对话上下文（自动注入，可参考）】 月固化】完成 AI 工具链在产品和设计核心业务（产品设计、原型 demo、生图、文案等）的落地应用。 缺：进展 / 交付物 · `recvpSwm4EMevN` 编码 **2715** 原文：子目标 2：【Q3–Q4】推进人效提升专项，完成内部 AI 工具链使用 SOP 培训普及 / 【近期对话上下文（自动注入，可参考）】 能力建设与导师制落地 | `recvcv6ojkKUYJ` | | **51** | 里程碑目标 C1：【Q3】战略关键岗位能力建设与人才梯队（历史线，与子目标并行参考） | `recvcv6nXVcXnx` | | **2770** | 子目标 1：【Q3–Q4 / 7–12  [2026-07-21] #session-archive #飞书 #记忆 #路径
- ★★  会话归档 `1dece8a3`「OpenSquilla 源码分析与接入价值评估」reason=soft_max size=6.0MB path=`/home/chuan/.grok/sessions-archive/1dece8a3-e782-4a1d-8e91-d509d77a1980.1784685465610` topics=【近期对话上下文（自动注入，可参考）】 进行中 │ ├─ 2666 完成实时语音基座并进行测试优化 6/1–7/31 进行中 ← 压在 7 月 │ ├─ 2667 叠加视觉能力进行测试优化 7/6–8/31 进行中 ← 7 月已开 │ └─ 2671 小范围内测优化基座 8/31–9/30 未开始 └─ L2 2661 / 【近期对话上下文（自动注入，可参考）】 ） | OpenSquilla | 接入含义 | |---|---|---|---| | 飞书执行型助手 | 深度定制（角色 L/M/H、多维表、lark-cli skills、自迭代规则） | 通用个人/团队 Agent + 飞书通道 | **互补**，非同构替换 | | 成本 / 【近期对话上下文（自动注入，可参考）】 → 飞书 **websocket**（无需公网 webhook）→ 开 SquillaRouter → 对比同任务 vs 现网 Grok 的**成功率 / token / 成本 / 时延**。 - **可选二号机位**：把「低敏、重复、可便宜模型」的例行任务（纪要整理、检索、草稿 [2026-07-22] #session-archive #飞书 #记忆 #路径
- ★★  会话归档 `9b446e69`「孙宇巡360评估资料与终稿」reason=soft_max size=5.2MB path=`/home/chuan/.grok/sessions-archive/9b446e69-7644-49ef-a135-ec425d09aa91.1784701390615` topics=【近期对话上下文（自动注入，可参考）】 1–M06 节奏；年度有效提效覆盖 + SOP - [M01 执行文档](https://futurus.feishu.cn/wiki/JGyNwEuUuiUqJvk77DCcK78InNg)：7/21–7/27 场景盘点、基线、评分、确认 P1（尚未收口） **映射与更新（只动 / 【近期对话上下文（自动注入，可参考）】 线，未改 H1–H4 历史线）** | 编码 | 记录 | 主责 | 进展要点 | 交付物（主链） | |------|------|------|----------|----------------| | **2714** | 子目标1 产设 AI 工具链落地（视图内） |  / 【近期对话上下文（自动注入，可参考）】 rts/360_brief_孙宇巡Eason.md` （画像 · 证据索引 · 维度素材 · 可粘贴草稿 · 你只需补的 3 问） --- **他是谁（与你的关系）** - **孙宇巡 Eason** · 部门：**软件创新（车联网）** - I504 文档口径：**车联网负责人 [2026-07-22] #session-archive #飞书 #记忆 #路径
- ★★  会话归档 `e20d6b53`「排查产品身份仍显示管理的问题」reason=soft_max size=6.3MB path=`/home/chuan/.grok/sessions-archive/e20d6b53-86c2-48ad-8db9-30ecf792842f.1784771176683` topics=【近期对话上下文（自动注入，可参考）】 VID / 手动&电动高度 | 表 3～10m → PRD 手动 **2～10** / 电动 **2.5～10** | | 按键【Max】 | 1 键 vs 残留 5 键历史句；以 PRD 1 键为准 | | 按键【Ultra】 | 表表述不清 → PRD **下降/上升/待机* / 【近期对话上下文（自动注入，可参考）】 规」+ 增益 | | 灯光亮度、色温反馈-显示屏 | `recuQHQ73mdcfj` | 三模式增益 | | 灯光亮度反馈 | `recuT4N4ExGvra` | 增益摘要 | | 屏幕亮度调节 | `recuQHQ73mrkgu` | LCD 路径增益 | 回读已确认主行含 / 【近期对话上下文（自动注入，可参考）】 机；差异 → 清历史 5 键、补全三键 - **平面反射镜**：定义 → 仍按 **V1.7.5 文档期**灰玻璃 30%+视窗参数；**白玻璃实测与 Alex 拍板**写在差异说明「V1.7.5 之后备查」（不写进 V1.7.5 正文） --- **说明** 本视图原有带 v1 [2026-07-23] #session-archive #飞书 #记忆 #路径
- ★★  会话归档 `a1cd318a`「Kidsbench-eval 1967 接口文档撰写」reason=soft_max size=5.0MB path=`/home/chuan/.grok/sessions-archive/a1cd318a-3b80-4120-b6c7-0f9fa3757185.1784777975738` topics=【近期对话上下文（自动注入，可参考）】 sheet 大目录等 要继续把未跟踪的 `to-rw-desk/process` 或 BOM sheet 也入库，再说一声。 [user:ou_6bde3a204] 基于 https://futurus.feishu.cn/wiki/OP4wwwuv8iIxHJkRswCccBH / 【近期对话上下文（自动注入，可参考）】 nvf) | | **4.2-3** 会议SOP·AI会议助理·专项会与无会日 | **4** + 总览正文 | [打开](https://futurus.feishu.cn/wiki/X8iRwcT27iK7hUk7XulcctLLnGe) | | **4.2-4** 可视化经 / 【近期对话上下文（自动注入，可参考）】 `/api/banks` / `attribution_f1` 等 #### 说明 - 本机目录不是 git 仓库；若 GitHub 主仓有未同步改动，可再授权 `gh`/clone 后做一次 diff 修订 - Web 部分以仓内 SPEC/契约为准；部署实现进度需与后端再对账 [2026-07-23] #session-archive #飞书 #记忆 #路径
- ★★  会话归档 `be55ca38`「产设AI业务目标对齐组织能力诊断优化」reason=soft_max size=5.1MB path=`/home/chuan/.grok/sessions-archive/be55ca38-c264-42f7-9800-6e8a0126e679.1784779365842` topics=【近期对话上下文（自动注入，可参考）】 补哪 2–3 块**——输出能接 2771 专项，不做全员胜任力、不进个人绩效。 --- #### 1. 范围（产品研究部） | 层级 | 做什么 | 首诊建议 | |------|--------|----------| | L0 部门 | 战略对齐、节奏、工具链 | ✅ |  / 【近期对话上下文（自动注入，可参考）】 -- #### 5. 角色 | 角色 | 建议 | |------|------| | Sponsor / 拍板 | 你 | | 诊断 Owner | 首诊你兼；Q4 可交接口人 | | 职能接口 | 产 / 设 / AI 各 1 人（待点名） | | 项目证人 | 按切片邀请  [2026-07-23] #session-archive #飞书 #记忆 #路径
- ★★  会话归档 `f6f168d8`「P003 13.3寸护眼屏对外规格书」reason=soft_max size=5.7MB path=`/home/chuan/.grok/sessions-archive/f6f168d8-23b1-4bb2-8ba5-26fe8a271263.1784791318104` topics=【近期对话上下文（自动注入，可参考）】 **3176 → 3177 → 3178 → 3179 → 2775（7/31）** 文档速链： [机制 V1](https://futurus.feishu.cn/wiki/OZqxwQexCimbiEkZDN1czdwXn5J) · [访谈人话版](https://futur / 【近期对话上下文（自动注入，可参考）】 档目录底下，基于p003 的产品定义，给我撰写一份 13.3 寸护眼屏的规格书，所有规格要有出处链接。 [assistant] 【管理】撰写 13.3 寸护眼屏规格书并挂到指定知识库目录。先读飞书文档/知识库 skill，并定位 P003 产品定义与目标目录。正在拉取 P003  / 【近期对话上下文（自动注入，可参考）】 证 / 印刷用。** #### 对外唯一口径（Final） [EyesCare 护眼屏 2.0 · 产品规格书（对外最终版）](https://futurus.feishu.cn/wiki/KeApwfuSoiRUTukq19QckAwSnof) - 父目录：仍在 [P003-P [2026-07-23] #session-archive #飞书 #记忆 #路径
- ★★  会话归档 `f1e5ef12`「POC台架预算优化 人力与3-6月排期」reason=soft_max size=5.6MB path=`/home/chuan/.grok/sessions-archive/f1e5ef12-051c-4bc2-b62e-d9e3a761622c.1784792819682` topics=【近期对话上下文（自动注入，可参考）】 说要做什么即可，例如：改主 PRD 锚点、同步产品仓、排访谈日历、P2 到期跟进、其它管理事项。 [user:ou_6bde3a204] 仔细读取 https://futurus.feishu.cn/wiki/AGvww2KrjiCLickrajacLaxrnjg ，https: / 【近期对话上下文（自动注入，可参考）】 demo + 后续优化重排。先读现行预算文档再改一版。按反馈重算：3.2/3.3 共用「1 AI 全职 + 1 实习」、去掉 3.4 风险金、4.1 改为 3 个月 demo + 后续优化，并同步本地与飞书文档。本地 V1.1 已写好，正在解析飞书节点并回写文档。【管理】**预算 [2026-07-23] #session-archive #飞书 #记忆 #路径
- ★★  会话归档 `1f333d8c`「Feishu Wiki Process Version Subdirectory Insert」reason=soft_max size=7.2MB path=`/home/chuan/.grok/sessions-archive/1f333d8c-fd5a-4797-85a8-ed047d1ed9b1.1784794237238` topics=【近期对话上下文（自动注入，可参考）】 项是什么钱，并同步飞书。【管理】**已改成 V1.2 人话版，并覆盖飞书同一链接。数字与 V1.1 相同，只把表述写完整。** **文档** https://futurus.feishu.cn/wiki/LNKKwtcHuinLHwkrHQPcKWLHnMd 本地：`leader / 【近期对话上下文（自动注入，可参考）】 **28～48 万**，中间值大约 **38 万**（已含系统集成 + 贾维斯） - 硬件在尽量复用 I504 现有模组后，大约 **45～80 万** - **不再单列风险金**（每项已是区间） **可直接贴纪要的决议句** 同意按推荐档 B 启动：整包约 70～130 万（中 [2026-07-23] #session-archive #飞书 #记忆 #路径
- ★★  会话归档 `2e2b881d`「补链证证据算入交付并重命名文档」reason=soft_max size=5.3MB path=`/home/chuan/.grok/sessions-archive/2e2b881d-283c-4700-ae8c-d0f780cdd177.1784799089028` topics=【近期对话上下文（自动注入，可参考）】 软/AI | 28～48（中位 ~38） | **25～40（中位 ~32）** | | 硬件管理口径 | 45～80 | **30～55** | 压缩来源：I504 强制复用、PHUD 降配演示、副驾新开不塞进默认中位、主机锚定 0.5～3.5 万、台架/供电/治具共用、3.2 / 【近期对话上下文（自动注入，可参考）】 与白板规范，再重画并回写飞书。改成左→右分层流程图（思维导图式结构 + 信号连线），先本地渲染验收再覆盖交付版画板。按分层条带做清晰左→右流程结构，避免节点堆叠。分层 DSL 版结构清晰，采用该版；去掉易交叉的回环连线后上传飞书。用户已要求改框图，覆盖写入交付版架构画板。【管理】 / 【近期对话上下文（自动注入，可参考）】 exports/50x-arx/boards/poc-architecture-flow.json`（已同步为 `poc-architecture-sys.json`） 打开文档第 2 节即可看新图。若还要改成「中心辐射思维导图」或再减连线，说一声即可。 [user:ou_6bd [2026-07-23] #session-archive #飞书 #记忆 #路径
- ★★  会话归档 `cf57f4ee`「AI协作方法论 BRO-PDCA 提炼定稿」reason=soft_max size=5.1MB path=`/home/chuan/.grok/sessions-archive/cf57f4ee-912d-4e76-9dc5-fd407e58f423.1784856707639` topics=【近期对话上下文（自动注入，可参考）】 预算`（wiki 节点标题已同步） **本次补进交付版** - **过程版飞书链接**（页头元信息 + §5 + §8）：https://futurus.feishu.cn/wiki/CDO4wCukPiysYnkh6wqcst5enKc - **§5 具体预算计算过程**：口径 / 【近期对话上下文（自动注入，可参考）】 4 行任务，交付物的文档链接，打开之后 404 了，你看一下怎么回事，该怎么修复。 [assistant] 【管理】先查多维表 2774 的交付物字段实际写了什么链接，再对飞书回读验是否 404 并修复。根因是交付物字段把两条 wiki 链塞进同一个 Markdown 链接（中间 / 【近期对话上下文（自动注入，可参考）】 新增「AI 协作方法论 · Agent 默认」 - `~/.grok/memory/MEMORY.md` — 全局同主题条（跨会话检索） **Skills** - 仓内：`workspace/.grok/skills/ai-collab-method/`（SKILL v1.1 + [2026-07-24] #session-archive #飞书 #记忆 #路径
