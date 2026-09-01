# Grok Build 多租户记忆隔离草稿

> 记录时间：2026-08-02 09:05 CST  
> 状态：Inbox 暂存；待后续提炼进 `3-Thinking/` 或共享记忆。

## 背景

基于 GitHub 上 `xai-org/grok-build` 的开源源码分析，Grok Build 原生记忆机制主要围绕：

- `~/.grok/memory/MEMORY.md`：全局长期记忆。
- `~/.grok/memory/<workspace-hash>/MEMORY.md`：工作区长期记忆。
- `~/.grok/memory/<workspace-hash>/sessions/*.md`：跨会话 session 日志。
- `index.sqlite`：本地记忆索引。
- `memory_search`：跨 global / workspace / session 搜索记忆。
- `memory_get`：按文件路径与行号读取记忆。
- session end save / dream consolidation：内部写入与整理长期记忆。

## 单设备多租户结论

如果是一台设备上运行多租户应用，并且每个租户一个 Grok 引擎、配置自己独立记忆，最佳形态是：**每个租户独立 Grok Home、独立工作区、独立记忆索引、独立 MCP 凭据**。

不要让多个租户共享同一个 `~/.grok/memory/`，否则会出现：

- `memory_search` 搜索串租户。
- `index.sqlite` 混入其他租户 chunk。
- workspace hash 虽然按 cwd 区分，但 global memory 仍会共享。
- MCP 写入工具可能因为 namespace 或凭据错误写进其他租户空间。
- session 日志、审计日志、工具 trace 难以做租户级归属。

## 推荐目录模型

```text
/srv/grok-tenants/
  tenant-a/
    home/.grok/config.toml
    home/.grok/memory/MEMORY.md
    home/.grok/memory/<workspace-hash>/MEMORY.md
    home/.grok/memory/<workspace-hash>/sessions/
    workspace/
  tenant-b/
    home/.grok/config.toml
    home/.grok/memory/MEMORY.md
    home/.grok/memory/<workspace-hash>/MEMORY.md
    home/.grok/memory/<workspace-hash>/sessions/
    workspace/
```

## 推荐启动模型

轻量版：同机多进程，分别注入不同 `HOME` 和 `cwd`。

```bash
HOME=/srv/grok-tenants/tenant-a/home grok --experimental-memory --cwd /srv/grok-tenants/tenant-a/workspace
HOME=/srv/grok-tenants/tenant-b/home grok --experimental-memory --cwd /srv/grok-tenants/tenant-b/workspace
```

强隔离版：每租户一个容器或独立 Unix user，隔离：

- `HOME`
- `cwd`
- `.grok/config.toml`
- `.grok/memory/`
- MCP 配置
- API key / token
- 日志目录
- 工具权限
- 网络与文件访问范围

## 外部记忆系统适配

| 系统 | 多租户做法 |
| --- | --- |
| Mem0 MCP | `user_id=tenant_id:user_id`，`agent_id=grok:<tenant_id>`；最好每租户独立 API key。 |
| LangMem / LangGraph Store | namespace 使用 `("tenant", tenant_id, "agent", grok_id, "memory")`。 |
| Zep / Graphiti | user、session、graph 全部带 tenant 前缀；查询必须 tenant scoped。 |
| Grok 原生 Markdown | 每租户独立 `HOME` 最安全，天然隔离 global/workspace/session/index。 |

## 推荐生产策略

1. Canonical memory：每租户独立 Grok 原生 `~/.grok/memory/`，保留 `memory_search` / `memory_get` 的 path/lines 可审计能力。
2. Write API：用 Mem0 MCP 或自研 LangMem MCP 补足 Grok 缺失的显式写记忆工具。
3. Sync bridge：把外部高置信记忆定期导出回租户自己的 `MEMORY.md`，保证 Grok 原生搜索能读到。
4. Dream layer：用 Zep / Graphiti 做 session 到实体关系图谱的长期整理，再摘要回写 workspace/global memory。
5. Security gate：记忆写入走候选、审核、置信度、去重、脱敏流程；secret、临时命令输出、模型臆测不进长期记忆。

## 一句话结论

单设备多租户完全可行，但必须把 Grok 当成“租户内私有 agent runtime”：每个租户拥有独立 Grok Home、memory index、MCP 凭据和工作区。外部记忆系统只作为补充，所有读写都必须强制 tenant namespace 和权限校验。

