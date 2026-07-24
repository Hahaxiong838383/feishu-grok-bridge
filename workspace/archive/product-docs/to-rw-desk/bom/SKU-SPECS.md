# 爱视可产品 SKU 规格名称（for 产品 BOM 区分）

> 源：https://futurus.feishu.cn/sheets/I6pJs9aarh5TwatCQ4WcNOTWnkh?sheet=0ISHOF  
> 表标题：`爱视可产品SKU规格名称-for产品BOM区分`  
> 页签：`Sheet1` (`0ISHOF`) · `sku generator` (`XliayZ`) · `config` (`EdCcy8`)  
> 归档：2026-07-21 · rev **156** · CSV：`sheets/latest/sku-spec-*.csv`  
> ERP 列在表内仅写 **FQT** 前缀；完整流水号对齐产品 BOM（`BOM.md` §1.3）。
> **工艺/箱唛主名** = 列「天猫/京东sku规格名-简化」（EyesCare …）；长中文规格名仅对照。

---

## 1. 销售 SKU 产品名 ↔ 电商规格名（Sheet1 全量 8 行）

| # | 产品（BOM 侧） | 天猫/京东 sku 规格名 | 简化名（EN） | 现行产品 BOM（20260706） | 装箱默认 |
|---|----------------|----------------------|--------------|--------------------------|----------|
| 1 | **P003_Max_无屏** | 爱视可空间光学读写台【Max】1.0 | EyesCare Max 1.0 | **FQT000002AV010** | ✅ 默认 |
| 2 | **P003_Ultra_无屏** | 爱视可空间光学读写台【Ultra】1.0 | EyesCare Ultra 1.0 | **FQT000004AV010** | ✅ 默认 |
| 3 | **P003_护眼屏1** | 爱视可护眼屏1.0 | EyesCare LF Display 1.0 | （一代，无现行 FQT） | ❌ 不默认 |
| 4 | **P003_Max_护眼屏1** | 爱视可读写台【Max+护眼屏】套组1.0 | EyesCare Max+LF Display 1.0 | （一代套组） | ❌ 不默认 |
| 5 | **P003_Ultra_护眼屏1** | 爱视可读写台【Ultra+护眼屏】套组1.0 | EyesCare Ultra+LF Display 1.0 | （一代套组） | ❌ 不默认 |
| 6 | **P003_护眼屏2** | 爱视可护眼屏2.0 | EyesCare LF Display 2.0 | **FQT000005AV010** | ✅ 默认 |
| 7 | **P003_Max_护眼屏2** | 爱视可读写台【Max+护眼屏】套组2.0 | EyesCare Max+LF Display 2.0 | **FQT000001AV010** | ✅ 默认 |
| 8 | **P003_Ultra_护眼屏2** | 爱视可读写台【Ultra+护眼屏】套组2.0 | EyesCare Ultra+LF Display 2.0 | **FQT000003AV010** | ✅ 默认 |

---

## 2. config / 内部编码规则

### 2.1 字段含义（Sheet1 注释 + config 页）

| 码 | 含义 |
|----|------|
| **T** | 读写台（ProductLine） |
| **S** | 护眼屏（ProductLine） |
| **T&S** | 读写台+屏 套装（ProductLine） |
| **N**（Screen） | 无屏 |
| **A** | 友达（屏供应商向） |
| **V** | VAVE / 降本屏向（对应护眼屏 **2.0** 线） |
| **N**（Bundle） | 单机 |
| **S1** | 套装 1.0 |
| **S2** | 套装 2.0 |
| Channel | TM / JD / ALL / 线下 |

### 2.2 sku generator 样例（FormattedValue）

编码形态：`EC-{ProductLine}-{Model}-{Screen}-{Bundle}-{Version}`

| 样例编码 | 含义（表内/推导） |
|----------|-------------------|
| `EC-T-Max-N-N-V1` | Max 无屏单机 V1 → 对应电商【Max】1.0 |
| `EC-S-Max-V-N-V2` | 护眼屏 VAVE 单机 V2 → 护眼屏 2.0 向 |
| `EC-T&S-Max-V-S1-V1` | Max 带屏套装（表注：max 带屏幕版；代数看 S1/S2） |
| `EC-T&S-Ultra-V-S1-V1` | Ultra 带屏套装（表注：ultra 带屏幕版） |

> **电商对外名以 Sheet1 中文规格名为准**；EC- 编码供 BOM/渠道内部区分，勿单独作箱唛主名。

---

## 3. 与包材 / 工艺对齐

| 产线 | 包材 BOM | 工艺说明 |
|------|----------|----------|
| Max 无屏 | STH000008 **V1.3** | 工艺 V1.8 无屏 |
| Max+护眼屏2 套组 | STH000008 **V1.3** + **屏包材裁剪**（保留 PE 袋等；剔除吸塑/外盒/屏说明书信封） | 一箱；工艺 V1.8.1 |
| Ultra 无屏 | STH000009 **V1.3** | 工艺 V1.8.1 无屏 |
| Ultra+护眼屏2 套组 | STH000009 **V1.3** + **屏包材裁剪**（同上） | 一箱；适配器/外箱不同 |
| 护眼屏2 单品 | STH000013 **V1.1** 全量（表内根料 AV011） | 独立屏箱 |
| **护眼屏1 / 套组1.0** | 本轮无独立现行包材页签 | **暂不写入量产装箱默认流程** |

工艺 wiki：https://futurus.feishu.cn/wiki/Nr5BwrmMLirbblkudU5cXLExnfd（**V1.3+**）

---

## 4. 对外称谓速记

- 无屏整机：空间光学读写台【Max/Ultra】**1.0**
- 有屏套组：读写台【Max/Ultra+护眼屏】套组 **1.0 或 2.0**（代数看屏）
- 单卖屏：护眼屏 **1.0 / 2.0**（EN：LF Display）
