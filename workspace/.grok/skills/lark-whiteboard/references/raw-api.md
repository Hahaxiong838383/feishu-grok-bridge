# 裸 OpenAPI 路线（图片嵌入 / 程序化批量节点）

> 2026-06-10 实战打通（CD83 交互逻辑画板：8 分区 152 节点一次成）。
> 与 whiteboard-cli DSL 路线互补：**需要在画板里嵌入图片素材（原型图/截图）、或在已有画板上追加节点（不覆盖）、或 whiteboard-cli 不可用时，走这条路**。
> 完整实战生成器范例：`mycc/2-Projects/P003-product-definition/小程序-原型图/gen_board.py`

## 何时选这条路 vs whiteboard-cli DSL

| 场景 | 路线 |
|------|------|
| 纯图形图表（架构图/流程图/对比图…） | whiteboard-cli DSL（见 SKILL.md 主流程） |
| **画板里要嵌图片**（UI 原型图、截图、照片） | **裸 API**（DSL 不支持 image 节点素材上传） |
| **向已有画板追加节点**（不清空原内容） | **裸 API**（whiteboard-update --overwrite 是覆盖式） |
| 思维导图/时序图等自动布局 | Mermaid 路线，或裸 API 的 `nodes/plantuml` 端点 |

## 全链路四步

```bash
# ① 建画板：docx 插 block_type=43，返回 board.token = whiteboard_id
lark-cli api POST "/open-apis/docx/v1/documents/<doc_id>/blocks/<parent_block_id>/children" \
  --data '{"index":<N>,"children":[{"block_type":43,"board":{}}]}'
# → data.children[0].board.token

# ② 传素材（仅 image 节点需要）：必须 cd 到图片目录用 ./ 相对路径！
cd <图片目录> && lark-cli api POST /open-apis/drive/v1/medias/upload_all \
  --file "file=./x.png" \
  --data '{"file_name":"x.png","parent_type":"whiteboard","parent_node":"<画板token>","size":<字节数>}'
# → data.file_token

# ③ 批量建节点（单批上限 3000；payload 用 stdin，--data 不支持 @file）
lark-cli api POST "/open-apis/board/v1/whiteboards/<画板token>/nodes" --data - < nodes.json

# ④ 下载渲染图验收（JPEG 2560²；-o 也必须相对路径）
cd /tmp && lark-cli api GET "/open-apis/board/v1/whiteboards/<画板token>/download_as_image" -o ./check.png
```

## 节点 schema（写入用）

通用字段：`id`（批内唯一，仅标识用，服务端会重新分配）、`type`、`x` `y`（左上角，px）、`width` `height`（必填）、`z_index`、`parent_id`（挂容器时，坐标变相对）。

```jsonc
// 文本
{"id":"t1","type":"text_shape","x":0,"y":0,"width":420,"height":36,
 "text":{"text":"标题","font_size":18,"font_weight":"bold","horizontal_align":"left"}}

// 圆角矩形卡（形状全集见数据结构文档：round_rect/rect/ellipse/diamond/state_start…）
{"id":"c1","type":"composite_shape","x":0,"y":0,"width":400,"height":98,
 "composite_shape":{"type":"round_rect"},
 "text":{"text":"支持\n换行","font_size":13,"horizontal_align":"left"},
 "style":{"fill_color":"#FFF3EC","border_color":"#FF7A45"}}
// 注意：文字颜色 text_color 不可自定义（只能主题色），背景/边框色可以

// 图片（token 来自步骤②）
{"id":"i1","type":"image","x":0,"y":0,"width":300,"height":649,
 "image":{"token":"<file_token>"}}

// 连接线（箭头）
{"id":"a1","type":"connector","connector":{
  "start":{"attached_object":{"id":"c1","position":{"x":1,"y":0.5}}},
  "end":{"attached_object":{"id":"i1","position":{"x":0,"y":0.5}},"arrow_style":"triangle_arrow"},
  "captions":{"data":[{"text":"点击跳转","font_size":12}]},
  "shape":"right_angled_polyline"}}   // straight | polyline | curve | right_angled_polyline
// 不附着节点时端点用 "position":{"x":100,"y":200}（画布坐标）二选一

// 分区（背景框，title 必填；不挂 children 纯当视觉分组最简单）
{"id":"s1","type":"section","x":0,"y":0,"width":2120,"height":1400,
 "section":{"title":"S1 · 模块名"}}

// PlantUML/Mermaid 一发生成（自动布局，不能嵌图）
// POST .../whiteboards/<token>/nodes/plantuml
// {"plant_uml_code":"@startuml...","syntax_type":1,"style_type":1}  // syntax 1=PlantUML 2=Mermaid
```

`arrow_style` 枚举：`none / line_arrow / triangle_arrow / empty_triangle_arrow / circle_arrow / empty_circle_arrow / diamond_arrow / empty_diamond_arrow / single_arrow / multi_arrow / x_arrow` 等。

## ⛔ 六个实测坑（违反必报 2890002 invalid arg 或静默失败）

1. **素材 token 与 image 节点一对一**：同一 file_token 建第二个 image 节点必失败。同图出现 N 处 → 上传 N 次拿 N 个 token。
2. **connector 只能 attach 同一批创建的节点 id**：引用历史批次节点必失败 → 有连线关系的节点必须一次 API 调用整批创建（每分区一批，批内自包含）。
3. **arrow_style 写 `triangle_arrow`** 不是 `triangle`（字段校验 99992402 会列出全部枚举——故意发错值是探 schema 的捷径）。
4. **batch_delete 用 DELETE method**：`lark-cli api DELETE .../nodes/batch_delete --data '{"ids":["o1:1"]}'`（POST 404）。
5. **download_as_image 有渲染延迟**：刚写完节点立即下载会缺新内容，等 ~15s 再下。
6. **lark-cli 参数细节**：`--data` 不支持 `@file` 语法 → 用 `--data -` 走 stdin；`--file` 和 `-o` 的路径必须 cd 后 `./` 相对路径（绝对路径报 cannot open）；lark-cli 失败输出在 **stderr**。

## 布局经验（嵌图交互说明图）

- 统一图宽 300px（390×844 设计图 → 300×649；750×1624 截图 → 300×650），多图横排 gap 80
- 多分区纵向堆叠，分区间 gap 120；每分区一批节点（坑 2）
- 标注卡四色语言：用户动作=`#FFF3EC`/`#FF7A45`，系统逻辑=`#E8F4FF`/`#3B7A99`，成功态=`#F6FFED`/`#52C41A`，红线禁令=`#FFF1F0`/`#FF4D4F`
- 跨图箭头走顶部天际线 `fp=(0.5,0)→tp=(0.5,0)` 或底部 `(0.5,1)→(0.5,1)`，避免直角折线穿过中间的图；相邻图直连用 `(1,0.5)→(0,0.5)`
- 状态机画法：横排 round_rect 卡链 + 箭头 caption 写触发条件
