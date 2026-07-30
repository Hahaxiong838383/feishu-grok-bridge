---
name: lark-doc
version: 1.1.1
description: "飞书云文档：创建和编辑飞书文档。从 Markdown 创建文档、获取文档内容、更新文档（追加/覆盖/替换/插入/删除）、上传和下载文档中的图片和文件、搜索云空间文档。当用户需要创建或编辑飞书文档、读取文档内容、在文档中插入图片、搜索云空间文档时使用；如果用户是想按名称或关键词先定位电子表格、报表等云空间对象，也优先使用本 skill 的 docs +search 做资源发现。"
metadata:
  requires:
    bins: ["lark-cli"]
  cliHelp: "lark-cli docs --help"
---

# docs (v1)

**CRITICAL — 开始前 MUST 先用 Read 工具读取 [`../lark-shared/SKILL.md`](../lark-shared/SKILL.md)，其中包含认证、权限处理**

## 🔴 交付文档正文结构（2026-07-29 · R24 / 人话可读）

管理/产品侧 **方案、指标、机制、评审交付 docx** 起草或 overwrite 时默认遵守：

1. **版本记录置顶 + 倒序**：标题与元信息（任务编码/主责/状态）之后、正文结论之前，放 **「版本记录」表**（版本 | 日期 | 说明）。  
   - **最新版本号在表最上一行**；新版本**插入表顶**，禁止正序（旧→新）把最新埋在底下。  
   - 禁止只写文末、禁止双份维护。  
2. **结论与逻辑先行**：读者打开先看到「改了什么（版本）→ 核心结论 → 理由/定义 → 明细表」。  
3. **文末不重复版本表**：文末可一句「版本见文首」，勿再维护第二份版本节。  
4. **升版纪律**：改公式/口径升次版本号（如 v1.1→v1.2）；仅结构调整可 patch（如 v1.1.1）并在版本表写清「口径不变」。

**Anti-pattern：** 版本表藏在文末；或正序排列最新在最下。  
**Correct：** 页头元信息 → 版本记录表（最新在上）→ §0 结论。

全局规则见 `workspace/BEHAVIORAL_RULES.md` **R24**；管理域镜像 **LR07**。

## 🔴 表格内只写纯人名；表外 @ 用 cite（2026-07-29 · R25）

会签表、意见栏、分工表、名单表等 **表格单元格**内：

1. **只写中文人名纯文本**（如「刘子贤」）  
2. **禁止表内任何 @**：  
   - 禁止 `<cite type="user" user-id="ou_…">`（UI 显示为 **@人名**，正是用户抱怨的「表里艾特」）  
   - 禁止旧标签 `<mention-user id="ou_…"/>`  
   - 禁止裸 `ou_…` / open_id  
3. **表外正文要 @ 人**：必须用现行语法  
   ```xml
   <cite type="user" user-id="ou_xxx"></cite>
   ```  
   （`lark-cli skills read lark-doc references/lark-doc-xml.md`；fetch 成功时应带回 `user-name`）  
4. **禁止**再用 `<mention-user id="ou_…"/>`：新 CLI 常落成**字面量**，界面直接露出 `ou_…` 代码段  
5. 评论 @：`drive +add-comment`（可与表外 cite 并存）  
6. **写后回读**：表内 `cite type="user"` / `mention-user` / 裸 `user-id=` **=0**；表外 cite **有** `user-name`

**Anti-pattern：** 表内 @刘子贤；或正文出现明文 `<mention-user id="ou_…"/>`。  
**Correct：** 表内 `| 产品 | 刘子贤 |` · 表外 `请 <cite type="user" user-id="ou_…"/> 会签`。

全局 **R25** · 管理 **LR08** · `feishu-channel-rules`。

## 🔴 新建文档身份红线（2026-07-22 · R21）

**创建文档 / Wiki 节点时，默认必须 `--as user`，确保所有者是川哥，不是机器人。**

