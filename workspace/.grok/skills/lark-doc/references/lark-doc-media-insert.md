
# docs +media-insert（文档末尾插入图片/文件）

> **前置条件：** 先阅读 [`../lark-shared/SKILL.md`](../../lark-shared/SKILL.md) 了解认证、全局参数和安全规则。

把“创建空 block → 上传文件 → 设置 token”三步合并成一个命令，在**文档末尾**插入本地图片或文件。

## 命令

```bash
# 插入图片（默认）
lark-cli docs +media-insert --doc doxcnXXX --file ./image.png

# doc 支持直接传 docx URL（自动提取 document_id）
lark-cli docs +media-insert --doc "https://xxx.feishu.cn/docx/doxcnXXX" --file ./image.png

# 如果上一步是 create-doc，优先传返回值里的 doc_id
# 不要把 /wiki/... 形式的 doc_url 直接传给 docs +media-insert
lark-cli docs +media-insert --doc doxcnReturnedByCreateDoc --file ./image.png

# 插入文件（非图片）
lark-cli docs +media-insert --doc doxcnXXX --file ./spec.pdf --type file

# 图片对齐与描述（caption）
lark-cli docs +media-insert --doc doxcnXXX --file ./arch.png --align center --caption "架构图"
```

## 参数

| 参数 | 必填 | 说明 |
|------|------|------|
| `--doc <id>` | 是 | 文档 ID 或 docx URL（仅支持 `/docx/<document_id>` 形式自动提取；**不支持 `/wiki/...` URL 自动提取**） |
| `--file <path>` | 是 | 本地文件路径（最大 20MB） |
| `--type <type>` | 否 | `image`（默认）或 `file` |
| `--align <align>` | 否 | 仅图片：`left` / `center`（默认）/ `right` |
| `--caption <text>` | 否 | 仅图片：图片描述 |

> [!IMPORTANT]
> 如果上一步是 [`lark-doc-create`](lark-doc-create.md)，并且它在知识库/知识空间场景下返回的是 `/wiki/...` 形式的 `doc_url`，后续调用 `docs +media-insert` 时应优先传 `doc_id`，不要直接传这个 `doc_url`。

## 输出

命令成功后会输出 JSON，包含：`document_id`、`block_id`、`file_token`、`file_name`、`type`。

> [!CAUTION]
> 这是**写入操作**（会修改文档内容）—— 执行前必须确认用户意图。

## 获取真实 Web 界面截图（配合 media-insert 贴到飞书）

要把真实 Web 界面截图贴进飞书文档，得先拿到**中文正常的本地图片文件**，再 media-insert。踩坑与解法（2026-07-06 实测）：

- **无头浏览器（camoufox 等 headless Firefox）缺中文字体** → 中文渲染成方框；注入 webfont 常被网络/CSP 挡，不可靠。
- **claude-in-chrome（真 Chrome/Brave）中文正常**，但其 `screenshot`/`zoom` 存 MCP 内部、`a.click()` 下载被自动化沙箱拦 → 都拿不到本地文件。
- **可靠解法：页面内 html2canvas 截图 + 触发下载**（用 `javascript_tool`，**top-level await，不要包 async IIFE**——工具不等其 promise）：
  ```js
  await new Promise(res => { const s=document.createElement('script'); s.src='https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js'; s.onload=res; s.onerror=res; document.head.appendChild(s); setTimeout(res,6000); });
  // 先验 typeof html2canvas==='function'（CSP 可能拦 CDN）
  const canvas = await html2canvas(targetEl, { backgroundColor:'#0b0b0b', scale:1.5 });
  const a = document.createElement('a'); a.href=canvas.toDataURL('image/png'); a.download='ui.png'; document.body.appendChild(a); a.click(); a.remove();
  ```
  连 SVG（图谱/星图）都能渲染。图落 `~/Downloads`；首次可能弹保存确认框（用户没点则无文件）。
- **media-insert 的 `--file` 必须相对路径**（同 whiteboard `--source` / docs +update `@file`）：`cd` 到图片目录后用 `./ui.png`，绝对路径报 `--file must be a relative path`。

## 参考

- [lark-doc-fetch](lark-doc-fetch.md) — 获取文档内容（可用于确认插入后的结果、以及提取媒体 token）
- [lark-shared](../../lark-shared/SKILL.md) — 认证和全局参数