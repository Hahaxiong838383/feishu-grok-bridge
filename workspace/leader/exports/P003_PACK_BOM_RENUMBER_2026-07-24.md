# P003 包材 BOM 编号对齐 · 2026-07-24

> 规则：FUTU-03-06-017 · 触发记忆见 `leader/MEMORY.md`  
> 线上已改并回读 PASS；**OPEN 勿报完成**。

## 已做（线上）

| 对象 | 变更 |
|------|------|
| Max 包材 | 根 `STH000008AV012→AV013`；箱 `STH000001AV012→AV013`；设计BOM V1.2→**V1.3**（7/14）；A1/wiki 标题同步 |
| Ultra 包材 | 根 `STH000009AV012→AV013`；箱 `STH000005AV012→AV013`；设计BOM→**V1.3**；标题同步 |
| 护眼屏包材 | A1/wiki `…AV010…`→`…AV011…`；设计BOM V1.0→**V1.1**；根表内本已 AV011 |
| FQT000002 | 整机 P/N `SME000000AV010`→**`SME000215AV010`** |
| FQT 包材引用 | 001–004 已指 AV013；005 已指 AV011（改前即如此） |

Wiki：Max `G4W2wqGKai6GPEkY7WzcopJ9nHb` · Ultra `LffGwxi21i6vkgkKbJKcSjmznsg` · 屏 `VvgTwTITninjgtkHuh3cEKPhnDd`

## OPEN（后续触发再提醒）

1. **FQT Change List / 成品 AV**：是否补记包材子件升版；FQT 是否申新 AV（金蝶惯例）
2. **套组结构**：FQT001/003 是否挂屏包材裁剪子集（工艺 V1.8.1：保留 PE 袋等，剔除外盒/吸塑）
3. **ERP/金蝶 + Beta_Base**：是否已按新文件名导入/存档

## 依据摘要

- 下阶变更上阶升（表内备注 + 03-06-017）
- 金蝶版本 = 线下文件版本 / 命名 `编码_中文名_版本_日期`