| 动作 | 身份 | 说明 |
|------|------|------|
| `docs +create` | **user** | 交付物、方案、纪要等新建文档 |
| `wiki +node-create` | **user** | 落在知识库目录下；带 `--parent-node-token` + `--space-id` |
| `docs +update` / `+fetch` | user 优先；已有权限时可用 bot | 写正文；新建后的首次写入优先 user |
| 多维表读写 / Bot 私信 | bot 可 | 与文档所有权无关 |

**推荐落库流程（交付物挂表）**

1. `wiki spaces get_node` 解析目标目录 wiki URL → `space_id` + `node_token`（父节点）
2. `wiki +node-create --as user --space-id … --parent-node-token … --title … --obj-type docx`
3. `docs +update --as user --doc <obj_token> --command overwrite --doc-format markdown --content @相对路径.md`
4. 表侧「交付物」写 **wiki 链接** `https://futurus.feishu.cn/wiki/<node_token>`（不要写 docx 直链当主交付）
5. Auditor：`+node-list` 确认父节点下可见；`+record-get` 确认交付物字段；`docs +fetch` 抽查 needles

**`--content @file` 路径红线（2026-07-23 · 1967 踩坑）**

- CLI 校验：**只接受当前工作目录下的相对路径**（如 `exports/foo.md` / `./foo.md`）
- **绝对路径会 validation fail**（`must be a relative path within the current directory`）
- 对策：先 `cd` 到仓内可写目录再 `@exports/...`；或 `--content -` + stdin 喂全文
- 勿与 references 旧示例里的 `--mode` / `--markdown` 混用；现行 flags：`--command` + `--doc-format` + `--content`

**禁止：** `docs +create --as bot` 再指望用户当所有者或顺利移入知识库（bot 文档 docs-to-wiki 常 131006）。

## 🔴 写入前红线（2026-04-28 EvoDesk 事故衍生）

**任何对飞书文档的 `+update` / `+media-insert` / `+whiteboard-update` 操作前，必须按以下 4 步走：**

1. **wiki get_node 解析目标**（哪怕用户给的是 wiki URL 也要先解析）
   - 不准从 URL token 直接当 `--doc` 用，可能是 wiki node_token 而非 obj_token
   - 命令：`lark-cli wiki spaces get_node --params '{"token":"WIKI_TOKEN"}'`
   - 拿到真实 `obj_token` + `obj_type` + `title` + `has_child`

2. **fetch 当前内容 + 检测飞书 block**
   - 命令：`lark-cli docs +fetch --doc OBJ_TOKEN`
   - 必须 grep 4 类飞书 block 的存在数量：
     ```python
     for tag in ['mention-doc', 'sub-page-list', 'mention-user', 'whiteboard']:
       cnt = md.count(f'<{tag}')
     ```
   - **任一 ≥1** → 不准 overwrite，必须用 `--mode insert_before` 在某 anchor 段头插入（否则会 strip block，丢失链接关系）
   - 全为 0 → 可以 overwrite

3. **预览给老板**（blast=medium/high 操作的强制环节）
   - 列出：目标可读链接 `https://futurus.feishu.cn/wiki/<NODE_TOKEN>` + 标题 + 当前结构（前 60 行 grep 关键 anchor）+ 准备如何写入（overwrite 还是 insert_before 在哪个 anchor）+ 准备插入的 markdown 草稿
   - 等老板显式确认（"OK"/"按这样推"）才下手
   - 例外：本对话内已授权同类操作（如"批量推下一个"）

4. **写入 + 写后读校验**
   - sync-progress.sh 已自带 3 needles 校验
   - 手动调用 `+update` 后必须 fetch 一次确认改动落地

## 反模式（已发生过的真实事故）

