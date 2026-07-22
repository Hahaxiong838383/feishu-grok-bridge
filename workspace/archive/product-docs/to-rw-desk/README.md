# To C 读写台产品定义文档库（本地归档）

> 归档时间：2026-07-20  
> 用途：跨会话理解 / 后续多文档合并 / 不依赖飞书在线读  
> 用户约定：会陆续提供相关文档，本目录持续累加并做合并摘要

## 源文档（已读）

| 文档 | 版本 | Wiki | obj_token | 本地文件 |
|------|------|------|-----------|----------|
| P003-空间光学读写台-PRD | **V1.7.5-20260610** | [SfVwwSRNkiDgtEkOOhScs3YNnFe](https://futurus.feishu.cn/wiki/SfVwwSRNkiDgtEkOOhScs3YNnFe) | `Kk8KdW1d5oI5Z6x5xCBcQh7pned` (docx) | 见下 |

### 本地文件清单

- `P003-PRD-V1.7.5-raw.json` — lark-cli docs +fetch 全量（xml）
- `P003-PRD-md.json` / `P003-PRD-V1.7.5.export.md` — markdown 导出
- `P003-PRD-V1.7.5-text.txt` — 去标签可读正文
- `P003-outline.json` — 标题大纲
- `embedded-sheets-info.json` — 内嵌表格 workbook 元信息
- `embedded-sheets-key.json` — 关键内嵌表精简数据
- `wiki-children.json` — 本 wiki 节点下子文档列表
- `KNOWLEDGE.md` — **合并用知识摘要（优先读这个）**

### 内嵌电子表格

- token: `Rc9jsZmdEhyVhutaupycuUfnnPj`
- URL: https://futurus.feishu.cn/sheets/Rc9jsZmdEhyVhutaupycuUfnnPj

## Wiki 子节点（尚未逐篇深读，待用户后续投喂）

| 标题 | 类型 | node_token |
|------|------|------------|
| P003-Max版交付标准-V0.3 | docx | MGhwwNYwdiBDbYkER8wcukklndf |
| Max & Ultra 摄像头定义 | docx | K06pw8BZdiAbZpk0XPGc5aj0ndh |
| 文档归档备份 | docx | LLVNwd00Ci85O6kkM9KcM7yrnLe |
| Roadmap规格配置对比表 V1.0 | sheet | Sa5CwabRXiSdu4kHgEVcI3vInDk |
| 数据通讯需求V0.1 | docx | XxakwOPPTiNs8PkDemocNHPqnYf |
| FUTURUS 爱视可小程序 用户协议 | docx | MAAqwf7Uni3NTdkYKhDc6zDEn7f |
| FUTURUS 爱视可小程序 隐私政策 | docx | WG7YwQvN4injO2k9kjZcmwVznvg |
| 后台_视光中心渠道商信息录入与用户管理系统界面_PRD | docx | LggKwaEQfic5j2kNh3ScAEaxnnh |
| 小程序V1.1【外部协作】-20251202 | docx | NuZywgvRJi7HBAkHPLnc6pxYnGf |
| 小程序配网&设备绑定定义变更-V1.1-20260109 | docx | GUdRwGOa3iOB1VkYTRLc4xssnBb |
| 【降本】读写台全方位竞品对标分析 | docx | XXfLwWm1qiS0lDkCthUcmX0QnIg |
| 【降本】二代-13.3 寸扩展屏产品定义V2.0 | docx | NzXTwDZNGi62tVkqglBcat5DnDf |

## 合并协议（后续文档）

1. 每篇新文档 → 落盘 `archive/product-docs/to-rw-desk/<slug>/`
2. 更新 `KNOWLEDGE.md` 的「变更/冲突/待合并」段
3. 冲突优先：**较新 PRD 版本号 > 专题子文档 > 会议纪要**；指标/价格 TBD 不擅自定论
4. 写飞书前先对账本摘要，禁止凭记忆编造规格

## Feature List 规格三视图（已整合 2026-07-20）

| 视图 | 记录 | 本地 |
|------|------|------|
| Eyescare Max 手动 `vewXMulmXa` | 157 | `specs/records-max.json` |
| Eyescare Ultra 电动 `vewihPqhJW` | 201 | `specs/records-ultra.json` |
| 降本护眼屏 V2.0 `vewkrSo9fs` | 33 | `specs/records-lf-screen-v2.json` |

- 整合摘要：**`specs/SPECS.md`**
- Base：`AuAFbpfEtaVyLKsAD1mcJa3Rnjc` / 表 `tblFvv2FN5NZIGPz`
- Wiki：https://futurus.feishu.cn/wiki/Um2AwjPfkiUASskP22gcLYTAnIg

## 软件及 AI 定义树（已整合 2026-07-20）

- 根：https://futurus.feishu.cn/wiki/I0r5wmn1Aih2HmkzuQCcDSqbnCe
- **汇总**：`software-ai/SOFTWARE-AI.md`
- 全文 24 篇：`software-ai/*.md` + `tree.json`

## 产品 BOM 树（已整合 2026-07-21）

- 根：https://futurus.feishu.cn/wiki/Dg09wcBQliPksUkMLSHc2Xfzntd （`2.2.6、P003 产品BOM`）
- **汇总**：`bom/BOM.md`
- 22 节点：`bom/tree.json`；明细 CSV：`bom/sheets/*.csv`
- 现行：FQT 五档销售 SKU + Max/Ultra 整机 SME + 13.36 屏组件 + 包材 V1.3
- 历史：老版 ME_BOM V1.2–V1.6；3C 审厂快照

## 打包装箱工艺（2026-07-21）

- Wiki：https://futurus.feishu.cn/wiki/Nr5BwrmMLirbblkudU5cXLExnfd
- 本地：`process/PACK-PROCESS-V1.md` + 3 张打包流程图 mermaid（无组装）
