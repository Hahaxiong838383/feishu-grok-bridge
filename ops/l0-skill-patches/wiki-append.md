
---

## 与 owner 侧对齐补齐的章节

> 2026-07-30 沙箱内外能力对等。真实 node_token 不下发到共享层，但**保留结构与查法**，
> 照着做即可拿到自己那份 token。

### 管理侧常用父节点（锚点，勿猜）

知识库里有几个固定的父节点用于挂载不同类型的交付物。**不要凭记忆或猜测填 token**——
猜错会把文档挂到别人的树下。

| 用途（示例分类） | parent node_token | 说明 |
|------|-------------------|------|
| 部门/组织目标树 | `<向管理员索取，或按下方命令查>` | 子目标与里程碑挂这里；不放执行级任务 |
| 技术/项目文档区 | `<同上>` | 接口文档、设计文档等同级挂载 |
| 总表（多维表格） | `<同上>` | 还需要 obj_token 与 table_id 才能写记录 |

**自己查 token 的两种办法**（比要人给更可靠）：

```bash
# ① 已知父节点的 wiki 链接 → 解析出 node_token 与 space_id
lark-cli wiki spaces get_node --params '{"token":"<从 URL 里取的 token>"}' --as user

# ② 列某个知识空间下的节点树，逐层找目标父节点
lark-cli wiki spaces nodes list --params '{"space_id":"<SPACE_ID>"}' --as user
```

拿到后**在本轮任务内复用**，不要写进长期记忆——节点会被人挪动，硬编码迟早失效。
多维表格类父节点除 `node_token` 外还要 `obj_token`（真实表格对象）与 `table_id`，
三者都用 `get_node` + `base` 域命令查，不要拼。

### 新建节点身份

- `wiki +node-create` **必须 `--as user`** —— 节点所有者要是**用户本人**，
  禁止用 bot 身份创建交付节点（后续人改不动、权限也不对）。
- 挂到指定目录：`--space-id` + `--parent-node-token`
  （先用 `get_node` / `+node-get` 把父节点的 wiki URL 解析成 token）。
- 写正文：`docs +update --as user --command overwrite --doc-format markdown --content @相对路径`
  （⚠️ `@` 只认当前目录内的相对路径，绝对路径会被拒；长内容走 stdin）。
- Drive 文档 `wiki +move` 做 docs-to-wiki 时若返回 **131006**：改走
  「以 user 身份在父节点下 `+node-create`，再写正文」这条路。

### 权限表

| 方法 | 所需 scope |
|------|-----------|
| `spaces.get_node` | `wiki:node:read` |
| `spaces.nodes.list` | `wiki:node:read` |
| `+node-create` | `wiki:node:create` |

缺权限时不要静默失败——按平台的权限申请链路发卡，授权后会自动续跑。

### API Resources

```bash
lark-cli schema wiki.<resource>.<method>    # 调 API 前必须先看参数结构
lark-cli wiki <resource> <method> [flags]   # 再调用
```

> **重要**：用原生 API 前必须先跑 `schema` 看 `--data` / `--params` 的字段结构，
> **不要猜字段格式**。猜错的典型后果是参数校验失败（99992402）或写到错误位置。

常用 resource：`spaces`（含 `get_node` / `nodes`）、`spaces.members`、`tasks`（移动等异步任务）。