- ❌ 从相邻文件名脑补域名/链接（2026-04-28 evodesk.dev 事故）
- ❌ 推前不预览，直接 sync-progress.sh roadmap → 老板"不和我确认一下飞书文档的链接么，避免推错了"
- ❌ overwrite 含 `<sub-page-list>` 的父目录页 → strip 子页面引用，整个目录炸
- ❌ overwrite 含 `<mention-doc>` 的导航页 → 链接关系断裂

## 与全局红线规则的关系

这条预防协议是 `~/.claude/rules/no-guessing.md` 在飞书域的具体实施：
- 三维评估的 blast 维度：飞书 overwrite 默认 blast=medium，含飞书 block 时升 high
- 心流真实性：连续推前不预览 = pseudoflow 信号
- 24h 违规史：上次推错过的话，下次必须给老板预览（哪怕 blast=low 也要）


## 核心概念

### 文档类型与 Token

飞书开放平台中，不同类型的文档有不同的 URL 格式和 Token 处理方式。在进行文档操作（如添加评论、下载文件等）时，必须先获取正确的 `file_token`。

### 文档 URL 格式与 Token 处理

| URL 格式 | 示例                                                      | Token 类型 | 处理方式 |
|----------|---------------------------------------------------------|-----------|----------|
| `/docx/` | `https://example.larksuite.com/docx/doxcnxxxxxxxxx`    | `file_token` | URL 路径中的 token 直接作为 `file_token` 使用 |
| `/doc/` | `https://example.larksuite.com/doc/doccnxxxxxxxxx`     | `file_token` | URL 路径中的 token 直接作为 `file_token` 使用 |
| `/wiki/` | `https://example.larksuite.com/wiki/wikcnxxxxxxxxx`    | `wiki_token` | ⚠️ **不能直接使用**，需要先查询获取真实的 `obj_token` |
| `/sheets/` | `https://example.larksuite.com/sheets/shtcnxxxxxxxxx`  | `file_token` | URL 路径中的 token 直接作为 `file_token` 使用 |
| `/drive/folder/` | `https://example.larksuite.com/drive/folder/fldcnxxxx` | `folder_token` | URL 路径中的 token 作为文件夹 token 使用 |

### Wiki 链接特殊处理（关键！）

知识库链接（`/wiki/TOKEN`）背后可能是云文档、电子表格、多维表格等不同类型的文档。**不能直接假设 URL 中的 token 就是 file_token**，必须先查询实际类型和真实 token。

#### 处理流程

1. **使用 `wiki.spaces.get_node` 查询节点信息**
   ```bash
   lark-cli wiki spaces get_node --params '{"token":"wiki_token"}'
   ```

2. **从返回结果中提取关键信息**
   - `node.obj_type`：文档类型（docx/doc/sheet/bitable/slides/file/mindnote）
   - `node.obj_token`：**真实的文档 token**（用于后续操作）
   - `node.title`：文档标题

3. **根据 `obj_type` 使用对应的 API**

   | obj_type | 说明 | 使用的 API |
   |----------|------|-----------|
   | `docx` | 新版云文档 | `drive file.comments.*`、`docx.*` |
   | `doc` | 旧版云文档 | `drive file.comments.*` |
   | `sheet` | 电子表格 | `sheets.*` |
   | `bitable` | 多维表格 | `bitable.*` |
   | `slides` | 幻灯片 | `drive.*` |
   | `file` | 文件 | `drive.*` |
   | `mindnote` | 思维导图 | `drive.*` |

#### 查询示例

```bash
# 查询 wiki 节点
lark-cli wiki spaces get_node --params '{"token":"wiki_token"}'
```

返回结果示例：
```json
{
   "node": {
      "obj_type": "docx",
      "obj_token": "xxxx",
      "title": "标题",
      "node_type": "origin",
      "space_id": "12345678910"
   }
}
```

### 资源关系

