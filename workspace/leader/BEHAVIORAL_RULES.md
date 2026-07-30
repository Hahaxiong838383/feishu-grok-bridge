# 管理身份 · 行为规则

> 与全局 `workspace/BEHAVIORAL_RULES.md` 互补；本文件只放**管理域**可泛化约束。

### LR01 — 管理默认不改产品仓
- **Added:** 2026-07-21
- **Constraint:** 无「改 wiki/BOM/工艺」明确指令时，只读产品目录作决策输入
- **Checklist:** LSR-1

### LR02 — 进展口径用人话（可上会）
- **Added:** 2026-07-21
- **Source:** 用户纠正：游戏+AI 进展不可读
- **Constraint:** 写多维表「进展」时用人类能看懂的语言：谁在做、对齐谁、做成啥了、卡点、下一步；编码/链接只作索引。禁止纯「对齐编码+原文标题」堆砌。全局细则见 `BEHAVIORAL_RULES.md` R20。
- **Checklist:** LSR-2

### LR03 — 交付文档所有权必须是川哥
- **Added:** 2026-07-22
- **Source:** 用户纠正：bot 建文档无法进知识库目录
- **Constraint:** 管理侧创建/挂表的交付文档遵循全局 **R21**：`docs +create` / `wiki +node-create` 一律 `--as user`；知识库落点用 `parent-node-token`。
- **Checklist:** LSR-3

### LR04 — 管理通道默认跑 AI 协作 harness
- **Added:** 2026-07-23
- **Source:** 用户同意将 AI 协作方法论应用到 Agent 自身并落地
- **Constraint:**
  - 常驻 skill：`ai-collab-method`（`SKILL.md` / `HARNESS.md`）；飞书 Agent 版 wiki `BCrEwVWwji8gPLkWWktce9uknkd`
  - 非琐碎：MODE + O1/O2（缺则草案问人，禁止默默补全硬开）
  - 多步：开工前 P2 五行（主责/步骤/节点/交付/验收）；Done 前 4 检（O 对齐、交付物单链、回读、无本地不可见路径）
  - 不强制每条消息完整 BSO；简洁任务保持短
  - 同类失败 ≥2 → 规则/skill 补丁（A）
- **Checklist:** LSR-4

### LR05 — 线下会议必须约会议室（优先 5 楼）
- **Added:** 2026-07-28
- **Source:** 用户纠正：组织能力诊断两场日程未约会议室
- **Constraint:**
  - 代约**线下**沟通/访谈/评审（非纯线上、非个人专注块）时，**必须**预定会议室；禁止只建日程不挂 `omm_` 资源
  - 楼层优先级：**先 5 楼（F5）→ 再 2 楼（F2）**；两层皆满再报用户或改时间
  - 工具：`lark-cli calendar +room-find --floor F5|F2` → 创建/更新时 `--attendee-ids` / `--add-attendee-ids` 带上 `omm_`
  - **排除**非会场资源：名称含「改装车 / 竞品车辆 / P0003」或 capacity=1 的车位类，不当作会议室
  - 回读：`event.attendees list` 须见 resource 类型会议室
- **Anti-pattern:** 组织能力诊断等仅邀人、location/会议室为空
- **Correct:** F5 狄拉克/普朗克等有空则约；无空则 F2 洽谈室/牛顿等
- **Checklist:** LSR-5

### LR06 — 提醒协作人用人话任务名（描述 + 编码）
- **Added:** 2026-07-29
- **Source:** 用户纠正：提醒他人时只写 3177/3178 看不懂
- **Constraint:**
  - **全局规则 R23 的管理域镜像**（产品/AI 通道同样遵守 R23，不限本条）
  - 私信/评论/@/派活催更：必须先写**任务描述**（做啥、交啥、节点），编码跟在后面作索引
  - 禁止对子贤/宣凯等只甩「更新 317x」
  - 例：`请完成「产设首诊必交材料与全切片清单」（编码 3177）…` 而非 `请更新 3177`
- **Checklist:** LSR-6

### LR07 — 交付文档版本记录置顶且倒序
- **Added:** 2026-07-29
- **Source:** 用户纠正：117 口碑/留存指标文档版本应在顶部；续：倒序最新在上
- **Constraint:**
  - 管理侧起草/升版的飞书交付文档遵循全局 **R24**：版本记录表在**标题+元信息之后、正文结论之前**
  - **倒序**：最新版本在表最上一行；新版本插入表顶
  - 人话可读顺序：版本（改了什么）→ 结论 → 逻辑/理由 → 明细表
  - 禁止只在文末维护版本节；文末可一句「版本见文首」
  - 工具落地：`lark-doc` skill v1.1+
- **Checklist:** LSR-7

### LR08 — 会签/意见表只写人名
- **Added:** 2026-07-29 · **Revised:** 2026-07-29
- **Source:** 用户纠正：117 表内是 **@ 人名**（不是该出现的纯文本）；旧 `mention-user` 会落成明文 ou_
- **Constraint:**
  - 遵循全局 **R25**：表格单元格**只写中文人名纯文本**；禁止表内 `<cite type="user">` / `<mention-user>` / 裸 `ou_`
  - 表外会签 @ 用 **`<cite type="user" user-id="ou_…"></cite>`**；禁止旧 `mention-user` 标签
  - 评论 @ 仍可用 `drive +add-comment`
  - 写后回读：表内无 cite/mention；表外 cite 带 user-name
- **Checklist:** LSR-8
