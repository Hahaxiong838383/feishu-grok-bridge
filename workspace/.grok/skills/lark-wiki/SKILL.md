---
name: lark-wiki
version: 1.0.0
description: "飞书知识库：管理知识空间和文档节点。创建和查询知识空间、管理节点层级结构、在知识库中组织文档和快捷方式。当用户需要在知识库中查找或创建文档、浏览知识空间结构、移动或复制节点时使用。"
metadata:
  requires:
    bins: ["lark-cli"]
  cliHelp: "lark-cli wiki --help"
---

# wiki (v2)

**CRITICAL — 开始前 MUST 先用 Read 工具读取 [`../lark-shared/SKILL.md`](../lark-shared/SKILL.md)，其中包含认证、权限处理**

## 新建节点身份（R21）

- `wiki +node-create` **必须 `--as user`**，所有者才是川哥；禁止 bot 创建交付节点
- 挂到指定目录：`--space-id` + `--parent-node-token`（先 `get_node` / `+node-get` 解析父 wiki URL）
- 正文用 `docs +update --as user --command overwrite --doc-format markdown --content @相对路径`
- Drive 文档 `wiki +move` docs-to-wiki 若 131006：改走「user 在父节点下 +node-create + 写正文」

## 管理侧常用父节点（锚点，勿猜）

| 用途 | parent node_token | 说明 |
|------|-------------------|------|
| 4.2 部门组织目标 | `SpmRwLiKAiE1HMkYdoQc2VWenLb` | 子目标/里程碑树；不含 L3 任务 |
| W2 记忆架构 / KidsBench | `GTKcwjoxWijCdCkbdMkcYbsznxj` | 1967 接口文档等同级挂此下 |
| P2 总表（bitable） | `OP4wwwuv8iIxHJkRswCccBHbnGe` | obj=`UVtzbzTSta1eiMs0Fytcd4BIn7e` · table `tblWV1bopvDT6DTr` |

## API Resources

```bash
lark-cli schema wiki.<resource>.<method>   # 调用 API 前必须先查看参数结构
lark-cli wiki <resource> <method> [flags] # 调用 API
```

> **重要**：使用原生 API 时，必须先运行 `schema` 查看 `--data` / `--params` 参数结构，不要猜测字段格式。

### spaces

  - `get_node` — 获取知识空间节点信息

## 权限表

| 方法 | 所需 scope |
|------|-----------|
| `spaces.get_node` | `wiki:node:read` |