```
Wiki Space (知识空间)
└── Wiki Node (知识库节点)
    ├── obj_type: docx (新版文档)
    │   └── obj_token (真实文档 token)
    ├── obj_type: doc (旧版文档)
    │   └── obj_token (真实文档 token)
    ├── obj_type: sheet (电子表格)
    │   └── obj_token (真实文档 token)
    ├── obj_type: bitable (多维表格)
    │   └── obj_token (真实文档 token)
    └── obj_type: file/slides/mindnote
        └── obj_token (真实文档 token)

Drive Folder (云空间文件夹)
└── File (文件/文档)
    └── file_token (直接使用)
```

## 重要说明：画板编辑
> **⚠️ lark-doc skill 不能直接编辑已有画板内容，但 `docs +update` 可以新建空白画板**
### 场景 1：已通过 docs +fetch 获取到文档内容和画板 token
如果用户已经通过 `docs +fetch` 拉取了文档内容，并且文档中已有画板（返回的 markdown 中包含 `<whiteboard token="xxx"/>` 标签），请引导用户：
1. 记录画板的 token
2. 查看 [`../lark-whiteboard/SKILL.md`](../lark-whiteboard/SKILL.md) 了解如何编辑画板内容
### 场景 2：刚创建画板，需要编辑
如果用户刚通过 `docs +update` 创建了空白画板，需要编辑时：
**步骤 1：按空白画板语法创建**
- 在 `--markdown` 中直接传 `<whiteboard type="blank"></whiteboard>`
- 需要多个空白画板时，在同一个 `--markdown` 里重复多个 whiteboard 标签
  **步骤 2：从响应中记录 token**
- `docs +update` 成功后，读取响应字段 `data.board_tokens`
- `data.board_tokens` 是新建画板的 token 列表，后续编辑直接使用这里的 token
  **步骤 3：引导编辑**
- 记录需要编辑的画板 token
- 查看 [`../lark-whiteboard/SKILL.md`](../lark-whiteboard/SKILL.md) 了解如何编辑画板内容
### 注意事项
- 已有画板内容无法通过 lark-doc 的 `docs +update` 直接编辑
- 编辑画板需要使用专门的 [`../lark-whiteboard/SKILL.md`](../lark-whiteboard/SKILL.md)

## 快速决策
- 用户说“找一个表格”“按名称搜电子表格”“找报表”“最近打开的表格”，先用 `lark-cli docs +search` 做资源发现。
- `docs +search` 不是只搜文档 / Wiki；结果里会直接返回 `SHEET` 等云空间对象。
- 拿到 spreadsheet URL / token 后，再切到 `lark-sheets` 做对象内部读取、筛选、写入等操作。

## 补充说明 
`docs +search` 除了搜索文档 / Wiki，也承担“先定位云空间对象，再切回对应业务 skill 操作”的资源发现入口角色；当用户口头说“表格 / 报表”时，也优先从这里开始。

## Shortcuts（推荐优先使用）

Shortcut 是对常用操作的高级封装（`lark-cli docs +<verb> [flags]`）。有 Shortcut 的操作优先使用。

| Shortcut | 说明 |
|----------|------|
| [`+search`](references/lark-doc-search.md) | Search Lark docs, Wiki, and spreadsheet files (Search v2: doc_wiki/search) |
| [`+create`](references/lark-doc-create.md) | Create a Lark document |
| [`+fetch`](references/lark-doc-fetch.md) | Fetch Lark document content |
| [`+update`](references/lark-doc-update.md) | Update a Lark document |
| [`+media-insert`](references/lark-doc-media-insert.md) | Insert a local image or file at the end of a Lark document (4-step orchestration + auto-rollback) |
| [`+media-download`](references/lark-doc-media-download.md) | Download document media or whiteboard thumbnail (auto-detects extension) |
| [`+whiteboard-update`](references/lark-doc-whiteboard-update.md) | Update an existing whiteboard in lark document with whiteboard dsl. Such DSL input from stdin. refer to lark-whiteboard skill for more details. |

