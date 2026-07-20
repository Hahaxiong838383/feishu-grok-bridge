<title>P003-空间光学读写台-PRD V1.7.5-20260610</title>

## 版本记录

<sheet sheet-id="BiTREU" token="Rc9jsZmdEhyVhutaupycuUfnnPj"></sheet>



---

## 产品名称

<sheet sheet-id="H8AS6H" token="Rc9jsZmdEhyVhutaupycuUfnnPj"></sheet>

---

## Roadmap 概要

<sheet sheet-id="0YNNW9" token="Rc9jsZmdEhyVhutaupycuUfnnPj"></sheet>

---

## 产品定位 & 适用版本对照

<sheet sheet-id="HSPLyN" token="Rc9jsZmdEhyVhutaupycuUfnnPj"></sheet>

## 硬件版本号：

### 版本号：

| 版本号 | 生产日期 | 备注 |
|-|-|-|
| MAX-B1-V1.7 |  |  |
| ULTRA-B1-V1.7 |  |  |

### 版本号命名规则

#### 命名格式

```Plain Text
型号-整机批次-硬件版本

```

**示例**：`MAX-A1-V1.7`、`ULTRA-B1-V1.7`

#### 组成部分

| 组成部分 | 说明 | 示例 |
|-|-|-|
| **型号** | PRO / MAX / ULTRA | MAX |
| **整机批次** | 按整机生产批次定义 | A1、B1、C1 |
| **硬件版本** | 与PRD版本号对应 | V1.7 |

#### 整机批次定义

| 批次 | 说明 |
|-|-|
| A1 | 首批试产整机 |
| A2 | 第二批试产整机 |
| B1 | 小批量生产 |
| C1 | 正式量产 |

---

### 硬件配置表

| 型号 | 整机批次 | 硬件版本 | 屏幕 | 主板 | 摄像头 | 电机 | 其他关键部件 | 备注 |
|-|-|-|-|-|-|-|-|-|
| PRO | A1 | V1.0 | — | — | — | — | — | — |
| PRO | B1 | V1.0 | — | — | — | — | — | — |
| PRO | C1 | V1.0 | — | — | — | — | — | — |
| MAX | A1 | V1.7 | — | — | 合芯影立5006 | — | — | — |
| MAX | B1 | V1.7 | — | — | 合芯影立5006 | — | — | — |
| MAX | C1 | V1.7 | — | — | 合芯影立5006 | — | — | — |
| ULTRA | A1 | V1.7 | — | — | 合芯影立5006 | — | — | — |
| ULTRA | B1 | V1.7 | — | — | 合芯影立5006 | — | — | — |
| ULTRA | C1 | V1.7 | — | — | 合芯影立5006 | — | — | — |



---

## 13.3 寸护眼屏规格书 20260720

<figure view-type="Card"><source href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=OTAxNmMzM2NhNjk3YzIyZjJjNzhiMzViY2IyYmRmNjBfNDkwMTNkMmU2YTdmNzRkYmEzOTE0YzRiMDgxNDNhY2VfSUQ6NzY2NDU0MDk1MjY2MDUxMTk4NF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="application/pdf" token="FjombEqfCoU9Pzx9Yg6csCAUnZe"/></figure>

## [设备状态定义 V0.6-20260526](https://futurus.feishu.cn/wiki/SfVwwSRNkiDgtEkOOhScs3YNnFe#KjhEdx9wNoUxjrxml2lcKUVpnRe)  （详见链接）

<callout emoji="🥖">
- 变更点：13.3寸护眼屏，在整机待机时，由断电状态调整为休眠状态定义。  
因为：护眼屏控制协议里面有休眠（熄屏）动作，硬件无法做到彻底断电，可以控制休眠。
- 详见标题链接，点击后进入同步块标题。
</callout>

## 设备状态定义 V0.5-2026515

### 更新点1：Max 和 Ultra 版读写台VID显示功能初始化需求，需要设备端打通以下信息：

#### **Max 版：**

将设备调节至最低位置时，该位置状态能被RK3562（安卓）获取，以便开发后续整机交互功能。复位到位设备是否能够感知

#### Ultra版： 

电动升降支架调节至最低位置时，该位置状态能被RK3562（安卓）获取，以便开发后续整机交互功能。

### 更新点2：Max & Ultra 版高度调节复位需求

1. **Max 版 20260515更新：**

   1. 当上电后没有进行过复位时，在设置界面中，像距显示处显示：需校准，进行过校准则正常显示像距。
   2. 此界面显示8S，从上电开始计时。
   
      1. 若界面显示的8S内网络未连接，则8s结束后关闭此界面，显示等待网络连接界面；
      2. 8S内网络连接成功，关闭界面进入游戏；
      3. 复位提示优先级高于联网提醒
      4. 此界面层级在设置界面下
      5. 当设备完成复位与网络连接时，关闭此界面（无需等待时间）
   3. 调节设备高低时，延续需要展示设置界面的通用逻辑，在设置界面中，像距显示处显示：需校准。
   4. 设备在上电后，如果未校准过，在设置界面中，像距显示处显示：需校准。

- 流程图：

  <whiteboard token="NeouwsrIghws8Sb1iWScxyxbnnk"></whiteboard>
- UI输出：

<readonly-block href="https://www.figma.com/embed?embed_host=share&amp;url=https://www.figma.com/design/mk1j3bvqegmJfzqYiULG6F/VID%E5%A4%8D%E4%BD%8D%E5%8A%9F%E8%83%BD?node-id=0-1&amp;p=f&amp;t=RhqLqTOZPogwy1Gj-0" type="iframe"></readonly-block>

校准动画：当设备复位时，切换界面展示为已校准，展示2秒后，正常显示像距

1. **Ultra 版 20260515更新：**

   1. 界面显示8S，从上电开始计时。
   2. 马达完全有记忆，初始化仅包含网络初始化，去掉马达移动的所有步骤，保证网络连接后关闭初始化界面即可
2. **更新点2 内容详见**  [**Max/Ultra版本：V2.0**](https://futurus.feishu.cn/wiki/WibjwHbYGiwjcFksvHZc1yjjnJd#share-NOJudTWSUoXsRdxsUkgcAnegnUc)

---

## 设备状态定义 V0.4-20260421

> 【V1.7变更】在 V0.3（20260320）基础上，新增摄像头动态开关逻辑。Pro版本不含摄像头，状态不变。

### Max / Ultra 设备状态总表

<sheet sheet-id="IlEnyC" token="Rc9jsZmdEhyVhutaupycuUfnnPj"></sheet>

### 【V1.7新增】场景五 摄像头动态开关逻辑

```Plain Text
整机工作状态（场景五）下：

  人在传感器 → 检测到「有人」
    延迟 1s 后 → 摄像头开启，算法模块启动

  人在传感器 → 检测到「无人」
    延迟 30s 后 → 摄像头关闭，算法模块停止
    （30s 防抖，避免孩子短暂离座频繁切换）

  平面镜霍尔开关触发关闭（用户折叠设备）
    → 摄像头立即关闭

  按键触发整机待机
    → 摄像头立即关闭
```

> 隐私原则：摄像头仅在用户明确在座使用时工作；图像仅本地处理，不存储原始画面，不上传云端。

---

## 按键功能定义及触摸屏设置功能定义[5. MAX/Ultra-按键功能定义-V2.2-20260610](https://futurus.feishu.cn/sync/EIYsdXjVqszdk9b745Ic3xklnX7?from=from_copylink)

**MAX**：保留一个按键（最右侧），功能：整机待机/开启 & 重启系统 

**Ultra**：保留三颗按键（右侧），依次为：设备下降 / 设备上升 / 整机待机开启&重启系统 --- 20260610 陈川 调整变更

**~~Ultra~~**~~：保留三颗按键（右侧），依次为：设备上升 / 设备下降 / 整机待机开启&重启系统~~

> 详细[5. MAX/Ultra-按键功能定义-V2.2-20260610](https://futurus.feishu.cn/sync/EIYsdXjVqszdk9b745Ic3xklnX7?from=from_copylink)

---

## <cite doc-id="LDmbw5irciTBfdkmFQwcslXHnxc" file-type="wiki" title="1.11 ⭐设置功能文档" type="doc"></cite>

<synced_reference src-block-id="PvabdVXLwsOyyTbkw2AcHtndnZc" src-token="BiVbdf16Co51Vixf54gcR6knnUg"></synced_reference>

## 【V1.7变更】摄像头定义 — 完整版

> 替换 V1.6《摄像头需求变更-20260305》章节，解除熔断，正式落地。

### 定点背景

2026年4月13日至17日，进行《P003项目摄像头选型验证进展沟通日会》。验证供应商：合利诚、合芯影立、泓嘉。综合成本、技术实现程度、出货一致性评估，**4月17日会议结论：定点合芯影立5006型号**。

### 摄像头硬件规格

<sheet sheet-id="an8ySy" token="Rc9jsZmdEhyVhutaupycuUfnnPj"></sheet>

### 【V1.7变更】结构开孔需求

**V1.6**：3月底交付版本，摄像头结构&外观不开孔（同Pro版本）。

**V1.7**：

- **Max / Ultra 前壳需新增摄像头安装孔**
- 孔位尺寸：待结构团队基于合芯影立5006模组外形尺寸输出开孔方案
- 外观要求：开孔处理方案与整机外观风格协调（参考正面外观评审）
- 安装固定方式：由结构团队确认（卡扣/螺钉/胶贴TBD）
- **Pro版本：维持不开孔**

### 【V1.7变更】摄像头功能定义（从TBD→已定义）

**保留功能：**

<sheet sheet-id="0jjOrO" token="Rc9jsZmdEhyVhutaupycuUfnnPj"></sheet>

**取消功能（延续V1.6决策）：**

<sheet sheet-id="lMgEqT" token="Rc9jsZmdEhyVhutaupycuUfnnPj"></sheet>

### 摄像头软件实现要求

**人脸/人像检测：**

- 检测距离：50～80cm（覆盖标准使用场景）
- 帧率：≥10fps
- 算法部署：云端推理
- 隐私要求：原始图像帧不存储、不上传；仅输出结构化数据（人脸坐标/眼点高度）

**人眼高度识别：**

- 输出：眼点Y坐标 → 换算为眼点距桌面高度（mm）
- 精度要求：±10mm以内
- 依赖光学参数：以48cm对焦距离为基准，45～55cm使用距离内效果最佳

**触发/关闭逻辑（软件层）：**

- 摄像头开启后算法模块自动启动
- 连续5秒未检测到有效人脸 → 输出"未识别"状态，通知嵌入式端
- 摄像头硬件关闭时，严禁调用摄像头数据流

---

## 【V1.7变更】小程序 / 3.1寸LCD 关联需求及软件（游戏）基线版本

### <cite doc-id="IOGAw6skuizpYvkHyAJcH2UPnKc" file-type="wiki" title="读写台软件——实际开发版本规划目录（二级计划）" type="doc"></cite>

<sheet sheet-id="yUjwfg" token="Rc9jsZmdEhyVhutaupycuUfnnPj"></sheet>



---

## 版本适用范围

<sheet sheet-id="fM5PZ1" token="Rc9jsZmdEhyVhutaupycuUfnnPj"></sheet>

---

## 遗留事项（后续版本处理）

1. **摄像头孔外观设计**：是否加装保护玻璃/镜片，颜色处理方案（待外观评审）
2. **坐姿监测P1功能**：算法精度验证后定义具体交互设计
3. **多用户识别**：人脸识别基础功能稳定后评估
4. **平面镜镀膜兼容性**：V1.6提出的镀膜方案变更是否影响5006可见光采集质量（待光学确认）

---

## 其他章节（与V1.6保持一致）

以下章节内容本版无变更，保留V1.6版本定义：

- 背景（B1/B2）
- 原则（Q3/Q4目标）
- P1整体规划 & 量产开发计划
- 产品名称详细说明
- Roadmap配置表（Feature List）
- 202603变更：设备状态V0.3（除摄像头外均不变）
- 202603变更：Max/Ultra按键定义V2.1
- 202602变更：硬件平台变更（RK3562+3.1寸屏）
- 202601变更：13.3寸扩展屏共电/亮度定义
- 202511/12变更汇总
- 距离传感器/人在传感器定义
- VID范围定义（手动2m-10m / 电动2.5m-10m）
- 13.3寸扩展屏亮度档位
- 全部BOM物料清单（摄像头行单独更新）
- 历史沟通记录

---

> **摄像头定点依据**：2026年4月13-17日《P003项目摄像头选型验证进展沟通日会》会议结论（合利诚/合芯影立/泓嘉三家验证）。4月17日会议：定点合芯影立5006；2026-04-21 陈川最终确认。

---

# 历史记录

# 版本

<table><colgroup><col/><col/><col/><col/><col/></colgroup><tbody><tr><td><b>版本号</b></td><td><b>日期</b></td><td><b>撰写人</b></td><td><b>更新内容</b></td><td><b>链接</b></td></tr><tr><td>V1.0</td><td>20250726</td><td>陈川、May</td><td>正式发布</td><td><cite doc-id="Q9gjwj2I2iAosKkJdiGchBJbn6g" file-type="wiki" title="P003-空间光学远望仪-PRD V1.0-20250726" type="doc"></cite></td></tr><tr><td>V1.1</td><td>20250803</td><td>陈川、May</td><td></td><td><cite doc-id="XxmkwOVxtiqo6pk4WKzcF8z3nQh" file-type="wiki" title="P003-空间光学远望仪-PRD V1.1-20250803" type="doc"></cite></td></tr><tr><td>V1.2</td><td>20251101</td><td>May</td><td>2.1roadmap更新<br/>2.5产品样机验收优化需求更新</td><td><cite doc-id="CTa3wR6jjicKL1k5GqhcEc9bnle" file-type="wiki" title="P003-空间光学远望仪-PRD V1.2-20251011" type="doc"></cite></td></tr><tr><td>V1.3</td><td>20251125</td><td>May</td><td>2.1Roadmap更新<br/>2.5202511/12定义变更及新增需求汇总</td><td><cite doc-id="UKqlwBdMJiyDcVkVvw7cgByUnzh" file-type="wiki" title="P003-空间光学远望仪-PRD V1.3-20251125" type="doc"></cite></td></tr><tr><td>V1.4</td><td>20260104</td><td>May</td><td>202511/12定义变更及新增需求汇总--加入新增需求，且转化定义<br/>202601定义变更及新增需求汇总<br/>--加入新增需求，且转化定义</td><td><cite doc-id="MPHAw2aQSivh7ZkY3GtcEHzLnDe" file-type="wiki" title="P003-空间光学读写台-PRD V1.4-20260104" type="doc"></cite></td></tr><tr><td>V1.5</td><td>20260204</td><td>May</td><td>细化软件定义</td><td><cite doc-id="Rq55wtUuTiVyIokfabecGS6qnnb" file-type="wiki" title="P003-空间光学读写台-PRD V1.5-20260204" type="doc"></cite></td></tr><tr><td>V1.6</td><td>20260306</td><td>May</td><td><b>基于Max/Ultra摄像头&amp;二代扩展屏外观-Alex评审结论20260305</b><br/><b>摄像头相关：</b><ol><li seq="1">暂时熔断，硬件预留摄像头（USB）接口；</li><li>同步继续进行摄像头技术方案评估与验证，实现“红外-识别人像”相关功能，砍掉“RGB-识别书本”相关功能；</li><li>3月底交付版本，摄像头结构&amp;外观上不开孔（同Pro版本）。</li><li>涉及到平面镜镀膜方案变更，急性可行性评估；</li></ol><br/>新增设备状态定义</td><td><cite doc-id="SfVwwSRNkiDgtEkOOhScs3YNnFe" file-type="wiki" title="P003-空间光学读写台-PRD V1.7.5-20260610" type="doc"></cite></td></tr></tbody></table>

# 背景

## B1

<cite type="user" uid-ref="u1" user-name="徐俊峰Alex"></cite>:

**公司的战略的精细调整，为尽快IPO，让公司的特点全面展示给一二级投资人，需要完成**

1. **车载产品国内市场，客户的多元化**
2. **车载产品海外市场，市场的多元化**
3. **非车载产品，产品的多元化**

   1. **To C**
   2. **To G?**



为满足26年目标所需的营收，在25年还需额外增加大约xxxx的收入

基于公司成熟光学设计方案，转化成能带来收入的c端消费品——光场书写台

**基于7月1号前后完成立项，9月底之前完成量产开发，十一后上市，年底达成营收的大目标，**急需与相关方开动员会，**组成临时项目组**（暂为保密项目），基于草版产品定义与概念方案，尽快拉项目和研发（光学和结构、电子）资源；

## B2

**内部所需资源：**

- **CEO：**整体方向把控，关键点决策，资源动员支持；
- **产品市场：**主导MVP阶段验证，输出产品定义，市场营销推广及销售sourcing&方案把控，供应链调研等；
- **基研：**<cite type="user" uid-ref="u2" user-name="吴慧军Hugo"></cite>

  - **光学：<cite type="user" uid-ref="u3" user-name="方涛"></cite><cite type="user" uid-ref="u4" user-name="周瑞Ray"></cite>@derek**等光学设计工程师；
  - **IPR：**专利申请、商标注册
- **研发：<cite type="user" uid-ref="u5" user-name="羊绍林Sloth"></cite><cite type="user" uid-ref="u6" user-name="王志芳Fiona"></cite>**

  - **结构：<cite type="user" uid-ref="u7" user-name="高曼莉Merry"></cite>委派**工程师，样机验证支持、结构方案详细设计、sourcing支持与量产跟踪交付；
  - **硬件：**<cite type="user" uid-ref="u8" user-name="刘浩"></cite><cite type="user" uid-ref="u9" user-name="钱敢Charlie"></cite>硬件方案详细设计、sourcing支持与量产跟踪交付
- **供应链：<cite type="user" uid-ref="u10" user-name="黄少龙"></cite>**供应链方案支持&sourcing&量产交付
- **项目：<cite type="user" uid-ref="u11" user-name="王晶"></cite><cite type="user" uid-ref="u12" user-name="徐洪奎"></cite>**项目规划&管理&交付



# **原则：**   

1. Q3完成

   - 7月中下旬，整机手板样件验证完成；专利、商标注册；
   - Q3末实现小批量生产，可接单；
2. Q4完成

   - 十一后开始销售；
   - Q4末有收入，收入目标xxxx

待讨论项：

有哪些测试项

曲面镜材质、加工时间、样机和量产版本是否可以用不同的材质；

目标成本：带屏幕1500；

预计销量：5万台/年；生命周期50万台

产品主导，产品定义、体验可以先



# P1

## 整体规划（同To C 非车载业务主页）



## **量产上市P1<cite doc-id="CWO0wnQOJivVxQkd8Aicx5aon3e" file-type="wiki" title="P003项目开发计划（P1）_V1.1_20251101.xlsx" type="doc"></cite>**

# <cite doc-id="XFS0d27XMoIWYhxaJ4xcguThnvL" file-type="docx" title="后续更新文档迁移至 20250813 V1.1_市场分析及销售策略" type="doc"></cite>

# 产品名称：

<synced_reference src-block-id="UUJhdoHoLsfCmIbQB2zcXAVgnTe" src-token="R47TdsdfFo4JtuxJePAcMRwknPu"></synced_reference>

# 产品定位&需求&定义

## **Roadmap：**

<synced-source><whiteboard token="WVbcwLKCHhsfKibTWMRcXTzXnuk"></whiteboard></synced-source>

<cite doc-id="XSxDdWmxVomLFHxkLDwczJw5nQb" file-type="docx" title="后续迁移至 产品中文名称库  更新" type="doc"></cite>

## **Roadmap配置表**

<cite doc-id="Um2AwjPfkiUASskP22gcLYTAnIg" file-type="wiki" table-id="tblFvv2FN5NZIGPz" title="产品研究需求&amp;功能管理库_Feature List" type="doc" view-id="vewXmWBTll"></cite>

### **R2**

<synced-source><table><colgroup><col/><col/><col/><col/><col/><col/></colgroup><tbody><tr><td><ol><li seq="1"><b>填写 (个人观点) 10min</b></li></ol></td><td><b>问题1 </b><b>初代 Pro的销售策略及原因</b><br/>（小程序+手动，屏幕可选）<br/>时间：Y25-M12</td><td><b>问题2</b><b> 一代标准版 Max的销售策略及原因</b><br/>（AI+手动，屏幕可选）<br/>时间：Y26-M3</td><td>二代 Ultra的销售策略及原因<br/>（AI+电动+屏幕必选）<br/>时间：Y26-M3</td><td>三代 Ultra2.0版本的销售策略及原因<br/>（AI+全自动+屏幕必选）<br/>时间：Y26-M6 需求评估</td><td>功能建议</td></tr><tr><td><cite type="user" uid-ref="u13" user-name="徐鹏"></cite><br/><cite type="user" uid-ref="u14" user-name="杨锐"></cite></td><td>建议终端价格：5980元<br/>核心思路：以中高端 PRO 版为过渡性产品切入市场、建立口碑，聚焦渠道突破与差异化竞争，不作为主销量 SPU，为后续产品铺垫。<br/><b>产品定位 --PRO版（</b><b>读写台</b><b>入市过渡）</b><ul><li>定位中高端，PRO 版为入市尝试，线下主推积累口碑；</li><li>不追求主销量，预计备货300pcs；</li></ul><br/><b>差异化竞争策略</b><ul><li>产品力：外接屏（网课功能）+ 小程序服务，构筑核心竞争力。</li><li>营销力：从渠道政策、营销支持等多维度助力渠道打造销售漏斗，区别竞品纯产品批发模式。 </li></ul><br/><b>渠道布局策略</b><br/>（1）线下渠道（核心）<ul><li>年前目标：铺设 10-20 家合作机构，打造渠道样板。</li><li>渠道类型：眼科门诊、视光中心、高端防控型眼镜店。</li><li>差异化优势：以小程序服务打破线下同质化竞争。</li></ul><br/>（2）线上渠道（辅助联动）<ul><li>私域渠道：随线下进度试销，自我炒作为主，控制放货。</li><li>营销推广：配合渠道口碑，品牌端推广提高声量，拉开差异，如核心技术推广铺垫、医生&amp;活动&amp;机构等背书；</li></ul><br/>11.24沟通价格梯度：<img name="img_v3_02sb_9667d261-bd61-4eb4-a08d-046613b42dbg.jpg" alt="图片为一张白板，上面用蓝色笔写有多个数字和计算公式。左上角有“12000”“5480”“6980”“10000”“11000”等数字，部分数字被圈出。右上角有“4980”“7980”“10980”“8000+10000”“11000”等数字，也有部分数字被圈出。下方有“5000”“7000”“9000”“10000”“12" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZDE4Y2ZkOTY5Y2IyZGJiMWU4Y2Q4N2ZhNTY0YWJlOTJfYzNlOWY5MzczMDVlOWVkYzdmYTYwZmYwMTE3NzcyMWRfSUQ6NzU3NjI2MjY3NzMyMDg2Mjk0MF8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="1.000000" src="VL4mbCtX7oGu0UxKTc0cG42MnTc"/></td><td>建议终端价格：6980元<br/>核心思路：以 MAX 版为正式新品树立行业高端标准，通过功能差异化与置换服务拉动销量，兼顾新客拓展与老客留存。<br/><b>产品定位 --MAX 版（主推</b><b>读写台</b><b>新品）</b><ul><li>定位：正式新品发布，树立业内高端读写台标准。</li><li>核心差异：强化 AI 交互功能，搭配外接屏可选方案，从功能与服务上区别传统读写台。</li><li>产品体验优化：屏幕提供可选方案，让客户自主感受适配需求。</li></ul><br/><b>差异化竞争策略</b><ul><li><b>核心竞争力：</b>跳出传统读写台产品局限，以 AI 交互升级和配套服务为核心，打造差异化优势。</li><li>用户运营与置换策略：老客置换<ul><li>针对早期 PRO 版用户，提供专属置换服务（如加1K直接换MAX，如果买屏，直接更换MAX）</li><li>针对初代产品用户，三个月后推出以旧换新政策，支持初代加钱换购一代产品。</li></ul></li></ul><br/><b>渠道</b><b>布局策略</b><ul><li>推广方式：线上、线下渠道同时主推。</li><li>线下铺设继续扩张及建立核心壁垒；</li><li>公域渠道与竞品差异化、机会点：京东 / 天猫强化运营差异化；抖音达人推 MAX 版冷启动，代播外溢品牌流量。</li></ul></td><td>建议终端价格：11980元（8980+）<br/>核心思路：正式公布替代替代远像屏方案，以“AI交互+电动调节+远像屏”功能闭环为核心，通过精准定位、差异竞争与科学渠道布局，替代传统远像屏并提升市场竞争力。<br/><b>产品定位--Ultra版（主推替代远像屏方案产品，品类名待定）</b><ul><li>定位：高端智能护眼学习装备，为学龄儿童提供“护眼+智能陪伴”一体化解决方案。</li><li>核心差异：以“AI交互+电动调节+远像屏”功能闭环，替代传统单一远像屏。</li><li>营销策略：采用“主机+13.3寸外接屏”捆绑销售模式，屏幕为功能必需配件不单独售卖，其BOM成本1700-1800元，对外标价3000元，通过组合提升客单价与利润</li></ul><br/><b>差异化竞争策略</b><br/><b>核心竞争力：</b>从“被动”到“主动”<ul><li><b>AI交互主动服务</b>：通过姿势矫正、学习进度跟踪等智能陪伴功能，解放家长精力，区别传统远像屏“仅护眼无服务”的局限。</li><li><b>电动调节精准适配</b>：随孩子身高、坐姿自动调整最佳角度，解决传统产品适配性差、需手动操作的痛点。</li><li><b>远像屏智能加持</b>：在核心护眼基础上叠加智能功能，形成“护眼+智能”双重优势，实现对传统产品的降维打击。</li></ul><br/><b>渠道布局策略</b><ul><li>推广方式：线上、线下渠道同时主推。</li><li>线下铺设继续扩张及建立核心壁垒；</li><li>公域渠道与竞品差异化、机会点：京东 / 天猫强化运营差异化；抖音达人推 MAX 版冷启动，代播外溢品牌流量。</li></ul></td><td>建议终端价格：16980元<br/>核心思路：以 “智能适配 + 屏幕换代 + AI 陪伴” 为核心，主打高端智能育儿场景，通过三重差异化跳出传统品类竞争，突出解放家长、适配孩子成长的核心价值。<br/><b>一、核心差异化卖点（对比传统产品）</b><ol><li seq="1">智能升降：动态适配成长</li></ol><ul><li>传统产品：固定高度或手动调节，适配性有限。</li><li>Ultra 2.0版优势：根据孩子实时坐姿、身高、视线角度自动调节，全程适配成长周期，无需频繁更换。</li></ul><ol><li>屏幕换代：体验全面升级</li></ol><ul><li>传统产品：仅满足基础显示，无内容与体验升级。</li><li>Ultra 2.0版优势：实现屏幕硬件 + 内容双重换代，搭载专属学习内容生态，兼顾实用与趣味。</li></ul><ol><li>AI 互动：解放家长精力</li></ol><ul><li>传统产品：仅为工具属性，需家长全程监督。</li><li>Ultra 2.0版优势：全自动 AI 互动替代部分陪伴场景，提供科学引导，实现 “工具 + 育儿助手” 双重价值。</li></ul><br/><b>二、推广与竞争方向</b><ul><li>定位：高端智能育儿学习装备，聚焦中高端家庭与科学育儿需求客群。</li><li>竞争策略：打造 “智能适配 + AI 育儿” 新品类认知，区别竞品单一功能属性。</li><li>渠道推广：线上线下同步强化差异化，通过场景化体验让用户直观感知价值。</li></ul><br/>三、需求评估<br/>本阶段基于销售情况及各方反馈，评估Ultra 2.0外接屏方案是否开发系统及加入学习内容资源；</td><td>功能建议：<br/>1、pro版的上市时最好配套平板一起上市，作为硬件功能上与竞品的差异化，如时间上赶不上，预留接口；<br/>2、小程序1.0：<br/>a）具备多账号管理，b端经销商和家长管理<br/>b）智能监测及推送建议，基于使用时长数据推送健康用眼方案<br/>c）b端客户的方案执行监管功能<br/>d）预约功能，视力检查、活动预约等<br/>3、PRO和MAX版本在功能上保留外接屏幕接口；（功能）<br/>4、外接屏幕开发系统，拓展主流学习app资源，需要同期考虑，更强化满足上网课需求；</td></tr></tbody></table></synced-source>

## **Roadmap详细需求列表：**

**新增两列：**定义新增&变更记录；更新类型

<readonly-block href="https://futurus.feishu.cn/share/base/view/shrcnrW4wWYwAQg0YjOzO8vyzwc?iframeFrom=docx&amp;ccm_open=iframe" type="iframe"></readonly-block>

## 202603定义变更及新增需求汇总

### 设备状态定义V0.6-2026526（20260526更新以下同步块内容，升级为v0.4）

<synced_reference src-block-id="F1g0dYztVs5GirbN37DcOeHCnQe" src-token="BiVbdf16Co51Vixf54gcR6knnUg"></synced_reference>

### 20260610MAX/Ultra按键定义变更

**整体按键位置保持不变，按键数量删减。**

- **MAX**保留一个按键（最右侧按键），作为整机待机/开启&重启系统功能；
- **Ullra**保留三颗按键（右侧三个按键），依次为设备下降、设备上升，整机待机/开启&重启系统功能。---20260610 陈川 变更
- **~~Ullra~~**~~保留三颗按键（右侧三个按键），依次为设备上升、设备下降，整机待机/开启&重启系统功能。~~

<synced_reference src-block-id="EIYsdXjVqszdk9b745Ic3xklnX7" src-token="ON48dqo5Ao7dX1xS0zGc3igtnhe"></synced_reference>

### **摄像头需求变更-20260305**

**基于Max/Ultra摄像头&二代扩展屏外观-Alex评审结论20260305**

1. 暂时熔断，**硬件预留摄像头（USB）接口**；
2. 同步继续进行摄像头技术方案评估与验证，**实现“红外-识别人像”相关功能，砍掉“RGB-识别书本”相关功能**；
3. 3月底交付版本，摄像头结构&外观上不开孔（同Pro版本）。
4. 涉及到平面镜镀膜方案变更，急性可行性评估；

## 202602定义变更及新增需求汇总

### **硬件平台变更-20260225**

- 游戏功能变更，经决策**P4硬件平台变更，+系统**，方案评估中
- 游戏相关定义详见<cite doc-id="AhuWwdff8iKzINkd8jkcVK7fnDe" file-type="wiki" title="游戏主页" type="doc"></cite>

### **新增软件基线-20260212**

<cite doc-id="WibjwHbYGiwjcFksvHZc1yjjnJd" file-type="wiki" title="P003-空间光学读写台 软件基线需求说明书V1.0-20260330" type="doc"></cite>

## 202601定义变更及新增需求汇总

### 13.3寸扩展屏共电通讯定义变更-20260127

<synced-source><p><b>原定义：</b>13.3寸屏幕上电后，平面镜两侧灯带熄灭，曲面镜下方灯带开启（单独控制）；</p><p><b>定义变更：</b><b>13.3寸屏幕上电后，平面镜两侧灯带+曲面镜下方灯带均开启，与13.3寸屏幕亮度（含开/关）、色温一起控制</b></p></synced-source>



### 13.3寸扩展屏亮度定义-20260102

<synced-source><table><colgroup><col/><col/><col/><col/></colgroup><tbody><tr><td><b>PWM</b><br/><b>占空比</b></td><td><b>背光</b></td><td><b>入眼亮度（nits)</b><br/><b>（单样机实测）</b></td><td><b>档位</b></td></tr><tr><td><del>100%</del></td><td><del>2200</del></td><td><del>360</del></td><td><b><del>/</del></b></td></tr><tr><td>75%</td><td>1700</td><td>250</td><td><b>1（高）</b></td></tr><tr><td>65%</td><td>1400</td><td>220</td><td><b>2（中）</b><br/>默认档位</td></tr><tr><td><del>60%</del></td><td><del>1300</del></td><td><del>210</del></td><td><b><del>2</del></b></td></tr><tr><td>50%</td><td>1100</td><td>170</td><td><b>3（低）</b></td></tr></tbody></table></synced-source>

### <cite doc-id="GUdRwGOa3iOB1VkYTRLc4xssnBb" file-type="wiki" title="小程序配网&amp;设备绑定定义变更-V1.1-20260109" type="doc"></cite>



## 202511/12定义变更及新增需求汇总

### P4硬件平台变更+屏幕变更需求

- **P4硬件平台+新屏幕（触控）用于Max，Ultra版本**；Pro版本维持S3硬件平台+现2.79寸屏幕；
- **屏幕选型需求：最终选型3.1寸屏**
- **相关文档：**<cite doc-id="N7K9wYbFuixM12kMcGDc71s0nLf" file-type="wiki" title="硬件升级方案评估（MAX版本）-2025-11-13" type="doc"></cite>

<whiteboard token="JUhdwM3RkhQW8SbPQ7Pc5ZRXnGd"></whiteboard>

<table><colgroup><col/><col/><col/><col/><col/><col/><col/><col/><col/></colgroup><tbody><tr><td><b>屏幕</b></td><td><b>基本参数</b></td><td><b>规格书</b></td><td><b>硬件变更评估</b></td><td><b>UI布局效果</b></td><td><b>视频</b></td><td><b>结构变更评估</b></td><td><b>外观评估</b></td><td><b>外观方案对比</b></td></tr><tr><td><b>3.1寸</b></td><td><img name="image.png" alt="图片为H0310S024T024 V0规格书3.1寸480X800 MIPI部分内容，重点突出“Resolution 分辨率”为480RGB x 800。该图片位于文档中屏幕选型需求部分，与上下文紧密相关，上下文提到最终选型3.1寸屏，此图片是对3.1寸屏基本参数中分辨率的具体说明，为屏幕选型提供关键参数依据。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=YzEzNjYxNmExOGZkMTgzNGQ4NDkxOWYwOWM0NDIxODVfM2U3NmYyNDc2YmM3MTJlNTY5MzA3YzAyOTA4NTM4NDVfSUQ6NzU3NzIyOTU0Mjk0NTY4ODc5NF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/png" scale="1.000000" src="CkUKb67R4oCr1oxNxdxcY4kqn9c"/></td><td><figure view-type="Card"><source href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MzMyODkzMzczYjc3ZWNjMmEzYjI1MjYxNzY2NmE1OThfNTBmM2NmYjhkNGU2NjhmNzgxMzhmMjc3Zjc0YmQ0MzdfSUQ6NzU3NzI5NDQwMTc0NDU3MTMzNV8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="application/pdf" token="ZGQUbLOXaop7z8xC3Xxcd441nPb"/></figure></td><td></td><td><img name="800_480_1.png" alt="图片展示了一只可爱的柴犬形象，背景为黑色。左侧文字显示“今日使用时长1小时20分”“当前使用时长50分”，字体为白色和橙色。该图片位于文档中“P003 - 空间光学读写台 - PRD V1.7.5 - 20260610”文档中“202511/12定义变更及新增需求汇总”部分，可能用于说明与空间光学读写台相关的时间使用情况，柴犬形象可能是用于增加趣味性。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NGQzN2Y2ZDg0OGQ1NjJkYmE0MDdhZmFiMGE5ZGM3OGJfNGEyMTljZGI5NWJmMDA1NDE1MjMzNzZmZTZjY2E4ZWVfSUQ6NzU3NzIzNDEwMjc5NTMyNDYzMF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/png" scale="1.000000" src="Ba2ebMebcoXICMxgdmwcFwsanOd"/><img name="800_480_2.png" alt="图片展示的是空间光学读写台的屏幕变更需求示例。画面左侧有一个倒计时器，显示时间为00:20，下方标注“任务进度”。右侧是一只可爱的柴犬 自动生成图片" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MmJhMTJiNTY0NTIwZTM2OGUxZDJlZDI4ZTRlN2M3ZjdfNzIzOTI4YjdjMDY4NzdkM2NkYWM3NzhlM2U1ZGY4NWRfSUQ6NzU3NzIzNDEyMzI1ODc0Mzc1OV8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/png" scale="1.000000" src="FhUAbuAl0o1aFgx9OGqcdXTZnjh"/><img name="800_480_3.png" alt="图片展示了空间光学读写台在不同像距和亮度下的色温曲线。左侧显示像距为5米，亮度为低。右侧是色温曲线图，从左至右依次为蓝、绿、黄、红等色温，最右侧标注“常规”。该图与文档中 “P003 - 空间光学读写台 - PRD V1.7.5 - 20260610”中硬件平台变更及屏幕变更需求相关，用于说明空间光学读写台在不同参数下的色温表现。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=YmYzMjQ3OGQ5NmJlMTNjZGQ2OWU1NTcxNzc4YjQxY2VfOGE0NmU4OGEyNWE2ODgwM2UwNmQ2NzA2NDk2NTU4NzBfSUQ6NzU3NzIzNDEzNjY5ODY4NjY4M18xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/png" scale="1.000000" src="OVS6bM6sHoz31Nx9lffcIQ70nCh"/><br/><b>800*480</b></td><td><figure view-type="Preview"><source href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MWM4Y2FkZDFkNjI2MWY1MDUyOTgwN2Q2YWNhMTFjNjhfOTM2YzA4Njg0MzIxMDgxOWIzY2U0NDQwZjVlMjQzNDhfSUQ6NzU3NzIzNTE1ODM0NTQ1MjQ5M18xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="video/mp4" origin-height="320.000000" origin-width="480.000000" token="ZYhAbkzPdo3RrmxBXkBcXSEqnug"/></figure></td><td></td><td></td><td><img name="img_v3_02sd_6f1e4c34-2c83-49f9-ba57-f23d9cfce8cg.jpg" alt="图片展示了不同尺寸的屏幕示意图，包括3.1寸、3.5寸、4寸三种尺寸，每种尺寸的屏幕外观相同，均为黑色边框，屏幕内有白色反光区域。其中，3.1寸和3" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NWM3NjEyYWU4NDcxN2EzMjAzNDY5NGE3ZDY0Yzk0ZjlfMGQwNDI0ZTk2NWZlMDk5MWM1MjQ2MzQ1NjVhMDhiMWJfSUQ6NzU3NzIzMjQ4NDkzMzg4MTA1NF8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="1.000000" src="PcxqbtjyloH2ABxAu3fcxnlbn9c"/></td></tr></tbody></table>

### 13.3寸扩展屏投屏选项定义

<synced-source><ul><li><b>投屏兼容&amp;适配：</b>电脑、平板、手机</li><li><b>投屏功能定义细化：</b>支持镜像和扩展；默认模式：镜像</li><li><b>相关文档：</b><cite doc-id="BGQWwqwc7iTthCkItCKcyAUGnqg" file-type="wiki" title="P003_护眼屏投屏功能EV验证20251120" type="doc"></cite></li></ul></synced-source>

### 底座底板+书写板子需求

- **底座尝试2mm**（先方案3mm），增大面积，实物验证稳定性、平整度
- **书写垫板-配件**

<whiteboard token="SY9XwB3PFhwDwFbyAGUcCpcsn8f"></whiteboard>

- **书写垫调研&采购验证**

<table><colgroup><col/><col/><col/><col/><col/></colgroup><tbody><tr><td>编号</td><td></td><td>材质</td><td>尺寸&amp;数量</td><td>参考链接</td></tr><tr><td><b>01</b></td><td></td><td><img name="img_v3_02tl_aaeeef6a-aece-4b00-89ce-de546d314a2g.jpg" alt="图片展示的是1188 选品中心中一款环保护眼书桌垫的页面。页面显示该书桌垫售价 5.62 - 99.79 元，1 块起批，有包邮、满 50 减 5 元等优惠。页面有 10+ 人好评，100+ 人已加购，店铺回头率 37.2% 。还标注了 16:00 前付款预计 3 天送达，广东中山发货，包邮等信息。页面底部有“立即铺货” 代发专柜价 一件价格 5.62 元”“立即下单退货包" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MDMzMzJjNjRjM2NmYzBmNDllZDYxMDRmYTBhYzgxYjJfYWY4OTcwN2RmZTNhZDc4YTk0NGIxMDNkMWYyMjc4ZDJfSUQ6NzU5MzMxMDAyNTcyNTA4NjY1MF8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="1.000000" src="TYB7b5CZZoQcA5x62eecPL1Hn7u"/><br/>PU（生态硅胶）<br/>软</td><td><grid><column width-ratio="0.213695"><img name="img_v3_02tl_673c9722-474f-4be6-8a3c-78d9de3514ag.jpg" alt="图片展示的是1688平台商品“PVC透明桌布 1元链接专拍防水定制专拍 磨砂1.5 7天无理由退货 极速退款”的待发货页面。页面显示商品价格为32.00元，已使用优惠券0.00元，实际支付0.00元，有“申请退款”“加采购车”等操作选项。下方有“1688有保障”标识，包含退货包运费、48小时发货等服务承诺，还有“旺旺联系”“拨打电话”等cola" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=N2M5NmM0ODViZDFkYTk0MmNkZGZlNTc2NDhlMmU0NmNfNGE1NjUyZjhhOGJhMjg4NDNhNDUyOWJjMDllZTczODJfSUQ6NzU5MzMxMDAyNTEwMDIxNzU0NV8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="0.675926" src="CUAub5jshoAeAUxu2bucrcYKnck"/></column><column width-ratio="0.213695"><img name="img_v3_02tl_88f1572b-a2f0-4d48-b5e8-b2b64e6d5acg.jpg" alt="图片展示的是1688平台中“中山市钜潮家居有限公司”店铺的聊天记录。店铺名称及店铺图标位于上方，店铺名称旁有“共1件”标识。聊天内容显示，店铺推荐了一款PVC透明桌布，尺寸为450*300mm，圆角20mm，价格为32.00元。下方有客服回复，经济款0.8MM，厚款1.2MM，询问选好厚度后报价。用户回复“两个厚度都要”，客服回复各一张，用户确认颜色为灰色。该图片与文档中底座底板需求相关，展示了PVC材质的桌面选择情况。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MmUzN2FkZjVlN2M1MWVjMWU0ZDU5ZmJlYjRlN2Q5OTFfOGUxYzgzMjEyZWZhN2Q0YjQ5M2NlYTY0Njg2MDI2YzNfSUQ6NzU5MzMxMDAyNTc0NjIwNTY0N18xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="0.675926" src="DW6sb1q76oAz7ax6KlSc7mEensf"/></column><column width-ratio="0.572610"><img name="img_v3_02tl_bbdb87ff-7425-419c-b74a-d2064072d1bg.jpg" alt="图片展示的是一款书写板子的设计图。板子呈矩形，表面有斜向条纹图案。图中标注了板子的尺寸，长为450±1mm，宽为300±1mm。该图与文档中底座底板 + 书写板子需求部分相关，可能是对编号08或09书写板子的尺寸规格图示，为其材质、尺寸等需求信息提供了直观的视觉参考，有助于明确书写板子的具体规格要求。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=YTgwZTZjZmFlNDY1Yjg0MDNiYzVkNTgwZWJlNjIxYzFfNzIzMjA0ZTcxYzUxNGFlM2Q4ZGMzNGY5NzczMmZkNTNfSUQ6NzU5MzMxMDAyNTAxNjM4MDYxM18xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="0.565891" src="PMOBbfhASofdxaxDMiVcPe8Pnbu"/></column></grid><br/>整张 厚度0.8mm/1.6mm各一张</td><td><bookmark name="Access denied" href="https://qr.1688.com/s/3YnAxLRH"></bookmark></td></tr><tr><td><b>02</b></td><td>浙江<br/>星海微梦桌面&amp;鼠标垫<br/>TB</td><td><img name="img_v3_02tl_495422fd-8625-4a07-af19-b9511b1c8bbg.jpg" alt="图片展示的是16888选品中心一款学生书桌垫的宣传图。图中手正拿起垫 自动生成图片" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=YTViNDJlMTEzNjk0ZjEwNjg5M2ZjOTZkYjg0ZjRiNjhfOGI1OGRmMWE3MDBjNDU2NTRmY2EyZGJlZWI2N2FjMzFfSUQ6NzU5MTcyNjA1ODMyNjQ2MTY1N18xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="1.000000" src="FOCBbvSSYosgplxL13pcu9Bin4c"/><br/>硅胶<br/>软</td><td><grid><column width-ratio="0.273806"><img name="img_v3_02tl_47fa9184-3847-462c-9ec7-21fe907ac51g.jpg" alt="图片展示的是" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NTk4ODhlMmZlNzgyMzA2ZjQ0ODg4YTFhZDM1MjliYzFfZDA1YzBkYzBmOWUzYjcxZTg4ZmQwYmE4Njc3MjcxOWVfSUQ6NzU5MTcyNjA4NzI0NDU2NTcwMV8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="0.675926" src="YTa4bi2fOoU6HIxbtSYci6WGnjb"/></column><column width-ratio="0.726194"><img name="img_v3_02tl_6318309a-c838-45bf-a30c-bbc46122925g.jpg" alt="图片展示的是底座底板尺寸图，用于说明底座底板的尺寸及细节。图中底板尺寸为147mm x 30mm x 45mm，四角均为2cm圆角，且在左上角和右上角各有一个9.4mm x 26.2mm addCriterion图片" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZTI5NTIyMzg0ZjUxZWIzODg0ODQwMjg1N2U0MmRmYWVfMjYxZTUxMjIzZTNhZjU3NzA1MDVkN2FiZGY1Y2MwNDBfSUQ6NzU5MTcyNjIwMjIzNTEyODgwMF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="0.733668" src="KRx9bvwtOoSBQtxQtLYc9JTonKh"/></column></grid><br/>厚度1.6mm<br/>灰色缺口、完整各一张</td><td>【淘宝】大促价保 <a href="https://e.tb.cn/h.78hjcPx8TYbqctI?tk=LP4oUXadLVS">https://e.tb.cn/h.78hjcPx8TYbqctI?tk=LP4oUXadLVS</a> CZ007 「护眼硅纯色床头柜垫子盖布防烫防水防尘桌面保护桌垫轻奢套罩桌布」<br/>点击链接直接打开 或者 淘宝搜索直接打开</td></tr><tr><td><b>03</b></td><td>南通卫拓<br/>1688</td><td><img name="img_v3_02tl_02557340-f1f2-4f80-aa39-9afc0536a4cg.jpg" alt="图片展示的是一个待收货的订单页面。页面显示商品已发货，包裹正在等待接收，发货时间为01 -06 09:37，物流公司为圆通速递。订单包含一款“超纤维有机硅”防污学生儿童书，尺寸160*90mm，数量1件，原价28.04元，现优惠价24.84元，共优惠0元，总实付0元。页面还显示有72小时发货、上门取件、自动减免首重运费等服务，底部有订单号、查看物流、再次购买、确认收货等操作选项。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZmM1MmEwMzNjNzA3YWVkMDczYjJiMDMwOWZhNGUwOGFfN2MwMTYyNzBiMzMxMjcxY2M1MzM2ZDQ1YWZjNmUzMTdfSUQ6NzU5MzMxMDEwNTkyMDM3NTc2MV8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="1.000000" src="AMCfbYCSRoBygZx5EgecFVrznhg"/><br/>有机硅（EPU+PVC一体革）<br/>软</td><td>暂时不可定制<br/>30*90<br/>厚度？（客服不回复）</td><td><bookmark name="Access denied" href="https://qr.1688.com/s/KOM1BbMB"></bookmark></td></tr><tr><td><b>04</b></td><td>深圳市极光影科技<br/>1688</td><td><img name="img_v3_02tl_5b2ea807-1620-4a89-9c68-04c1de6f04ag.jpg" alt="图片展示的是一个待收货订单界面。订单编号为498990031331920705，商品为液态手感皮质鼠标垫办公桌无异味（皮质款）方形 - 古董白，共2件，原价14元，共优惠2元，总实付0元。显示商品已发货，包裹正在等待接收，发货时间为01 - 06 10:26，快递为中通快递（ZTO），并有收货地址等信息。下方有旺旺联系、拨打电话、订单号复制等操作选项，以及“确认收货”按钮。该图片与文档中底座底板+书写板子需求的选品信息相关，体现了采购商品的收货状态。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NTNjZWYyMzg1YjhhZWU4YTZkNmRhMTVlNjgyYWU4NjZfOTkxOGY0ODhiMTAwNDI1Y2JiMGZjM2NjZjIzYjE5YmNfSUQ6NzU5MzMxMjE1OTA4NjYyNzc5M18xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="1.000000" src="AfCMbDydaoIEbbxO39Oc7DZzndq"/></td><td>厚度2mm</td><td><bookmark name="Access denied" href="https://qr.1688.com/s/FpheX62D"></bookmark></td></tr><tr><td><b>05</b></td><td>宜试酷鼠标垫<br/>JD</td><td><img name="img_v3_02tl_22e366e5-0340-4c22-89da-95975eabc8fg.jpg" alt="图片展示的是京东平台商品出库信息界面。上方显示运输中，当前在德州市，预计明天09:00 - 21:00送达。。有地图标识位置。下方有“运输中”“自营业”“自配送”标识，显示订单由京东【德州齐兴接货仓】准备送往【德州晏集货分拣中心】，并有公司地址及电话。商品为宜适酷（EXCO）液态硅胶鼠标垫，数量1个原价17.9元，现价17.9元，支持7天无理由退货。下方有“送朋友”“加购物车”等操作按钮，以及订单编号、支付方式等信息。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MmY0NDU2OGYxMmJhYjRkMTJlZDYzNmUwMGNlOGFlODVfNmI5M2I3ZWI0YjM5N2MyMmU1ZGFhNDJiM2Y3NTZkMzBfSUQ6NzU5MzMxMjE2MTA5MTM3NDAxMV8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="1.000000" src="FyKGbXspOoQBNYx2MsKc6HaNnWe"/><br/>（液态）硅胶一体成型</td><td>厚度2mm</td><td>https://3.cn/2Az5YY-M?jkl=@M9HK579MqHhl</td></tr><tr><td>06</td><td>东莞<br/>通盛塑胶绝缘材料有限公司<br/>TB<br/>（已加微信）</td><td><img name="img_v3_02tl_41febd82-c34b-4735-aee2-4f84e66470cg.jpg" alt="图片展示的是1688选品中心的一款PVC片材商品。画面中呈现了两种颜色的PVC片材，左侧为亚黑，右侧为亚白。下方有价格信息，25元起，可享88VIP减2元，已售4000+。商品规格为哑光黑色PVC塑料板，哑白PVC片材，哑光板材黑色薄胶片，硬片聚氯乙烯，厚度0.4mm，尺寸A4。店铺评分超过99%同行，店铺塑料板回购第1名。图片与文档中底座底板需求相关，对应文档中编号09的德州旺驰橡塑PVC软片材需求。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZWI3YTRmODZhZjhiZWMyMGRkMWRiY2JjNDU5MmY3MTJfZjRkM2JmYmZiZWVkYjZjYTRhZDczOTNlMmQyZjU5MmZfSUQ6NzU5MTcyNjk4MzYzODIwNzcxNl8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="1.000000" src="AXPNb42WwoY1QhxvmcRcBnQTncg"/><br/>PVC&amp;哑光<br/>硬</td><td><grid><column width-ratio="0.500000"><img name="img_v3_02tl_db435000-c713-4716-888a-16ae6f5bc7bg.jpg" alt="图片展示的是与东莞市通盛塑胶绝缘材料有限公司的聊天界面，时间显示为12:17。对方店铺商品有哑黑色pvc塑料板等，售价25元。聊天中询问其他颜色，对方回复有黑色，三毫米厚有浅灰和深灰。又询问2mm能否要哑黑，得到肯定答复，还询问1mm浅灰和3mm深灰是否可行，对方均回复好。最后要求对方发链接。该图片与文档中底座底板+书写板子需求里PVC材料相关内容相呼应，可能是采购沟通记录。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZDcyMzBiNWQzZDRiZGY3NTYzNjllOGMxZTk5Yzk3ZmVfMTE0ODMyY2RiYWZkZWYzNDQ3ZDUwZGQ3MTUyZWExMjhfSUQ6NzU5MTcyNzEwODg3MjM5MTg4MF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="0.675926" src="UBlpbSHotoQAUexKwiXcFGTIn8g"/></column><column width-ratio="0.500000"><img name="img_v3_02tl_b1633653-93b1-4ae5-89f9-e9eab1333c6g.jpg" alt="图片展示的是16" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZjY1NzlkYzY2MjFlZTcxMjBiODgxMWE5OWUzNmJjYTJfNDJkYjYxNTg2NjdjMzUzYWEyODM4YWM5MGY3ZmVhNzNfSUQ6NzU5MTcyNzE2NzUyNTA4MDI4NF8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="0.675926" src="CrlKbad23o2HhZxHFhtcMo76n6d"/></column></grid><br/>缺口 厚度2mm（哑黑）一张；<br/>缺口 厚度3mm（哑灰）一张；<br/>完整 1mm（哑灰）一张</td><td></td></tr><tr><td>07</td><td>浙江宁波<br/>固毅<br/>TB</td><td><img name="img_v3_02tl_503194f3-ba5a-4e5c-947c-248dd7a07a5g.jpg" alt="图片展示的是手机购物平台上一个商品的待发货订单页面。收货地址为前沿科技新港.金田加速区15号4号楼一层货架，后天13:22前发货。商品是天猫固旗旗舰店的灰色PVC硬板白色PVC板，厚度1mm，售价35元。订单信息显示实付款35元，订单号为4990462562983920705。页面下方还有服务保障相关内容，如88VIP退货包运费等，并有申请开票、催发货、修改地址等功能按钮。此图片与文档中底座底板+书写板子需求内容无直接关联。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ODJmNGUzM2U3ZTA0ZWJjZTM5MjEwOWJjYTljZGFiMzhfM2FjMTIwNWU5NTY3ODNlYzFjMDdjNjFiMDdlZGExZDhfSUQ6NzU5MTc0NDA4MjIzODU3MzUxMl8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="1.000000" src="G7zwbEEvwoCiKCx4bjjcVpgFnxh"/><br/>PVC&amp;哑光<br/>硬</td><td><img name="img_v3_02tl_4be0588f-06f5-465b-a057-545618d8a1fg.jpg" alt="图片为与固" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MjFhYzczOGFkZjgwY2RhNWE4NGU3MGNiNTJjMDM4NGVfMzdhZGEwM2IzZGVmMmZjMmVkOTU5ODY5ZmUxNTQ0NjRfSUQ6NzU5MTc0NDEwNjE5Njc4MjI2Nl8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="1.000000" src="L6VZbrI3IotYrGxvyNXcXaX8nKc"/><br/>缺口 厚度2mm（哑灰）一张；<br/>缺口 厚度3mm（哑灰）一张；</td><td></td></tr><tr><td>08</td><td>浙江金华<br/>1688选品中心<br/>官方供应链<br/>1688</td><td><img name="img_v3_02tl_3e498138-a2c6-40d2-9b92-0b560ed1fceg.jpg" alt="图片展示的是1688选品中心官方供应链购买的A3A4切割垫板美工内容。图片中显示商品已发货，包裹正在等待接收，发货时间为01 - 06 08:02，快递为圆通速递，地址位于北京通州区马驹桥镇前沿科技创新港金田加速区15号院4号楼5此图片与文档中底座底板+书写板子需求中关于A3黑色切割垫板的需求相关，直观呈现了采购的垫板商品信息。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZTM5NGQyZWYyM2Q4NWJjNjRkMjU5NTRhYzYyYjQzMjJfZGFiNDEwMjA2NDUyMThlZTk1NGY4YTNhYTJiNTAyMTJfSUQ6NzU5MTczMDg4MzM4MDU3OTI4M18xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="1.000000" src="NpaGbZHyQoL2atx6Q6BcU6pPnJh"/><br/>PP<br/>硬</td><td>A3 黑色 <br/>厚度0.9mm 八张<br/>厚度1.4mm 八张</td><td></td></tr><tr><td>09</td><td>德州旺驰橡塑<br/>1688<br/>（已加微信）</td><td><img name="img_v3_02tl_9c5f37b1-107d-41cd-8f6e-a58e430d71ag.jpg" alt="图片展示的是1688平台德州旺驰橡塑制品有限公司销售的PVC软胶板商品页面。页面显示商品已发货，承诺01月12日12:44:58前发货，当前状态为“待发货”。商品规格为绿色，尺寸为A3，共2件，原价3元/件，现优惠价0元，实付21元。页面还提供了申请退款、加采购车、申请退款、加采购车等操作选项，以及1688有保障的退换货服务、上门取件、自动减免首重运费等信息。该图片与文档中底座底板+书写板子需求中提及的PVC软胶板材质相关，直观呈现了商品信息。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MDkyY2E2YWFhMzY5Y2E3ZjBkN2MwMjA5Mzk5ZjQ3ZDRfOWJjNDM5YmIzMmFjN2I4NjJlOTIzNWJmZGVjYmVhZTNfSUQ6NzU5MTczNDI5OTY3OTE2NTQwMl8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="1.000000" src="U98dbHHewo4g2Lxf2ljclZ26n0f"/><br/>PVC<br/>软？</td><td>A3 灰色<br/>常规厚度3mm<br/>厚度2mm需有起订量？<br/>无1mm</td><td></td></tr></tbody></table>

### 霍尔开关识别遮光板需求

平面镜边框（LED处）➕霍尔开关，可识别磁吸遮光板。

目的：识别到磁吸延长板可N倍积分，鼓励孩子正常使用产品（首先不排斥，提升积分趣味性）。

### VID变更需求

#### <cite doc-id="E2G3whateiOJeWksksBcmNyDnEg" file-type="wiki" title="P003-VID变更评估" type="doc"></cite>

**最终结论**

<synced_reference src-block-id="NLPWdZlkIsKQFRbfQzacGe7vnZg" src-token="GP4JdrktOoTZZZx8eSlcWJKFnog"></synced_reference>

#### 竞品眼点高度对比测试

<synced-source><table><colgroup><col/><col/><col/><col/><col/><col/><col/><col/><col/><col/><col/><col/><col/></colgroup><tbody><tr><td></td><td><b>对应VID</b></td><td><b>2m</b></td><td><b>2.069m</b></td><td><b>2.208m</b></td><td><b>&lt;2.5m</b></td><td></td><td><b>3m</b></td><td></td><td><b>8m</b></td><td></td><td><b>10m</b></td><td><b>16m</b></td></tr><tr><td rowspan="2"><b>爱瞳</b></td><td>眼点到桌面距离</td><td>光学设计：<br/>277.5mm</td><td>光学设计：<br/>283.5mm</td><td></td><td></td><td></td><td>样机测试：340mm<br/>光学设计：333.5mm<br/>（320mm+13.5mm）</td><td></td><td>420mm</td><td></td><td>样机测试：425mm<br/>光学设计：417.2mm<br/>(403.7+13.5mm)</td><td>460mm<br/>@最高</td></tr><tr><td>物距变化<br/>（最低位置为基准）</td><td>-56mm</td><td>-50mm</td><td>-40mm</td><td></td><td></td><td></td><td>76mm</td><td></td><td>84mm</td><td></td><td>100mm</td></tr><tr><td rowspan="2"><b>安目佳</b></td><td>眼点到桌面距离</td><td></td><td></td><td></td><td>300mm<br/>@最低；显示&lt;2.5m</td><td></td><td>360mm</td><td></td><td>460mm</td><td></td><td>465mm<br/>@最高；显示大于8m</td><td></td></tr><tr><td>物距变化<br/>（最低位置为基准）</td><td></td><td></td><td></td><td></td><td>55mm</td><td></td><td>120mm</td><td></td><td>137mm</td><td></td><td></td></tr><tr><td rowspan="2"><b>BOE</b></td><td>眼点到桌面距离</td><td></td><td></td><td></td><td></td><td></td><td>360mm</td><td></td><td>425mm</td><td></td><td></td><td></td></tr><tr><td>物距变化<br/>（最低位置为基准）</td><td></td><td></td><td></td><td></td><td></td><td></td><td>70mm</td><td></td><td></td><td></td><td></td></tr></tbody></table></synced-source>

#### 光学测试

<synced_reference src-block-id="H4MwdchqcsBPfpb75AvcGey9nxe" src-token="Ioo8dbBImoFWr9xAg4HcXzyIndb"></synced_reference>

#### 用户身高数据

<grid>
<column width-ratio="0.499851">
![图片为男孩身高体重标准表（0 - 18岁），以年龄为横轴，身高和体重为纵轴，展示了不同年龄男孩的身高（P50）及正常范围（P3 - P90）、体重（P50）及正常范围（P3 - P90）。如1岁男孩身高P50为76.5cm，正常范围71.0 - 82.7cm，体重P50为10.05kg，正常范围8.3 - 12.3kg。该表与文档中用户身高数据部分相关，用于参考男孩身高体重标准。](https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MTVkZGIwNDRjNTgyNWU3ZmJjNWJmZmEzYjMxZDI4ZDBfNDNjMTIzZjUwMDJjODNhZGQ5MDA3M2Q2ZTEwNzJiZGZfSUQ6NzU3OTA4MDY3Mzg0OTIxNTk2Nl8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM)
</column>
<column width-ratio="0.500149">
![图片为女孩身高体重标准表（0 - 18岁），以年龄为横轴，身高、体重、正常范围（P3 - P90）为纵轴。表格详细列出了1岁至18岁女孩的身高（P50）及对应体重（P50），并标注了正常范围。如1岁女孩身高75.0cm，体重9.40kg，正常范围8.0 - 11.8kg。该表与文档中用户身高数据内容相关，为身高数据提供参考标准。](https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=OWJkZDhkMjE0YzU2MmQ1NDdhNzJkOWM2MDgyNDU3NTZfZTRhODgxZGE1ODFhZDI1MTA1YjZmNDk3NDI3MzFlMzRfSUQ6NzU3OTA4MDc0NzM0MTg0MzY0MV8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM)
</column>
</grid>

### 配件需求清单

<synced-source><table><colgroup><col/><col/><col/><col/><col/><col/><col/><col/><col/><col/><col/></colgroup><tbody><tr><td><b>新增日期</b></td><td><b>名称</b></td><td><b>型号</b></td><td><b>尺寸</b></td><td><b>颜色</b></td><td><b>单机数量</b></td><td><b>实物位置</b></td><td><b>最终效果需求</b></td><td><b>竞品参考图</b></td><td><b>链接</b></td><td></td></tr><tr><td rowspan="11">20251125</td><td><b>平面镜保护膜</b></td><td rowspan="3" vertical-align="middle"><b>007</b><img name="a7369ad6f805af70e301f79a4203d8a8.jpg" alt="图片 addCriterion图片展示了一张透明塑料袋，袋内装有物品。塑料袋上用黑色笔写着“" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MTdlZGJkYWU1YjU0MjVkZGNmMGRlY2M1OGMyYjY1N2ZfMDliMGIwZTU1NzRlNmUwMTEwNmVmNzMxMzUzYjllYjhfSUQ6NzU5MjQ0NTA2MDU4ODI3NjkzMF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="1.000000" src="AgZJbUJCHozf4UxhSPLc3aMSnkf"/></td><td rowspan="3" vertical-align="middle"><b>（TBD)</b><br/>待结构出详细图纸</td><td rowspan="3" vertical-align="middle">透明</td><td>2<br/>（正反两面）</td><td>正面<img name="f501b949cbf3e703db0a19509da0ba05.jpg" alt="图片展示的是P003 - 空间光学读写台产品样机。画面中有一张白色纸条，上面有“禁止通电 请先将电源适配器断开电源后，再进行揭膜”的警示语。纸条下方贴有“P003 - 产品样机 - 3”标识。画面右下角有“化学”标签。该图片与文档中配件需求清单上下文相关，直观呈现了产品样机上需注意的警示标识，辅助说明产品样机的外观及安全提示。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NGI4MWJkODA5MTJkMmI0YTgyNTEwY2M3ZWM5MWQ5MDZfNmE1Mjk3NTcxYzg0NjIxMDY2NzRjMmVkM2Q5YTNiM2RfSUQ6NzU5MjQ1NDIyMDQwNjc4NzI3MV8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="0.073857" src="CcmtboykhoEHRwxlOGccynJWncg"/><br/>反面<img name="9d5af7644e73ea851121c8fa49df18c1.jpg" alt="图片展示了一台空间光学读写台的屏幕部分。屏幕表面覆盖着一层透明塑料膜，膜上有明显的褶皱和气泡，部分区域塑料膜与屏幕边缘有缝隙。屏幕下方有黑色的底座，底座上放置着一些工具和 addCriterion图片与文档中配件需求清单内容相关，图片展示了空间光学读写台屏幕部分，表面覆盖塑料膜，可能用于保护屏幕在运输或安装过程中的安全。" crop="[0.000000,0.117100,1.000000,0.855500]" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=OGI3NDA5ZDcyZmZiZTFmNTlmZTg3MDI3YjMzM2Y2MzBfZDk1NDQ5NGZiMjY5ODFhZDVlZWU2MjExNjVjNzRiMzlfSUQ6NzU5MjQ1NDQzNjU1MTg3MTQ1MF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="0.100078" src="Yyvobs6tYoUYkBxrOFqc4fsKnNc"/></td><td rowspan="3"><ol><li seq="1">尽量贴合，不要有气泡</li><li>每个保护膜一侧边角都需要有类似图片中的易撕贴，易于用户撕开</li></ol><img name="11268e8f3c10336953980df4602d2483.jpg" alt="图片展示的是空间光学读写台的内部结构。画面中可见黑色的读写台主体，其内部有透明塑料袋包裹的电子元件，元件上有密集的金色点状金属。读写台边缘有红色笔帽的笔插在其中。该图片与文档中配件需求清单相关，直观呈现了读写台内部结构，为了解其配件需求提供参考。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NzMzZGI1YTZlNGZiZjZkYjQ3NmFjY2NkYmUyM2E5NTRfY2QyMzAzNjhmOWNiYzY0ZTU4OWE1NTNjNzI1MWMwNjhfSUQ6NzU5MjQ0OTExMTAwNjM1MDI2Nl8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="1.000000" src="LDUPbbyeEo7nPKxcnSoc8EdfnIb"/></td><td><grid><column width-ratio="0.500000"><img name="filename.png" alt="图片展示的是空间光学读写台的实物。画面中，一台显示器上显示着一位穿黑色上衣的男子，他正坐在桌前，背景有植物和墙上的标识。显示器下方有“Toshiba”标志。显示器周围摆放着一些物品，如纸张、塑料袋等。该图片与文档中配件需求部分相关，直观呈现了空间光学读写台的外观及部分配件情况。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=YjI2Y2ZkMjgwYTU5MTdmNDgzMmE5NzgyMzE5M2ZmNjdfODRjZDY3MGNmYzg3MGE4OTlhOTBhODgxNGJhZTFjMmNfSUQ6NzU5MjExNDE0MzA5MzIzMDc4M18xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/png" scale="0.059789" src="WzCRbCBLIo1vIwx1bWzcytGdnlb"/></column><column width-ratio="0.500000"><img name="filename.png" alt="图片展示的是空间光学读写台的内部结构。画面中可见一个黑色的设备，其内部有透明的塑料盖板，盖板下有金属部件。盖板上贴有“Wuhan”字样的标签。设备右侧有一个红色笔帽的笔。该图片与文档中配件需求清单相关，可能用于说明设备的内部构造或展示其中的配件情况。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=Yzg3NjUxYWQwODI3NzJjNmVkYmMxZGI2Y2I4NmNjMzJfZTE4MWUwODczM2E5ZmNlZDVmY2NkYzhiOGMzMGYzNjJfSUQ6NzU5MjExNDQzNjQ4MDM3MTk0MF8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/png" scale="0.060375" src="EFNybzictoTpK2x7M8SclmM0n4e"/></column></grid><br/>平面镜正面保护膜（位置示意如左图）<br/>平面镜背面保护膜（位置示意如右图）</td><td></td><td rowspan="3"></td></tr><tr><td><b>曲面镜保护膜</b></td><td>1<br/>单面</td><td><img name="4f7a7964d4e9f02e30c1aff8eea265fa.jpg" alt="图片展示的是空间光学读写台的电源线扎带。扎带为300g铜版纸、背胶材质，长150mm、宽10mm，颜色为 自动生成" crop="[0.000000,0.113200,1.000000,0.800900]" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NDJiZmRhOWEwZTUwZGZiOGVhYjhiODgyNmYwMjE4YjJfYjcwOTBhZDAyOGE2MmFlYzE0NzFjMGI0M2NhOGI2OTlfSUQ6NzU5MjQ1NjEyNjc0MzI4NDY2OF8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="0.114152" src="OrGTbJsPRoiwHwxWPwyc3F80n9f"/></td><td><img name="image.png" alt="图片展示的是空间光学读写台的内部结构。画面中可见一台设备，其内部有白色布料包裹的部件，布料上贴有标签，标签上有“请勿拆卸”等字样。设备的盖板部分为黑色，盖板边缘有红色标识。该图片与文档中配件需求清单相关，可能用于说明设备内部结构或配件安装位置，辅助理解新增配件需求。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MWNiZWYzNTFjNDlmZjBjZmRlYWM1ZDBmNmYzNzJjMzVfNGZjMWU1NGYwNGRkMTJlZjc3ZmY0ZGEzY2MwYjg1MzVfSUQ6NzU5MjExOTU5OTUwNTExNjM4OF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/png" scale="0.110617" src="IBbHbnyrNoxZwGxDzhxcE9AUn4g"/></td><td></td></tr><tr><td><b>2.79寸屏幕保护膜</b></td><td>1<br/>单面</td><td><img name="5218e2abe18df12708144057e54ce13d.jpg" alt="图片展示的是空间光学读写台的背面部分。画面中可见黑色的读写台主体，其上有三个圆形按钮，从左至右依次为带有太阳图案的按钮、带有音量符号的按钮、带有无线信号图案的按钮。此外，读写台底部还设有两个螺丝孔。该图片与文档中配件需求清单相关，用于直观呈现读写台背面的按钮及螺丝孔等细节，辅助理解其结构特征。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZTY5NWI4ZjYwZWY2ZjNkNGM0NmM5NTBjYWJjODdjYjZfNWQ4MmE5NDBhOWQ1M2M4ZmI4OWIzOTNmZGRmZjhmZWJfSUQ6NzU5MjQ1OTk0MDQzMTA3MjQ2OV8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="0.085580" src="MhH8b8GLsouxtLxi1focQ7Cin5g"/></td><td></td><td></td></tr><tr><td><b><del>易撕贴</del></b><br/><b><del>样式仅为示意，如供应商有成品，提供的外观样式、颜色有出入，请与产品确认</del></b></td><td>透明PET+光膜<img name="image.png" alt="图片展示了一款材料为透明PET+光膜（5丝）的产品。标注为18款，规格是30*25mm，高30mm，宽25mm。带有“OPEN由此开启”字样，透明印银色，侧边5mm部分带胶，其余部分不带胶，且具有超粘特性。右侧为产品实拍展示图。但文档上下文主要是202511/12定义变更及新增需求汇总中的配件需求清单，未提及此图片内容，图片与文档上下文无直接关联。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZDE4OWEwODRlZDU3NmFlNzc1MzQyZjczMTcxYmYyZDNfOTVjYmIyYjBkN2NhYzIzMDIxMTg5YTRmMjVlYWU5MzlfSUQ6NzU5MjQ4NDc5OTg3NzUxNjIxOV8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/png" scale="0.236203" src="KOfZbFIPwoub6kxV1XbcCuIDnNe"/></td><td><b>（TBD)</b><br/>待结构出详细图纸<br/>3个 -（用于曲面镜&amp;平面镜）-参考尺寸高3cm*宽2cm<br/>1个  -（用于2.79寸显示屏)-高2cm*宽1.5cm</td><td>透明<br/>文字丝印灰色</td><td>4（3+1）</td><td>位置同上</td><td>效果同上</td><td>同上</td><td></td><td></td></tr><tr><td>3.1寸屏幕保护膜</td><td></td><td></td><td></td><td></td><td></td><td></td><td>同上 类似</td><td></td><td></td></tr><tr><td rowspan="2">螺丝刀</td><td></td><td></td><td></td><td></td><td></td><td></td><td><grid><column width-ratio="0.500000"><img name="img_v3_02t9_c46830c2-d269-4374-ac14-dee9dd5fbe3g.jpg" alt="图片展示的是淘宝平台一款六角螺丝刀的页面。页面显示该螺丝刀规格为1.5六角8.5cm*85和2.0六角8.5cm*8，产品重量分别为16g和24g。页面下方有“加采购车”和“立即下单”按钮，还标注了商品回购率50%、店铺回头率47%、店铺好评率99.3%等信息。该图片与文档中配件需求清单上下文相关，可能是用于说明空间光学读写台所需配件之一的六角螺丝刀的参考示例。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=YmQ0YzAxYmI0ZmNmMzQyZTAzODk2NTVjNmZkODhkYWNfMTEzYjhiMTI5ODUyMmRkOWQ5ZDg5M2E1ZDRlODBhNTlfSUQ6NzU4NzYxMzM3MjQxODc3MTkwMF8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="0.675926" src="J065bFQGuoarDaxijYscRV2MnTc"/></column><column width-ratio="0.500000"><img name="img_v3_02t9_6df93cf8-8c5a-4129-9fae-245d779b7e6g.jpg" alt="图片展示的是2*85mm（T6）黑色柄的T6梅花螺丝刀L型T6梅花扳手，为行家选品。其规格为长85mm、宽3.2mm、厚0.8mm，总长85.5mm，材质为黑色柄。图片中还标注了该产品为防盗带孔扳手T型T6梅花螺丝刀，有50支起批，店铺回头率53.2%，店铺好评率97.3%，承诺4天发货，广东惠州发货，运费8元起，支持退货包运费、晚发必赔、破损包赔，先采后付享3,100元额度，大促爆发提额700元，还有分销代发服务。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MGFlMjI1ZGIxYjk5MTk5YTM4ODdhMWQ3YjQyOWU3ZTlfZjNhMzdiMTIyODdjMDIyZGQ2ZDBiNzZmMmRmMTBmY2ZfSUQ6NzU4NzYxMzQ3MDQ2NDU5MzExNV8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="0.675926" src="L7cgbiXiyo6kt2xknEqcoTZyn4g"/></column></grid><grid><column width-ratio="0.500000"><img name="img_v3_02t9_24870268-6526-4d46-a5bb-cb2cdf9683dg.jpg" alt="图片展示的是一个淘宝商品页面，商品为3*100mm（T8无孔）黑色T8梅花手柄螺丝批。页面显示该商品已售10万+，有多种价格和起批量选项，如0.48元50个起批、0.45元2000 - 4999个等。页面还显示店铺回购率53.2%、好评率97.3%，并有预计发货时间、运费、退货包运费等信息。页面底部有“加采购车”和“立即下单”按钮。该图片与文档中配件需求清单中新增的电源线扎带相关，可能用于说明扎带的外观样式。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MDljNDVmNzBlZmYxOGE1MjUwNmY2NmIyZGVhZTM2MjZfMDYyYWE3YWFiNjkyNDU3OWIzZWY2NDQ0ZmJkODBhYTVfSUQ6NzU4NzYxMzY2MTc5MTg5ODU5Ml8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="0.675926" src="NtNkbfmzXo4Mlyxva5rcQwPnngd"/></column><column width-ratio="0.500000"><img name="img_v3_02t9_24870268-6526-4d46-a5bb-cb2cdf9683dg.jpg" alt="图片展示的是一款螺丝刀，手柄为黑色，金属杆细长。图片下方是该螺丝刀在1688平台的商品信息，显示其规格有“3*100mm(T8无孔)黑色”等，价格根据购买数量不同有所差异，最低0.42元起，广东惠州发货，还列出了商品复购率、店铺回头率等数据。但文档内容是关于空间光学读写台的配件需求清单，主要提及外包装贴纸和电源线扎带等，未提及螺丝刀，图片与文档上下文无直接关联。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NTdkNzcwMjgzZDlkOWFjMzc5YjhkMWYyNWU2MzQ4MjBfN2VlNGQ2NGMxODVlZjFlNTE3NzA4ZmU1ZWI5M2U5ZmJfSUQ6NzU4NzYxMzc0NzM0NzUwODQxNF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="0.675926" src="O9PAbljlAonLzox78H7c9Z0Ln1d"/></column></grid></td><td>【T6梅花螺丝刀 L型T6梅花扳手 T6防盗带孔扳手 T型T6梅花螺丝刀】复制￥CwW2Ld100DQad￥，打开【手机阿里】或【支付宝-点首页进行搜索】查看：<a href="https://qr.1688.com/s/O3Q8lUvY">https://qr.1688.com/s/O3Q8lUvY</a> CZ2026</td><td><b>Pro版本已选型</b><br/>Max\Ultra版本可能优化更新</td></tr><tr><td><del>型号M3</del><br/><del>基于快装螺丝型号选配（可询下螺丝厂家是否可推荐对应螺丝刀）</del></td><td></td><td></td><td></td><td></td><td></td><td><img name="微信图片_20251114113745_86_41.jpg" alt="图片展示了一个装在透明塑料袋中的配件，袋内有一个金属材质的三角形物件，旁边还有几个黑色小部件。塑料袋封口处有红色线条。文档上下文为空间光学读写台202511/12定义变更及新增需求汇总中的配件需求清单，但图片内容未在上述清单中提及，暂不明确此配件与清单中配件的关系。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=YTkwY2VhOWNlZThiZmVjZmJlYTdiNzNmZjJkODBiZDZfODZlODA0NDI3ODVkYWYzZWI5Y2VmNDVlOGZiMzM1OThfSUQ6NzU3NjUyNDM5ODk1NTIzNjUzMl8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="1.000000" src="Wp8bb4ENkoDTEgxpTTucsiv0njc"/></td><td>https://e.tb.cn/h.SHbg0A4f9c2a0Ub?tk=Nua3fjCFTrO </td><td></td></tr><tr><td>快装用螺丝</td><td>型号M3<br/>外观 黑色CD纹（与之前选定的螺丝一样）</td><td></td><td></td><td></td><td></td><td></td><td><img name="img_v3_02sk_46818c78-1a83-4eb8-a912-a674916923fg.jpg" alt="图片展示了空间光学读写台的背面部分。画面中可见一个黑色的螺丝孔，旁边有一个黑色的凹槽，凹槽内有灰色的纹理。螺丝孔和凹槽位于设备的右上角位置。设备表面为黑色，有bject_id为“TicNote”，部分文字被遮挡。该图片与文档中配件需求清单相关，可能用于说明设备的外观特征或配件安装位置。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MWNiYmFjYzBhMjBkZjM0ZjZmNDY4OGQ3ZTY1M2ExNzJfNmM0YThiNGQ5ZjIxNTAzMGJjNDMxZjA3MWQwYjRhYjZfSUQ6NzU3OTgzNzYzNjc0ODk4NzM1N18xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="1.000000" src="IYpebq2c5oiOHsxcAHKc0U5BnNc"/></td><td></td><td>已选型<br/>Max\Ultra版本可能优化更新</td></tr><tr><td rowspan="2">平面镜擦拭巾</td><td><del>175×145</del></td><td></td><td></td><td></td><td></td><td></td><td></td><td>https://e.tb.cn/h.SHKTaC9s3t6hFmM?tk=5B4WfjCwp7D </td><td></td></tr><tr><td><b>12.24更新</b><br/>单片装；浅灰色；不要logo；加个尺寸：20*20mm或25*25mm都行</td><td></td><td>灰色</td><td></td><td></td><td></td><td><img name="微信图片_20251114113739_84_41.jpg" alt="图片展示的是一张白色的外包装贴纸，贴纸呈长方形，表面有几道折痕。它放置在浅色的平面上，边缘有圆角处理。文档内容为空间光学读写台2025年11/12月定义变更及新增需求汇总中的配件需求清单，其中提到2026年12月25日新增了外包装贴纸，材质是铜板不干胶，尺寸为长90mm、宽40mm，单机数量为1，图片中的贴纸与文档中该新增配件信息相对应，直观呈现了其外观。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MmIxNGVjMzVjNGE0ZmM5NTg0YjllN2E5YTMxMjVjZjVfNDFiN2EyNGU1ZDkxYWYxYjgxMzJmMWI4ZmY2OGMwZjBfSUQ6NzU3NjUyNDM5NzkzNTM2NTMwMF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="1.000000" src="FyHRbhgqBoGcl3xqbWZcV5wdnmf"/></td><td>【淘宝】7天无理由退货 <a href="https://e.tb.cn/h.7UOIThUhIxpsApB?tk=blWFfCMNOnM">https://e.tb.cn/h.7UOIThUhIxpsApB?tk=blWFfCMNOnM</a> CZ005 「麂皮绒镜布大块眼镜专用清洁擦拭布高档纯棉加厚清洁布柔软眼镜布」<br/>点击链接直接打开 或者 淘宝搜索直接打开<br/>【淘宝】大促价保 <a href="https://e.tb.cn/h.74DMWwExtEjcByL?tk=uOVofCMYUKB">https://e.tb.cn/h.74DMWwExtEjcByL?tk=uOVofCMYUKB</a> CZ321 「麂皮绒眼镜布三色大尺寸高档专业清洁布不伤镜片屏幕擦镜布防雾布」<br/>点击链接直接打开 或者 淘宝搜索直接打开</td><td>已选型<br/>Max\Ultra版本可能优化更新</td></tr><tr><td>书写垫板</td><td>450×300×厚度TBDmm</td><td></td><td>灰色</td><td></td><td></td><td></td><td><img name="微信图片_20251114113742_85_41.jpg" alt="图片展示的是用于空间光学读写台的切割垫。其为黑色，表面有网格线和几何图形标识，边缘有“DELL 得力”字样。切割垫放置在白色桌面上，桌下有黑色椅子。该切割垫是配件需求清单中新增的物品，用于读写台的组装或相关操作，与文档中配件需求清单的内容相关，是新增配件之一。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=N2RjYjM0NzI3OGMyMTQ5NDI4MzM5Y2JjNjVhOWViMGVfMDkxODUyMjdiOTdiMWY3MGRhNjYzOGMyNGUwYjI1NTFfSUQ6NzU3NjUyNDM5NjU2ODM0OTY1Nl8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="1.000000" src="QPCtbWlYqojluYxSiKocmQOcndf"/></td><td>https://e.tb.cn/h.SHj6AzLMak4wv24?tk=ZISBfjCC9dw </td><td>雾面，可丝印，<b>丝印内容TBD</b><br/>需求补充详见画板<br/><cite doc-id="SY9XwB3PFhwDwFbyAGUcCpcsn8f" type="doc"></cite></td></tr><tr><td>20251209</td><td>保护膜（贴纸）TBD</td><td>适配底座底板尺寸/13.3寸护眼屏壳体背面<br/>（TBD）</td><td></td><td>银白/深空灰/黑色（TBD）</td><td></td><td></td><td></td><td></td><td><a href="https://detail.tmall.com/item.htm?app=macos_safari&amp;bxsign=scdN5UyrVxDQhqyXB59WcOv5ebBVe4rGIagzshqIJn1NqnlfL-NRUt7BvJJS2sbxgr6YkmA4BCIza6YtRRKuFd6vYLNKmnoQQ5TQJMGienQC4D1u-ZbvnjaLfOBGqHSf0Ki&amp;cpp=1&amp;id=611060514130&amp;price=48&amp;shareUniqueId=34313782073&amp;share_crt_v=1&amp;shareurl=true&amp;short_name=h.7Y4biF3XCGmw6xi&amp;sourceType=item&amp;sp_tk=Ym5BQ2ZzZ1hPWG4%3D&amp;spm=a2159r.13376460.0.0&amp;suid=B1E35B3C-2361-4619-BBCA-6B10DB527B03&amp;tbSocialPopKey=shareItem&amp;tk=bnACfsgXOXn&amp;un=8d2532a3dd42987d4b3a4c4170b47de1&amp;un_site=0&amp;ut_sk=1.ZjNvkV%2BtLW4DACfRSFC6DJ95_21380790_1765263198403.Copy.1&amp;wxsign=tbwtp586LClTQEE5RtZE_xL5ZGwfyWhSyByI-Bg7ljYibhcTzhcxN8g2JdVDnEmfxzfo5JTK3NkBbD8tvenHlRi2HGYF1FqOrEuJ4UoidQKuGnWH89yr5rjO1cN58_wDttN">detail.tmall.com</a></td><td>防止底座面板与屏幕后壳体摩擦掉漆</td></tr><tr><td>20251225</td><td>产品铭牌</td><td>亚银不干胶<br/>（已实际</td><td>长50mm、宽25mm</td><td>亚银</td><td></td><td><img name="image.png" alt="图片为空间光学读写台的外包装尺寸图。图中显示外包装为正方形，边长30.00mm，顶部有一个直径50.00mm的圆孔，底部有一个10.00mm的圆孔。该图与文档中配件需求清单中新增的“外包装贴纸”相关，用于明确外包装的尺寸，方便后续制作和使用。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ODYyZDYzMzg3N2JhMTFjZDU2ZWRmOGY4MzFkNGUwYThfYTdiZGEwMWI3OTQ5MTQzMmU2YTE3OTMyYWQ3M2IyMGJfSUQ6NzU5MjUzODUzMzU4OTEyNjA5N18xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/png" scale="1.000000" src="T4zTb7aQ2oadxTxP0qtccgYunDd"/></td><td><img name="511c2b75c7b824186cfd8bbd8ff83b0b.jpg" alt="图片展示的是空间光学读写台的背面。画面中可见一个黑色的圆柱形支架，支架底部有四个黑色螺丝孔。支架下方是白色底座，底座上部有三个黑色小孔。底座表面有明显的使用痕迹，如划痕和污渍。底座下方还有一张白色标签纸，上面有黑色文字和条形码。该图片与文档中配件需求清单相关，直观呈现了读写台的底座及支架部分。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MzUwMDA1ZjBjNWYxOGRhOTEwOTgyZmJhOTYwYTBhZjBfODljMWFlMDlmY2UyNzEyZDkwNTNlZTRjYzRlZDM2N2JfSUQ6NzU5MjUzODU2MzY4MDgzMjQ1N18xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="0.086166" src="En0Sb3kZNovurjxDdNvcEnOYnYf"/><img name="e6a83df25b896763177859e8cf5abd52.jpg" alt="图片展示的是空间光学读写台的底座部分。底座为黑色，表面有多个孔位，其中两个孔位被白色塑料片覆盖。底座下方贴有一张白色标签，标签上有黑色文字，标注了产品型号为Optiarc Pro，以及“产品为一次性使用产品，使用后请勿拆卸，如需维修，请联系售后”等内容。该图片与文档中配件需求清单相关，直观呈现了底座的外观及标签信息。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NGViY2Q3ZDhmMTI1MWQ2ZTc3OTYyMGYwMDQ5YWIxZmFfOTc3ODIyNWFhZDUwYzhlMTEzM2Y2ZjY3Njg1M2NkYjRfSUQ6NzU5MjUzODU4NDc4ODQwNTQzN18xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="0.110242" src="CJ0tbEpUkonZ9XxB7CHcbCITnRh"/></td><td><grid><column width-ratio="0.468266"><img name="image.png" alt="图片展示的是笔记本电脑的A addCriterion()" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=OTYyMzY3YWM2MTM0ZjRjNGUxMGQ5ZTg4YmQyMGRhYWJfNTY1N2MyNmEwMWRiMmYyZTE5Yjk2NjZkMzdlODdmNWFfSUQ6NzU4Nzc0ODQ1NDYzODYxOTYxNl8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/png" scale="0.416667" src="LRfYbIAUnoMRpexcmXhcHn8Sn7c"/></column><column width-ratio="0.531734"><img name="img_v3_02ta_10f1b30c-b64c-449a-b0c8-6c2c60e212dg.jpg" alt="图片问号处图片展示了耐德佳DOT读写台Pro的外包装贴纸。贴纸上标明产品名称为DOT读写台Pro，型号为DOT -型号为TM3.0，输入为12V, 3A，制造商及制造地址均为江西德成光电技术有限公司，地址在江西省上饶经济技术开发区兴业大道21号A栋。还印有SN码及二维码，贴纸右上角有“警告”标识词，提示为防止电击之危险，请勿任意打开后盖。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=OWM0ODA4NzdiYTMxYzFjZmNiZmMyNjU3NjBjNWYyYzZfYmU1N2JiZGVlNmVkYTRmMWM0ODQ5MGE1Yzk0ZDcwMzFfSUQ6NzU4Nzc0ODU4NTY2MDQ2ODQ0MV8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="0.181052" src="WhSdbMQpaoIZEDxSUmScG9Z2nAg"/></column></grid><grid><column width-ratio="0.500000"><img name="img_v3_02ta_a047fa29-4cda-450f-bddb-3a0a5a56ddfg.jpg" alt="图片展示的是京东方健康全景读写台的背面标识。标识上标注了产品名称为京东方健康全景读写台，型号为BOERWD - 4030F，尺寸约为420*520*86mm，销售地区为中国大陆地区，输入电压为20V，输入电流3.25A，执行标准为Q / BM YW - 0003 - 2025。还显示了制造商信息，包括公司名称、地址等 4006 - 999 - 130等。右侧有“RoHS”标识、二维码及合格证信息。该图片与文档中配件需求清单上下文相关，可辅助了解产品信息。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=OWQ3ZjA5NWI2Y2ZjNzllMzJjZTljMGZmZjY0YzgxMDhfYTc1NDZhMzk3MGE5ZDg1N2U3M2RhZTljMmZlMzEyNTRfSUQ6NzU4Nzc0ODU2MTg3NDgzMjM0Nl8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="0.181052" src="XzF7b5eimopGt0xO7IgcmcQHnAe"/></column><column width-ratio="0.500000"><img name="img_v3_02ta_c9f6c56b-3985-4279-a792-d2e1cb121dcg.jpg" alt="图片展示的是安目佳DOT读写台的产品标签。标签上显示产品名称为DOT读写台，型号是IUT - TM1.0，输入为12V  3A，制造商是江西德成光电技术有限公司，制造地址位于江西省上饶经济技术开发区兴业大道21号A栋，SN码为AMJ25061258D。标签右上角有“警告”标识，提示为防止电击危险请勿擅自开启后盖。此标签图片与文档中配件需求清单内容无直接关联。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=OWU3ZTc5YTIyMGVjYTM0MmY0Y2ExMTNjZmFiOWVjMTlfZjQ4ZTQ4MDdlM2E0MGU1YzBkM2FmNGVjZTc3NmNlMjlfSUQ6NzU4Nzc0ODYxMDAyMDgzODM2OF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/jpeg" scale="0.181052" src="VuDmbExD9o1K7oxAKtZcP3EZnmf"/></column></grid></td><td>淘宝】假一赔四 https://e.tb.cn/h.7RVYgFyIPFkiksK?tk=CcjGU1Ewxhp CZ007 「油胶亚银不干胶标签纸100*20 30 40 50 60 70 80 90 120 150条码打印贴纸防水油撕不烂强粘电器设备定制印刷」</td><td>参考苹果产品铭牌，与竞品产品铭牌<br/>材质  PVC  PET 覆哑膜  <br/>铝制铭牌  拉丝、磨砂  金属感<img name="image.png" alt="图片介绍了PVC和PET标签的特性。PVC具有高耐寒性、色彩鲜艳、易于印刷等特点，适用于户外广告和标识标牌领域，但回收难度大、环保性相对较差。PET标签有强韧、耐腐蚀、良好耐热性，高透明度和光泽，常用于化妆品、食品及饮料包装，不会对产品产生化学反应，保证商品安全，回收容易，透明度好，对环保有积极意义。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MGUxYjNkMTc5MjQ4MDNkNDYxNjlhMTQxZTk3MDI5ZDVfNjlkZTVjYzgxNDZhYzlhYTdlZWQ1NmM4NTY5ZjAwYjdfSUQ6NzU4Nzk3Njg1MzQ3MjQxNDkxNF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/png" scale="0.181994" src="QKi8bJhN2op5woxnYhdcJS4fnih"/></td></tr><tr><td>20260114</td><td>产品铭牌（更新）</td><td>亚银不干胶<br/>（已实际</td><td>长60mm、宽30mm</td><td>亚银</td><td></td><td></td><td></td><td></td><td></td><td>受工厂打印机设备精度限制，做了调整</td></tr><tr><td>20261225</td><td>外包装贴纸</td><td>铜板不干胶</td><td>长90mm、宽40mm</td><td>白色</td><td>1</td><td><img name="image.png" alt="图片展示的是 自动生成" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=YTA0MDczN2Y4NjllMmQzOGQzZjU2ZTZmYzgzYTZjNDlfNzE1MTMxMjUyY2JjOTg3NTZhM2Y1NTIzZjkyZDQwMDlfSUQ6NzU5MjgwMjY0OTU1MzIxMDU4OF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/png" scale="1.000000" src="LBqTbfLyMod0SVxmgYacNtvjnzg"/></td><td></td><td></td><td>【淘宝】假一赔四 https://e.tb.cn/h.7RqTWdgmApjXlHG?tk=emNBU1EtK1x HU071 「五防热敏标签纸可移除防水撕不烂合成纸</td><td></td></tr><tr><td>20260115</td><td>电源线扎带</td><td>300g铜版纸、背胶</td><td>长150mm】宽10mm</td><td>黑色</td><td>1</td><td><img name="ebdccfd1e82427b09d6d0cc5d6176f86.jpg" alt="图片展示了2026年1月15日新增的电源线扎带实物。电源线扎带采用300g铜版纸、背胶材质，颜色为黑色，长150mm、宽10mm，单机数量为1个。图中可见黑色的电源线被白色的扎带整齐捆扎，扎带固定在电源线上，旁边是黑色的电源适配器。这张图片对应文档配件需求清单中电源线扎带的实物位置说明，直观呈现了该配件的实际使用状态。" crop="[0.000000,0.101500,1.000000,0.777400]" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=M2VhNWJjOTI1ODk0ZDUwMzhjYzdiYjk2ZjVhOTY1NTRfODNhNDg5YmVjYzQwZDg4MDBkYWZlZjQ5MzMzNmNlYzFfSUQ6NzYwMjUxODg0MzEzODkxOTYxM18xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/jpeg" scale="0.150117" src="E1vtb9EwFohvbOx7z9jcQy6Mnpd"/></td><td></td><td></td><td></td><td></td></tr></tbody></table></synced-source>

### 前壳体翻盖角度变更：

- **原始需求：**手动翻转至105度，且保持在105度位置使用
- **变更需求：**手动翻转至**115度**，且保持在115度位置使用

### 按键交互详细定义V1.2-20260127（内部资源开发）

变更记录：

| 日期 | 变更记录 | 版本 |
|-|-|-|
| 20251215 | Mvp0.2版本增加后，变更按键定义 | 按键交互详细定义V1.1-20251215 |
| 20260127 | 13.3寸屏供电后三条LED灯带开启，控制逻辑变更 | 按键交互详细定义V1.2-20260127 |

<synced_reference src-block-id="FwHxdUM97sfdGXbvhFLcrovWnFc" src-token="ON48dqo5Ao7dX1xS0zGc3igtnhe"></synced_reference>

<synced_reference src-block-id="YNjXdozM7spWd8bLHj7cHQEUnEc" src-token="ON48dqo5Ao7dX1xS0zGc3igtnhe"></synced_reference>

<synced_reference src-block-id="EIYsdXjVqszdk9b745Ic3xklnX7" src-token="ON48dqo5Ao7dX1xS0zGc3igtnhe"></synced_reference>

<cite doc-id="Om1owDyg1iOZNxkka5qcn1HynJg" file-type="wiki" title="Pro版 积分功能验证MVP_0.2_20251212" type="doc"></cite>

### Pro（S3平台）-2.79寸显示屏交互义-20251217（内部资源开发）

<synced-source><readonly-block href="https://www.figma.com/embed?embed_host=share&amp;url=https://www.figma.com/design/e8c9PryOvOBPlghATVEQZl/%E5%B0%8F%E6%98%BE%E7%A4%BA%E5%B1%8Fui_V0.3_%E5%BC%80%E5%8F%91_20251217?node-id=1310-415" type="iframe"></readonly-block><p><b>V1.0小屏幕显示</b></p></synced-source>

<synced-source><readonly-block href="https://www.figma.com/embed?embed_host=share&amp;url=https://www.figma.com/design/e8c9PryOvOBPlghATVEQZl/%E5%B0%8F%E6%98%BE%E7%A4%BA%E5%B1%8Fui_V0.3_%E5%BC%80%E5%8F%91_20251217?node-id=1318-1000" type="iframe"></readonly-block><p><b>V1.1小屏幕显示</b></p></synced-source>

#### 20251024按键显示屏交互待优化事项

<table><colgroup><col/><col/><col/><col/><col/></colgroup><tbody><tr><td>事件</td><td>用户动作</td><td>优化前系统动作</td><td>（预期）优化后系统动作</td><td>优化后系统动作描述</td></tr><tr><td></td><td></td><td></td><td></td><td></td></tr><tr><td>自动熄灭与唤醒</td><td>打开玻璃盖板</td><td>打开玻璃盖板前2.79寸显示屏亮起</td><td>打开玻璃盖板后2.79寸显示屏亮起</td><td>通过霍尔元件感应到打开玻璃盖板后，屏幕自动亮起</td></tr><tr><td rowspan="2" vertical-align="middle">连接手机</td><td>连接设备WiFi</td><td>无显示</td><td><img name="image.png" alt="图片显示的是AI瞳Ultra设备在等待配网时的界面。背景为黑色，上方大字显示“等待配网”，下方文字提示“请使用手机连接设备WiFi进行配网”，并具体给出WiFi名称为“AI瞳Ultra-XXXX”，密码为“1234678”。该图片与文档中“20251024按键显示屏交互待优化事项”相关，可能是在介绍设备配网时的界面样式及配网信息展示情况。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MGMzOGJiNGU0M2Y0ZTA5ZDU3ZGM5ZTUwMWNmMzIzMjFfODQ1YjA4ZTZmMDA0NmE1NjA2ZDQwYzIyMzdmMGJiNTlfSUQ6NzU5MTc2NjkyNjE4ODg0MjE3NF8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/png" scale="1.000000" src="WNqtbQhwxo1OyNxOwPFcYRK2nGg"/><br/>屏幕提示WiFi名称</td><td>何时进入等待配网状态：<ol><li seq="1">产品首次开机</li><li>长按10秒重置键，重置设备后</li></ol></td></tr><tr><td>完成配网</td><td>无显示</td><td><img name="image.png" alt="图片展示的是空间光学读写台在20251217版本中配网成功界面。画面背景为黑色，中央是一个橙色圆圈，内有白色对勾标识，下方文字为“配网成功”。该图片与文档中“2025 addCriterion20251217版本”内容相关，可能是该版本中设备配网成功后的提示界面，用于告知用户配网操作已完成。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=N2YwYWM5ZDUxNmZmNzEzMWEwZWViNTcyM2Y1YzBjOTZfOGQ0NzkxMDVmODgzNzBlNGFmOThlZTJjMmRiMmJkNTNfSUQ6NzU5MTc2NjkyNjQ1MzE4MTY2Nl8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/png" scale="1.000000" src="PR5LbBX1xokAA5xOChZcBotMnef"/><br/>屏幕提示配网成功</td><td>界面切换为【配网成功】界面，保持<b>2秒</b>后自动切换到【验证码显示】</td></tr><tr><td rowspan="2">使用过程中</td><td>正常使用</td><td><img name="image.png" alt="图片展示了空间光学读写台的部分参数信息。左侧显示像距为5m，亮度为低；中间是一个彩色光谱图，下方标注色温为常规；右侧显示使用时长为56分。图片未在文档上下文中明确提及，从内容看应是设备相关参数显示界面，可能与文档中产品交互优化等内容存在关联，用于展示设备当前的一些状态参数。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ODMwODdjZGFhYTIxZTYwYzNlMThhZTNmYjkyYjRjODlfNTZhYTk0ZDU2YThjMmMxNmRhNjgzZThhMThiY2Y5YWZfSUQ6NzU5MTc2NjkyNjkzMDk4Nzk5Ml8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/png" scale="1.000000" src="ZBeKbmgGiof5xSx6JnicsfNxnle"/><br/>无显示</td><td><img name="image.png" alt="图片展示的是空间光学读写台的显示屏界面。左侧显示“时长50分钟”；中间有“像距5m”和“亮度低”两个选项；右侧是色温调节图，上方有“色温”和“常规”选项。该界面与文档中“20251024按键显示屏交互待优化事项”相关，可能是显示屏交互优化前或优化后的示例界面，用于展示显示屏上可调节的参数及当前状态。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NGNlYmI3YjNlNDliNTI3YWQ3ZTVhMjgyMzQ1NzU1ZjNfNzc1YjEwMTBmYjY5MzM0MDk4ZTFiZjc3MDdjMDcxN2FfSUQ6NzU5MTc2NjkyNTgwNzM0MDQ4N18xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/png" scale="0.167821" src="Bv9MbFscUohVpax1FSpc1s46ngj"/><br/>屏幕显示WiFi信号强度</td><td>右上角事实显示WiFi信号强度（WiFi信号强度界面形式暂未确定）<img name="image.png" alt="图片展示了四种Wi-Fi信号强度图标。从左至右依次为灰色、红色、橙色、绿色，图标由三个弧线组成，中间有一个球体。其中，灰色图标信号最弱，绿色图标信号最强。该图片与文档中“20251024按键显示屏交互待优化事项”相关，可能用于说明Wi-Fi信号强度显示方式，辅助用户直观了解信号强度情况。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ODMwN2Q2ZmJjZDAwOGMwMjMwMWJiOGU4ZWNhMWNlMDVfNzgzZjkyZjZkZDg0MDgwYzEwN2RjNDUzNDRhODI3YjlfSUQ6NzU5MTc2NjkyODA3NTc3MDgxOV8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/png" scale="0.306418" src="XH0VbxuUOoif0rxrWhMcKdBEn9b"/><img name="image.png" alt="图片展示的是一个无线信号图标，由多个向外辐射的波纹组成，中间有一个黑色圆点。该图标位于文档中“20251024按键显示屏交互待优化事项”部分，上下文在讨论空间光学读写台的交互优化事项，包括长按亮度按键3s、语音唤醒、ai动画定义、聆听态、反馈态、air、pro重置按键、max、ultra语音按键等操作及系统动作。此图标可能用于辅助说明与无线信号相关的交互功能或状态。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=YTU3NGE3NTY0Y2I2N2U5ZjUzYTEyYTEzMjczNzAwOGVfNWRjN2EzYjM1NTg0ZTYzNzE5ODU1NmJjNDkzMDJiNTVfSUQ6NzU5MTc2NjkyODEyMTg1OTAzMl8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/png" scale="0.041830" src="U4IKbQMZmoMS4hxX2PJcIw2SnNh"/><img name="image.png" alt="图片展示的是一个蓝色的无线信号图标。图标由三条蓝色弧线组成，线条粗细不一，线条间有间隙，整体呈现出无线信号的视觉效果。该图标位于文档中“20251024按键显示屏交互待优化事项”部分，可能用于表示与无线信号相关的功能或状态，与文档中可能" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=YzdiMGI5NDhjMGQzM2I0ZGI5YmY1NTIwMDIyNjcxNzdfYjA5YWU5NTdkMjZmYmM5ZmQxY2Q5OTU5Y2JjNDg1MjJfSUQ6NzU5MTc2NjkyNTkyOTMxOTYyN18xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/png" scale="0.164948" src="ZupcbJBlnoEQpIx9bMFcvhVJnNh"/><img name="image.png" alt="图片展示了四个不同，分别对应不同尺寸的显示屏。从左至右依次为2.79寸、3.5寸、4.7寸、5.5寸。这些尺寸与文档中Pro（S3平台）2.79寸显示屏交互义的内容相关，可能用于说明不同尺寸显示屏的外观，与文档中关于显示屏交互义的讨论相呼应。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZmJiY2UxNmQ4MDU3NTgyMzE4ZTU1YWUxOWEwZWMyZTZfMzU5NmFhMzQxMDE1ZDI5Y2ZlYTg3ZTgwMTNkNmFhZGZfSUQ6NzU5MTc2NjkyNzc0ODY5NzA0M18xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/png" scale="0.050157" src="FU4ObEITwotB6Xxg8zHc52Ipnze"/></td></tr><tr><td>长按15s重置设备</td><td>显示等待连接状态，但无法与新设备连接（因手机端未解绑）</td><td>显示待连接状态并断开与手机的绑定</td><td></td></tr><tr><td></td><td>长按色温按键5s</td><td>使用过程中调出连接界面（不重置设备）（仅在未连接状态下触发）</td><td>跳转到连接手机界面，需要增加连接新手机界面？</td><td></td></tr><tr><td></td><td>长按亮度按键3s</td><td>关闭灯光，显示屏正常显示</td><td>关闭灯光，跳转到关闭灯光界面</td><td><img name="image.png" alt="图片展示了空间光学读写台的显示屏界面。界面上方显示“像距5m”，中间有屏幕亮度“无”、屏幕色温“--”的标识，下方是使用时长“56分”。该图片与文档中“20251024按键显示屏交互待优化事项”内容相关，可能是显示屏交互优化前的示例界面，用于说明显示屏当前显示信息情况，为后续交互优化提供参考。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NjZmY2U5NGZlY2U0MGU2OGExNTAzNTFkMGViY2JhMWVfNzc2Yjc3NjQ2NTZlZDI2MTk4ZTc5YTM4ZjdkYWQ1NDNfSUQ6NzU5MTc2NjkyODEzODc4MzkzM18xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/png" scale="1.000000" src="YCesbWeiYoTpx2xMlxEcs7ZYnac"/></td></tr><tr><td></td><td><del>语音唤醒</del></td><td></td><td><del>何时能够唤醒ai：1.关闭分光版</del><br/><del>2.关闭灯带</del><br/><del>3.关盖</del></td><td></td></tr><tr><td rowspan="3">ai动画定义</td><td>待机态</td><td></td><td>间隔3s播放，</td><td></td></tr><tr><td>聆听态</td><td></td><td>用户讲话过程中<br/>持续循环播放<br/>3.按下语音按键时</td><td></td></tr><tr><td>反馈态</td><td></td><td>1.听到小未唤醒词后<br/>2.回复时<br/><del>3.按下语音按键时</del><br/>持续循环播放</td><td></td></tr><tr><td>air、pro重置按键</td><td>长按10s重置设备</td><td>长按10s重置设备</td><td></td><td></td></tr><tr><td>max、ultra语音按键</td><td>短按唤醒ai，长按10s重置设备</td><td>短按唤醒ai，长按10s重置设备</td><td></td><td></td></tr></tbody></table>

### ~~<cite doc-id="XYfNwiYkOiGRx6kelNKc2RllnV7" file-type="wiki" title="P003-二期屏幕 Local Diming 方案 分区数量相关" type="doc"></cite>~~

### ~~13.3寸屏幕氛围灯可删除+曲面镜下方灯带开启（单独控制）功能~~

**需求变更：**13.3寸屏幕两侧氛围灯可考虑删除；

**前置条件：**13.3寸屏幕pogopin上电后，平面镜两侧灯带自动关闭，**曲面镜下方灯带保留开启功能，即可单独控制，**详见[定义变更&需求新增视图](https://futurus.feishu.cn/share/base/view/shrcngpiGwgAHChdxX1LpAiEhQg)

**备注：**因当前三条灯带由一根线控制，Pro版本因确保交付周期暂无法实现，此信息已上升Alex，并再次确认--Max/Ultra版本必须导入曲面镜下方灯带单独开启功能。原因：屏幕两侧氛围灯实物体验不佳，未达到预期效果，没必要浪费资源优化此功能，且有益于屏幕降本等；曲面镜下方灯带开启功能更为重要，更能达到“泛光”护眼的效果与产品优势。

**相关文档：**<cite doc-id="EqBzwS71JiG2UzkmdTccwlcInAh" file-type="wiki" title="【决策型】P003 二期屏幕散热方案决策 2025年12月31日" type="doc"></cite>

### <cite doc-id="OJX4wNQiei6K4RkO0TzcqE2Gnrh" file-type="wiki" title="PRO 版人在传感器PRD V1.1" type="doc"></cite>

## 产品T0&T1样机验收优化需求

### <cite doc-id="UmfcwaXMqiC57KkcU1ncyyLanZc" file-type="wiki" table-id="tbl1ZreRogVpHaHx" title="P003项目项目问题清单" type="doc" view-id="vew21L4kOn"></cite>

### <cite doc-id="XwGZbxCdOadOtOsK478ck8Xknvf" file-type="bitable" table-id="tbliHZCf9tJUPL5h" title="内测反馈收集表" type="doc" view-id="vew6TbeUXp"></cite>

### <cite doc-id="Q82Vw4uwTiEt6AkilYXc3KSGnSe" file-type="wiki" table-id="tbltyntuRev4IyhD" title="K1项目优化任务池" type="doc" view-id="vewvHFy55c"></cite>

## 产品外观需求

### **设备主体外观需求（含CMF及按键丝印）**

<whiteboard token="Zb6IwekHbhNiEGbUA6tc4BqtnIg"></whiteboard>

<whiteboard token="TImcw8Lygh4hVlboagBczyffnUk"></whiteboard>

### 光场护眼屏幕外观效果&尺寸&CMF

<synced-source><whiteboard token="T8tCwPRwIhpX0RbtEZLcRThenUc"></whiteboard></synced-source>

#### **宽边框方案V1.0-20251106**

<synced-source><whiteboard token="Hz7fwFSK5hCrIobiyjWc2cxinFc"></whiteboard></synced-source>

#### 镭雕文件

#### 窄边框方案V1.0-20251106

<synced-source><whiteboard token="ZwfVwSj1ThVnYqbkfTOcjnUpn1d"></whiteboard></synced-source>

## 按键交互定义

#### 按键功能介绍（已变更，见https://futurus.feishu.cn/sync/EIYsdXjVqszdk9b745Ic3xklnX7）

### ~~已更新-详见PRD文档中2.4.8 按键交互详细定义V1.1-20251215（内部资源开发）~~

<whiteboard token="FI75wagZjh2a85bdtV4cVggXnpf"></whiteboard>

### ~~按键交互详细定义V0.1-202509~~

### 已更新-详见PRD文档https://futurus.feishu.cn/sync/EIYsdXjVqszdk9b745Ic3xklnX7中2.4.8 按键交互详细定义V1.0-20251215（内部资源开发）

<table><colgroup><col/><col/><col/><col/><col/><col/><col/><col/><col/><col/></colgroup><tbody><tr><td colspan="2"><h3><b>版本</b></h3></td><td colspan="8"><h3>V0.1-202509</h3></td></tr><tr><td colspan="2" rowspan="2"> </td><td colspan="2">Futurus Air</td><td colspan="2">Futurus Pro</td><td colspan="2">Futurus Max</td><td colspan="2">Futurus Ultra</td></tr><tr><td>未接屏幕时（控制产品主体）</td><td>接屏幕后（接上屏幕后LED灯自动关闭，按键转为控制屏幕，小显示屏默认显示界面切换）</td><td>未接屏幕时（控制产品主体）</td><td>接屏幕后（接上屏幕后LED灯自动关闭，按键转为控制屏幕，小显示屏默认显示界面切换）</td><td>未接屏幕时（控制产品主体）</td><td>接屏幕后（接上屏幕后LED灯自动关闭，按键转为控制屏幕，小显示屏默认显示界面切换）</td><td>未接屏幕时（控制产品主体）</td><td>接屏幕后（接上屏幕后LED灯自动关闭，按键转为控制屏幕，小显示屏默认显示界面切换）</td></tr><tr><td rowspan="2">小显示屏默认显示</td><td>界面（交互示意图，非UI图，图片仅供示意）tbd</td><td><img alt="图片展示了产品的设置信息，左侧显示像距为5m，亮度为低；右侧显示色温模式为常规，并有色温光谱图示。结合上下文可知，该图片与产品的按键交互定义相关，可能是Futurus Ultra未接屏幕时或接屏幕后、Futurus Max接屏幕后的一种显示状态，其中短按可轮循调节色温，不同产品和连接状态下有不同的默认模式及色温选项，如绘画、常规、夜读或默认、中性、暖光等模式。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=YThmZTNiMGExZDA2MTViZDExZGMwYTAwMzMxMGI2NmNfMWFiYmUxN2U3MWRlMTc1ZWUxYTk4ZTMzODI0ZTRkMDZfSUQ6NzU0MDU1NzY1NTMwMTkxNDYyN18xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" scale="1.000000" src="GBzjbGlQgoiEfdxmRzWciOLinPb"/></td><td><img alt="图片展示的是Futurus Max接屏幕后（接上屏幕后LED灯自动关闭，按键转为控制屏幕，小显示屏默认显示界面切换）的界面。界面上方显示“像距5m”，下方有“屏幕亮度中低”选项。右侧是“屏幕色温”设置区域，当前色温为“默认”，右侧有色彩渐变图，从红到蓝依次对应不同色温。该图片与文档中关于Futurus Max接屏幕后按键交互定义的内容相关，直观呈现了屏幕接上后小显示屏的默认显示界面。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=YWRkNTg5ZjJkMDViOGUwNjBjMjU1MTAyNmYwOWFhZmFfOGEyY2U3ODk5NWVkODA1YjhjNzQ0NWM0NDE1ZmYzNmFfSUQ6NzU0MDU1NzY1NzIyODA2NjgzNV8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" scale="1.000000" src="YXhcb7Ml5oMJn2xfQhGcqq77ncd"/></td><td><img alt="图片展示了Futurus Max空间光学读写台的屏幕界面。界面上方显示“像距5m”，中间显示色温调节区域，色温曲线呈山峰状，当前处于“常规”模式，下方有“色温”标识。下方显示“亮度低”，右侧为“使用时长56分”，右侧有“使用时长”标识。该界面与文档中按键交互定义相关，呈现了屏幕接上后首次亮起时的默认模式界面信息。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZDZlMDM3MDY4NDQ1Y2E1N2U4OWY3OWIzNDQ1MTEyMjJfODFiMDIyY2UxM2RjY2NhN2ZlMzZhNTAxNjEwYzg5MWRfSUQ6NzU0MDU1NzY1NzAwODU4Njc3MV8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" scale="1.000000" src="GnXVbNbhqo2B3uxcrKPcji81nDe"/></td><td><img alt="图片展示了Futurus Max空间光学读写台的屏幕显示界面。界面上方显示像距为5m，屏幕亮度为低，屏幕色温为常规，使用时长为56分。屏幕色温部分以色温曲线图呈现，从蓝色到红色依次对应不同色温。该图片与文档中按键交互定义相关，直观呈现了接上屏幕后，小显示屏默认显示的界面切换情况，与文档中V0.1版本接上屏幕后按键转为控制屏幕，小显示屏默认显示界面切换的内容相呼应。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NzQ5MTU5MjQ0YTg0YWVmMzFmZTMxM2I1ZjhkNzkyMzBfMDFlYTRiYjYxZGI4MDk4ZDI3Mzk1OTNlMTI0MGI0ZjRfSUQ6NzU0MDU1NzY1NTgwMjA4NTM3OF8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" scale="1.000000" src="ItQab6lwAoRL4RxLybicG8rmnCc"/></td><td><img alt="图片展示了Futurus Max空间光学读写台的屏幕界面。界面上方显示“像”图标及“像距5m”，中间有“亮度低”提示，下方有“色温”图标及“常规 addCriterion感谢您的理解与配合。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MDE4NzY3MGUxM2QxYTdmYTRhNGUyOTk3ODJhNjZiNTFfZDc3MjM4ZDQ4NmY5YjZmM2U0ZGI0OTIyY2YzMWExMTlfSUQ6NzU0MDU1NzY1NzczMjcxMDQwMl8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="1.000000" src="X4iRbh2mboTK1XxJbUcczrQxntz"/></td><td><img alt="图片展示了Futurus Max" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NDgwYTc5M2NhYTczNTM4YjVlNjM0NWZlOGZkZWNiOTFfYTY4Yzc0MmFhZmU2ZWY0Yjg2NjM0YTRiYTkyOGRlYzZfSUQ6NzU0MDU1NzY1NzU3NTYyMDYxMF8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" scale="1.000000" src="O6G6blUYmo4r56xDsu7cyWlEnch"/></td><td><img alt="图片展示了Futurus Max空间光学读PRD V1.7.5 - 20260610中按键交互定义相关内容。画面中有四个模块，分别显示“像距5m”“亮度低”“色温常规”“使用时长56分”，每个模块配有相应的图标。该图片与文档中按键交互定义部分相关，直观呈现了按键交互中与屏幕显示相关的参数设置情况，帮助理解产品在不同参数下的显示状态。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MmNlYTkzN2JhMDFiNTE1YTgyMDRlMDQzYzM4ZWQ0ZGJfZjNmZDliZGI3MDUwYjBjZTJmZDNjZGRhNDg3ZjZhNDJfSUQ6NzU0MDU1NzY1NzAxMjY2NjM4N18xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="1.000000" src="BcusbUlvcoYV5hxKafOcmQ53nWd"/></td><td><img alt="图片展示了F003 - 空间光学读写台 - PRD V1.7.5 - 20260610中Futurus Ultra接上屏幕后的界面。界面上方显示像距为5m，屏幕亮度为低，屏幕色温为常规，使用时长为56分。屏幕色温部分以色温曲线图呈现，曲线从左至右依次为蓝色、绿色、黄色、橙色、红色，对应不同色温。该图片与文档中Futurus Ultra接上屏幕后按键转为控制屏幕，小显示屏默认显示界面切换的内容相关，直观呈现了屏幕接上后的显示状态。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=YTRlMDQwYmQxNWE3NTA0MGI4OTJjMzNlM2MyOWU0NThfMGE2OWFhOTdlNmExOWNlYThhNGJhYzkxOTgxZTc2NzVfSUQ6NzU0MDU1NzY1NTU2MTA0Mzk3MF8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" scale="1.000000" src="P3RobAOCMoJeB4xuHhAcFCp9nff"/></td></tr><tr><td>反馈信息</td><td>像距、LED灯的亮度、LED灯的色温</td><td>像距、屏幕的亮度、屏幕的色温</td><td>像距、LED灯的亮度、LED灯的色温、使用时长</td><td>像距、屏幕的亮度、屏幕的色温，使用时长</td><td>像距、LED灯的亮度、LED灯的色温、使用时长</td><td>像距、屏幕的亮度、屏幕的色温，使用时长</td><td>像距、LED灯的亮度、LED灯的色温、使用时长</td><td>像距、屏幕的亮度、屏幕的色温，使用时长</td></tr><tr><td rowspan="14">按键</td><td>按键布局</td><td colspan="2"><img alt="图片展示的是Futurus Max、Futurus Ultra产品按键交互定义中色温调节的图标。左侧图标为太阳图案，代表短按轮循调节外接屏幕色温；中间图标为温度计，代表短按轮循调节三种色温；右侧图标为旋转箭头，代表短按切换色温模式。这些图标与文档中按键交互定义中色温调节功能的描述对应，直观呈现了色温调节的操作方式。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZTc4NjhhMGIxY2E0NTBhMGExZDBiMjkzNjg4YzM0ODlfNTgwZDMyNzAzMzY2OWJkM2MzMmJhNDhjYTlhZmQ5YjBfSUQ6NzU0MDU1NzY1NTgwMjE1MDkxNF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="0.233333" src="UtahbF7CHoZJt7xVVfrcyM8InPe"/></td><td colspan="2"><img alt="图片展示了Futurus Max、Futurus Ultra两种型号的按键图标。左侧为Futurus Max，有太阳图案，代表短 addCriterion" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZDUxMjc2ZDVhOWE3YTBlNDg3OTVhYjAwYTQxY2ExODRfMzUxOWU2ZjI1NjExNjY3MmQ3NjIzNTJkNjdkMGU0YzZfSUQ6NzU0MDU1NzY1NzU3NTYwNDIyNl8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" scale="0.233333" src="GazebDyRvooGNhxI3iKcu8PvnCg"/></td><td colspan="2"><img alt="图片展示了Futurus Max、Futurus Ultra两种型号产品在未接屏幕时的按键图标。左侧为Futurus Max，中间是Futurus Ultra。Futurus Max的图标是一个太阳图案，Futurus Ultra的图标是一个温度计图案。这些图标对应文档中按键交互定义部分，用于直观呈现两种型号产品在未接屏幕时的色温调节按键标识，帮助用户识别和操作。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZjljYTQyODJiNWI5NTU4YjhjMWQ5N2I2ZDk1Nzk4N2RfOWRkZDBmZDhjNDRlNjFlZjI4OTgzZDBiYjRhZjM1NGJfSUQ6NzU0MDU1NzY1NDU1OTI0NDI4OV8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" scale="0.231624" src="Ska3b9Lrro3VzhxAGnGcykRonFe"/></td><td colspan="2"><img name="image.png" alt="图片展示了Futurus Max、Futurus Ultra两种型号读写台的按键图标。左侧为Futurus Max，有向上、向下、太阳、温度计、语音五个图标；右侧为Futurus Ultra，图标分别为向上、向下、太阳、温度计、语音。这些图标对应文档中按键交互定义中对两种型号按键功能的描述，直观呈现了按键的样式和可能的功能。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NjQ2ZDg1MTQ4YTVmM2ZiOTdiNTM0NzVhYzRiOTA2NWVfMWUzZjRjYzk0NWExZGJmNmYwMGEyMTc1ZDhlZjc0OWVfSUQ6NzU1Mjc1MjYxMjU1ODIyNTQxMF8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="image/png" scale="1.000000" src="NgylbHMvdo8R0kxI0FLcaUXHnGg"/></td></tr><tr><td rowspan="2">亮度键</td><td colspan="2"><img alt="图片展示的是Futurus Max产品按键交互定义中，短按轮循调节外接屏幕色温时的图标。图标为一个黑色圆环，圆环内有一个白色圆环，圆环外有八根白色线条向外辐射，线条末端呈尖状。该图标与文档中按键交互定义相关，对应短按轮循调节外接屏幕的三种色温操作，操作时屏幕接上后首次亮起时色温为默认模式。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=OGQ1YzQ3YTBmOWVmMTg5NWMwYTJmYTEzNGI4ZjI2ZGNfZmMzNTliNDBmODgxNGM4MDU2ZDk2ZDdhNjU5MjBlNzFfSUQ6NzU0MDU1NzY1NzA5MDAzMTYxOF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="0.340000" src="GG93bzIuOorOwcxEkrkcMENDnNh"/></td><td colspan="2"><img alt="图片展示的是FMax产品按键交互定义中，短按轮循调节色温时的图标。图标为一个黑色圆环，内有一个白色圆环，圆环周围有12个白色小点" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ODUzMzI0NmQwMGRhNmRmNjQ0NDBhMDc5Y2IwZjk3YjdfYmFjODU2YTZjY2YyNzI5NjM5ZTE0MmVmZDg2NzI2ZGZfSUQ6NzU0MDU1NzY1NjcyNjY4MzY3Nl8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="0.333333" src="HSscbTCOLonMU6xRcIvcm8uSnWd"/></td><td colspan="2"><img alt="图片是一个黑色圆形图标，中间是白色圆圈，周围有八条均匀分布的白色短线条，形似太阳。结合上下文，该图标可能与空间光学读写台的按键交互定义相关，可能代表调节色温的功能按键。文中提到Futurus Max、Futurus Ultra在接屏幕或未接屏幕时，短按可轮循调节不同的三种色温模式，如默认（5000K）、中性（4000K）、暖光（3500K）等，此图标或许是用于触发这些色温调节操作的视觉标识。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NTI3YzVjNzc1MzIxYWNiZTI5MzI2MDM4OTg4YzExZjVfOGIyMDNlZDg1MWJkODgzYmNlYjk2ZGZjMGQ3ODY0OWVfSUQ6NzU0MDU1NzY1MzY4NjE5MDA4MV8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" scale="0.333333" src="H30sbwE2Go2lf9xAph8cTUDWnQ9"/></td><td colspan="2"><img alt="图片展示的是Futurus Max产品按键交互定义中，短按轮循调节外接屏幕色温时的图标。图标为一个黑色圆环，圆环内有一个白色圆环，圆环外有八根白色线条向外辐射，线条末端呈尖状。该图标与文档中按键交互定义相关，对应短按轮循调节外接屏幕的三种色温操作，操作时屏幕接上后首次亮起时色温为默认模式。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=M2I2ZDI4NjAzM2IyMGIwMDFjMjg3ODVkYWRkZDM3MGNfMDVmZTg0MWI0YzVmNWM3M2UwMjNjMGFkYTNiODE2MThfSUQ6NzU0MDU1NzY1NzY3Mzk1NzM4MF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="0.333333" src="FFiubAZPFolxv6xfY6BcGWYVnHb"/></td></tr><tr><td>1、短按轮循调节LED灯的3种入眼亮度亮度：低（132nit）、中（145nit）、高（156nit）。<br/>2、产品首次开机为中。<br/>3、控制开启或关闭LED灯和小显示屏：a.关闭时短按可开启；b.开启时长按2s可关闭</td><td>1、短按轮循调节屏幕的3种亮度：低（150nit）、中（225nit）、高（300nit）。<br/>2、屏幕接上后首次亮起时亮度为中。<br/>3、控制屏幕的休眠与开启：a.休眠时短按可开启；b.开启时长按2s可休眠</td><td>1、短按轮循调节LED灯的3种入眼亮度亮度：低（132nit）、中（145nit）、高（156nit）。<br/>2、产品首次开机为中。<br/>3、控制开启或关闭LED灯和小显示屏：a.关闭时短按可开启；b.开启时长按2s可关闭</td><td>1、短按轮循调节屏幕的3种亮度：低（150nit）、中（225nit）、高（300nit）。<br/>2、屏幕接上后首次亮起时亮度为中。<br/>3、控制屏幕的休眠与开启：a.休眠时短按可开启；b.开启时长按2s可休眠</td><td>1、短按轮循调节LED灯的3种入眼亮度亮度：低（132nit）、中（145nit）、高（156nit）。<br/>2、产品首次开机为中。<br/>3、控制开启或关闭LED灯和小显示屏：a.关闭时短按可开启；b.开启时长按2s可关闭</td><td>1、短按轮循调节屏幕的3种亮度：低（150nit）、中（225nit）、高（300nit）。<br/>2、屏幕接上后首次亮起时亮度为中。<br/>3、控制屏幕的休眠与开启：a.休眠时短按可开启；b.开启时长按2s可休眠</td><td>1、短按轮循调节LED灯的3种入眼亮度亮度：低（132nit）、中（145nit）、高（156nit）。<br/>2、产品首次开机为中。<br/>3、控制开启或关闭LED灯和小显示屏：a.关闭时短按可开启；b.开启时长按2s可关闭</td><td>1、短按轮循调节屏幕的3种亮度：低（150nit）、中（225nit）、高（300nit）。<br/>2、屏幕接上后首次亮起时亮度为中。<br/>3、控制屏幕的休眠与开启：a.休眠时短按可开启；b.开启时长按2s可休眠</td></tr><tr><td rowspan="2">色温键</td><td colspan="2"><img alt="图片展示的是Futurus Max、Fut" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=M2IyZWQ2MjIyMmEzZDgxYTI1ZWEzYzEzYTcyZmI1YmVfZjBiYzkyZDExNzI0MDRiMGYxYzE0N2VkZTk0Y2JhYjFfSUQ6NzU0MDU1NzY1NzY3NDEwNDgzNl8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="0.340000" src="W8Vcbp2SeoYDzgxllY8clqw6nNd"/></td><td colspan="2"><img alt="图片展示的是Futurus Max、Futurus Ultra产品按键交互定义中色温调节按键的图标。图标为一个白色轮廓的温度计，背景为黑色圆形。该图标对应文档中按键交互定义部分，图片与上下文紧密相关，直观呈现了色温调节按键的外观样式，帮助用户在实际操作中快速识别该按键，辅助理解色温调节功能的操作" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZDAxNmJhYzJhOTBlZGQ5NGFmZjhhNGVlZWM1ZjMxY2JfNzVjNGJkZDI5NjdjN2UyYjk3NjIzOGQwZGRlODI1MzBfSUQ6NzU0MDU1NzY1NDk3NDY0NDI1Ml8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" scale="0.346667" src="Gk5FbXcVVoCirMxQs9Oc0HOJnle"/></td><td colspan="2"><img alt="图片展示的是Futurus Max、Futurus Ultra产品按键交互定义中色温调节按键的图标。图标为一个白色轮廓的温度计，背景为黑色圆形。该图标对应文档中按键交互定义部分，用于表示短按轮循调节色温的功能，适用于Futurus Max、Futurus Ultra产品，分别对应不同色温模式的调节，如Futurus Max短按轮循调节外接屏幕的三种色温，Futurus Ultra短按轮循调节三种色温。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZmNjYzllYmI0ZWRhYzA3ZmQ5NmM2YTdmMTEyNjNkZTZfM2JmMzU4ZTYxMDk5NWI5N2E4OWQ0ZDcyZTZjMjYxOThfSUQ6NzU0MDU1NzY1NjY1MDkwNzY3Nl8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="0.346667" src="EKO6bVWQAoyHIpxnbF7c6TdVnvd"/></td><td colspan="2"><img alt="图片展示的是Futurus Max、Futurus Ultra产品按键交互定义中色温调节按键的图标。图标为一个白色轮廓的温度计，背景为黑色圆形。该图标对应文档中按键交互定义部分，用于表示短按轮循调节色温的功能，适用于Futurus Max、Futurus Ultra产品，且在屏幕接上后首次亮起时色温为默认模式，或产品首次开机为常规模式。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NDZjYjkzMjQ2NTNiNTI0YTI0ODhmNzlkM2MyOTIzZmNfYWM1NDZmNDcwMmM3MThmODY0NGE2MGNhMDIzM2RjZDlfSUQ6NzU0MDU1NzY1NTQzNjM5NDQ5N18xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="0.340000" src="FqIRbaxvaoMi3lx1rvYck5uEnnf"/></td></tr><tr><td>1、短按轮循调节三种色温：绘画（5000K）、常规（4000K）、夜读（3500K）。<br/>2、产品首次开机为常规模式。</td><td>1、短按轮循调节外接屏幕的三种色温：默认（5000K）、中性（4000K）、暖光（3500K）。<br/>2、屏幕接上后首次亮起时色温为默认模式。</td><td>1、短按轮循调节三种色温：绘画（5000K）、常规（4000K）、夜读（3500K）。<br/>2、产品首次开机为常规模式。</td><td>1、短按轮循调节外接屏幕的三种色温：默认（5000K）、中性（4000K）、暖光（3500K）。<br/>2、屏幕接上后首次亮起时色温为默认模式。</td><td>1、短按轮循调节三种色温：绘画（5000K）、常规（4000K）、夜读（3500K）。<br/>2、产品首次开机为常规模式。</td><td>1、短按轮循调节外接屏幕的三种色温：默认（5000K）、中性（4000K）、暖光（3500K）。<br/>2、屏幕接上后首次亮起时色温为默认模式。</td><td>1、短按轮循调节三种色温：绘画（5000K）、常规（4000K）、夜读（3500K）。<br/>2、产品首次开机为常规模式。</td><td>1、短按轮循调节外接屏幕的三种色温：默认（5000K）、中性（4000K）、暖光（3500K）。<br/>2、屏幕接上后首次亮起时色温为默认模式。</td></tr><tr><td rowspan="2">重置键</td><td colspan="2"><img alt="图片 addCriterion图片展示的是Futurus Max产品按键交互定义中关于色 addCriterion图片展示的是Futurus Max产品按键交互定义中关于色温调节的图标。图标为一个黑色圆环，内有白色箭头逆时针旋转，中间有一个白色圆圈。该图标用于表示短按轮循调节外接屏幕的三种色温：默认（5000K）、中性（4000K）、暖光（3500K）。在产品接上屏幕后首次亮起 addCriterion图片展示的是Futurus Max产品按键交互定义中关于色温调节的图标。图标为一个黑色圆环，内有白色箭头逆时针旋转，中间有一个白色圆圈。该图标用于表示短按轮循调节外接屏幕的三种色温：默认（5000K）、中性（4000K）、暖光（3500K）。在产品接上屏幕后首次亮起时色温为默认模式。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MWFkNTliMjI5ZTQxOTQyMDRmYmU5ZGM4MmQ2M2E4ZTRfZjM3OTgwMTE4YTJjZWJhZDIyZGNlMDU0OGFlODdhZWJfSUQ6NzU0MDU1NzY1NTgzNzYwNTg5MV8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="0.346667" src="FAoubBzJwosm2VxQeTlcXTCEnng"/></td><td colspan="2"><img alt="图片空间光学读写台按键交互定义相关，展示了一个圆形图标，内部中是一个白色箭头逆时针环绕的圆圈。该图标对应文档中按键交互定义中“短按轮循调节色温”的操作标识，用于" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=M2Y1ZDllMWY2MmZmYmUwMmY3MDIwZTY1NTU1OTExMmFfYzk2NThkNjY4MzIwNDhmODJkYjcwYTViYzJiYzYwNTdfSUQ6NzU0MDU1NzY1NjUxNzg4NTk4MF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="0.360000" src="XP5Qbq3vdoydSdxgMemcb702nEc"/></td><td colspan="2" rowspan="2"></td><td colspan="2" rowspan="2"></td></tr><tr><td colspan="2">1、短按无反应<br/>2、长按10s重置设备，设备进入待连接状态</td><td colspan="2">1、短按无反应<br/>2、长按10s重置设备，设备进入待连接状态</td></tr><tr><td rowspan="3">智能语音</td><td colspan="2" rowspan="3"></td><td colspan="2" rowspan="3"></td><td colspan="2"><img alt="图片展示的是Futurus Max产品按键交互定义中的图标。图标为一个黑色圆环，内有白色线条构成的音符状图案。该图标位于文档中“按键交互定义”部分，用于标识Futurus Max产品按键交互定义相关内容，与上下文紧密相关，直观呈现了产品按键交互定义的视觉标识。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MzY5MWNkNGFjYTQ4NGY2NzRiNjZkNWU1NWJhNmNiMGZfZGZlYmU3YzlkMDliOWVlZjI4NTFiYjcwZjhhNDY3ODFfSUQ6NzU0MDU1NzY1NTgwMjEwMTc2Ml8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="0.353333" src="MeUDbSXn8obgY6xkGXocnBTunib"/></td><td colspan="2"><img alt="图片展示的是Futurus Max产品按键交互定义中“短按”操作的图标。图标为一个黑色圆环，内有白色线条构成的音符状图案。该图标与文档中按键交互定义部分相关，用于说明在Futurus Max产品中，短按按键时的交互方式，即通过短按操作触发相应功能，如调节色温等，直观呈现了短按操作的视觉标识。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=YTY5MGQxNDQxZGU2MjMzMjIyZTY3YWM5NWYzYTU3OTRfMDgxMzk3ZmQyYThmMjQ3MTg3ZWYwNTc4Y2IyYzc3MzlfSUQ6NzU0MDU1NzY1NzE3MjM5Mzk4OF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="0.353333" src="YCb2bfpopoaXOXxuTPQcD4a0nbc"/></td></tr><tr><td colspan="2">1、短按唤醒或关闭智能语音助手<br/>2、长按10s重置设备，设备进入待连接状态<br/>3、智能语音助手被唤起后小显示屏出现智能语音卡片，伴随语音“你好，我是xx！”卡片默认为倾听状态，AI回答时变为回答状态。交互流程见下图</td><td colspan="2">1、短按唤醒或关闭智能语音助手<br/>2、长按10s重置设备，设备进入待连接状态<br/>3、智能语音助手被唤起后小显示屏出现智能语音卡片，伴随语音“你好，我是xx！”卡片默认为倾听状态，AI回答时变为回答状态。交互流程见下图</td></tr><tr><td colspan="2"><img alt="图片展示了Futurus Max产品智能语音交互流程。从开始，按下智能语音键，小显示屏出现智能语音卡片并伴随 addCriterion图片" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MjIxYmNmZTFhZTFhODFhZjlmNmY5NzlmM2FhYzVjYjRfYTI2MjgwZmI0MjI3YTNlYjk3ZjE4N2I1YTZmMGU1NmZfSUQ6NzU0MDU1NzY1NzA3OTI1MDk0Nl8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" scale="1.000000" src="PUEyb4OAHoPKOmxzNhmcWwYunrb"/><br/>补充：用户等待状态</td><td colspan="2"><img alt="图片展示了 addCriterion addCriterion图片展示了Futurus Max产品智能语音交互流程。从开始，按下智能语音键，小显示屏出现智能语音卡片并伴随打招呼，用户说句话后，AI回复，智能语音卡片切换为回答状态，开始回答，最后结束。流程中还标注了屏幕显示的色温、亮度、显示模式等信息，如色温为56K，亮度为5m addCriterion addCriterionK. 该图片位于文档中“按键交互定义”部分，是对Futurus Max产品智能语音交互流程的说明，与上下文内容紧密相关，直观呈现了交互步骤及屏幕显示信息，帮助 addCriterion图片" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NjMxMDcxNDRiMzY0ZDk1ZjljNGI0NGFlMmYxMDAwZmVfM2U4ZDhiNWEwYjVlM2M1ZTg0YWZkMGI0NDc3ZmJlZWVfSUQ6NzU0MDU1NzY1NDU3MzI4NTM4MF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="1.000000" src="WOIAb8EiKopbyIx9KwYcwG92nrg"/><br/>补充：用户等待状态</td></tr><tr><td rowspan="2">下降键</td><td colspan="2" rowspan="2"></td><td colspan="2" rowspan="2"></td><td colspan="2" rowspan="2"></td><td colspan="2"><img alt="图片展示的是 addCriterion" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MzU3MDJmY2Q2ZWU4Mzc0MGRjMGU5NzA2MDI4MjkwYWFfYTMxODkwMzFmODU1ZjlmMzY4YjA2YmQ1NmMyNWM1NmNfSUQ6NzU0MDU1NzY1NzAxMjYzMzYxOV8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="0.393333" src="A59xbVjxAoa9IexydIqcET0PnOf"/></td></tr><tr><td colspan="2">按下读写台上升，松开暂停。读写台高度（76mm）和展示信息中的“像距”（3～8m）关联，高度越高，像距越远。</td></tr><tr><td rowspan="2">上升键</td><td colspan="2" rowspan="2"></td><td colspan="2" rowspan="2"></td><td colspan="2" rowspan="2"></td><td colspan="2"><img alt="图片展示的是Futurus Max产品按键交互定义中V0.1 - 202509版本的按键图标。该图标为一个黑色圆圈，内有白色向下弯曲的箭头，箭头方向指向圆圈底部。此图标对应文档中按键交互定义部分，用于表示在接屏幕后（接上屏幕后LED灯自动关闭，按键转为控制屏幕，小显示屏默认显示界面切换）时，短按轮循调节外接屏幕色温的操作，色温有默认（5000K）、中 addCriteriontype" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=Njg5NjMxNDk2NmZkY2EwMjM5OTUwM2ZjYmI3OWEzYzFfNGVkZDFjZTE1OThkMzZiMTlhZWI0YTkxZTMxNWI3ZjNfSUQ6NzU0MDU1NzY1NzIyODE2NTEzOV8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" scale="0.393333" src="EdMhbCE8Woqz3xx1LiMckeIFn0f"/></td></tr><tr><td colspan="2">按下读写台下降，松开暂停。读写台高度（76mm）和展示信息中的“像距”（3～8m）关联，高度越低，像距越近。</td></tr><tr><td colspan="2">注</td><td colspan="8"><b>短按：</b>0～800ms为短按<br/><b>误触防护</b>：短按后若 &lt;400ms 再次触发视作连按，避免误触导致频繁切页。</td></tr></tbody></table>





### 按键丝印文件

#### v0.4 按键丝印文件

<figure view-type="Card"><source href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MGQ5OTY0MGEzMmY1ODQ4MjdlZjJkNmRkZTZkMjE0N2FfYTk1OTNmY2E3ODI4Y2FlMjAzMmRhODFkNWRhM2JlNTZfSUQ6NzYzMjg3OTkwNzk5OTMzNzY2N18xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="application/zip" token="WbAAb3BOSo9HogxU8flco8QenYc"/></figure>

## 2.79寸小显示屏交互详细定义

**屏幕规格书（选定方案）**

<figure view-type="Preview"><source href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZjlhNjJmYmI3M2FlNjBjOWI1NjRhYTE4MmFmY2NkMzJfMzVmNDAxMGM2MmRmYjE5ODRkMTA5ZTEwMTg3ZDBjMDhfSUQ6NzU2NTc0MDg0ODk4NzUzNzQxMV8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="application/pdf" token="Z484bWNewonAcLx6cqYcKI5rnXf"/></figure>























































































































































































































1. 读写台和远像屏，是两类产品，读写台不好连电脑，远像屏无法看书；
2. 乱，多
3. 贵
4. 读写台：

   1. 我们的优点是什么？
   2. 我们可以连电脑上网课，学AI
   3. 没有大脸，没有炫光（BOE）；同时效率更高
5. 远像屏：

   1. 两套产品，不好收纳，
   2. 本身太厚，不好收纳，
   3. 四周黑色背景，长时间使用，眼睛不舒服
   
      1. 我们复用读写台的光学结构，
      
         1. 不占地方
         2. 成本低
         3. 最重要的是开放式结构，眼睛舒服
         4. 我们用专用的防蓝光全光谱屏幕，保护眼睛
         5. 我们专用的屏幕，两发光进一步保护眼睛
      2. Pogo pin 自动连接更方便；typeC也行（也申请了，不让别人做）
      3. 我们专门的定制屏幕，匹配整套光路的膜系设计和，最终入眼亮度，符合要求（比ipad，或者其他显示器亮度更亮，更准确）
      
         1. 我们的定制屏幕，从侧面看不刺眼（带定向控制）

## 小程序功能需求V1.0

### P1

<whiteboard token="PkNrwO442hCDDnbb1u5cR6lgnbf"></whiteboard>

### 小程序功能清单

<readonly-block href="https://futurus.feishu.cn/share/base/view/shrcn1HpIr9azzuEsAWOzXpRuqc?iframeFrom=docx&amp;ccm_open=iframe" type="iframe"></readonly-block>

### V1.0交互原型

<readonly-block href="https://www.figma.com/embed?embed_host=share&amp;url=https://www.figma.com/design/B4thynF5uSSuu1Foyb5k1x/" type="iframe"></readonly-block>

**~~V0.1~~**

<readonly-block href="https://www.figma.com/embed?embed_host=share&amp;url=https://www.figma.com/design/B4thynF5uSSuu1Foyb5k1x/%E8%AF%BB%E5%86%99%E5%8F%B0App%E5%8E%9F%E5%9E%8B%E5%9B%BE?node-id=559-12586&amp;t=gubh0NYYSrkPiQDM-1" type="iframe"></readonly-block>

#### 3.3.1 V1.0设备配网流程图

<readonly-block href="https://www.figma.com/embed?embed_host=share&amp;url=https://www.figma.com/design/B4thynF5uSSuu1Foyb5k1x/%E8%AF%BB%E5%86%99%E5%8F%B0App%E5%8E%9F%E5%9E%8B%E5%9B%BE?node-id=124125-498&amp;t=lagp13htevl2LBrD-1" type="iframe"></readonly-block>

### 相似竞品调研

#### 案例一：早鸟派（微信小程序）

**产品：**早鸟光唤醒闹钟

![图片展示的是早鸟光唤醒闹钟的实物。画面中，一只手臂正按压床头的按钮，床头安装着一个带有弯曲金属杆的圆形装置，装置上有一个灰色旋钮。背景为浅色墙面和木质床头板。该图片与文档中案例一“早鸟派（微信小程序）”的内容相关，直观呈现了早鸟光唤醒闹钟的外观设计，辅助说明其产品形态。](https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MTI1Zjg4N2Y2ODU3NzI0YzgzYWQzNzQyZGViZDg2M2JfNTZiNTA5NTE3ZGYwZDJhYTdhNTBkOWFmYjFlNTIyYmRfSUQ6NzUzNDYxNzYyNDMzNDI4Njg3Nl8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM)

**主要功能：**

1. 蓝牙配对
2. 调节灯光亮度
3. 定时（早中晚三个时段）
4. 睡眠记录

**交互流程图：**

<whiteboard token="HvzkwLapAhQj2Yb4k55cfuudned"></whiteboard>

#### 案例二：华为运动健康（App）

**产品：**华为智能手表

**主要功能：**

1. 账号注册/登录

   1. 手机号绑定、微信……？
   2. 信息完善（性别、身高、……）
2. 和智能手表蓝牙配对

   1. 自动蓝牙连接
   2. 扫码连接
   3. 手动添加
3. 健康环（运动记录）

   1. 根据身体数据推荐运动目标（用户可更改）
   2. 运动报告
   3. 健康环显示完成情况，激励运动，连续一周点亮可获取购物积分
   4. 提醒运动
4. 健康三叶草（健康打卡）

   1. 创建健康目标
   2. 推荐打卡任务（用户可更改）
   3. 完成每日打卡任务即可点亮三叶草，连续5天点亮可提现
5. 参加活动可兑换勋章

**交互流程图：**

<whiteboard token="SiEFwWTimhcdWKbaMQict9MUnXe"></whiteboard>

#### 案例三：小米运动健康（App）

**产品：**小米体脂秤s400

**主要功能：**

1. 和小米体重秤蓝牙配对

   1. 自动蓝牙连接
   2. 扫码连接
   3. 手动添加
2. 健康环（运动记录）

   1. 设置运动目标
   2. 运动报告
   3. 健康环显示完成情况，激励运动
3. 测量

   1. 测量多数据（体重、体脂、心率、肌肉量等）
   2. 多用户识别
   3. 生成身体健康报告

**交互流程图：**

<whiteboard token="QEXVwbXIIhTb2ibOAaEcc34GnSh"></whiteboard>

#### 案例四：家超（App）

**产品：**[家超睡眠灯](https://detail.tmall.com/item.htm?detail_redpacket_pop=true&id=682942075576&ltk2=175255194494963kzllf1cxi8xyql7g1y5m&ns=1&priceTId=2100c80617525519237174444e0a33&query=)

![图片展示了小米运动健康（App）中智能伴睡无极调光功能的相关内容。画面中有一盏台灯，灯罩为白色，灯泡呈暖色调。左侧手机屏幕上显示着智能灯光控制界面，有多种灯光模式选项。右上角有“家超 App”标识，下方是香薰、帆布袋及周边摆件的赠品信息。图片与文档中案例三内容相关，直观呈现了小米运动健康（App）中智能灯光功能的场景与赠品情况。](https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=OTc0NTM5MTFmZTlmOTE5YWZmNzBlZTY5Njg0ZmI0YTlfOTE0MTNjMjMyZWI3YmY1ZDIyY2RiMDIzM2NkYTczNGRfSUQ6NzUzNDYxNzYyNzE4NjU2MTAyNV8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM)

**主要功能：**

1. 蓝牙连接

   1. 蓝牙自动连接
   2. 手动连接
2. 调节灯光色温和亮度
3. 选择灯光模式

   1. 动态模式（日出、日落……）
   
      1. 设置渐亮时长
      2. 设置唤醒亮度
   2. 静态模式（应用场景：专注、睡眠……）
   3. 白噪音陪伴

**交互流程图：**

<whiteboard token="AfEPwsOIHhYQyGbnGawcvrTxnCh"></whiteboard>

#### 案例五：BetterWe（App）

**产品简介：**习惯打卡、待办记录、积累积分兑换心愿的App，是一款加强自我控制的个人成长管理工具。

**主要功能：**

1. 习惯打卡

   1. 创建习惯（名称、icon颜色、描述、分数、是否展示打卡弹窗、打卡次数）
   2. 完成可获得对应积分
2. 待办事项

   1. 创建待办事项（内容、分数）
   2. 完成可获得对应积分
3. 心愿奖励兑换

   1. 创建心愿（名称、描述、分数、数量、封面、表情）
   2. 积分兑换心愿
   3. 兑换记录
   4. 展示所有心愿/隐藏已归档心愿
4. 分数记录（积分加减记录）

**交互流程图：**

<whiteboard token="JBiXwsH4fhU5O1bpd09ca3E4nt7"></whiteboard>

#### 案例六：星习惯（App）

**产品简介：**自律养成、积分奖励、日常打卡的App，目标可视化的日常管理工具。

**主要功能：**

1. 习惯打卡

   1. 创建打卡任务
   
      1. 从模版快速创建
      2. 自定义（标题、icon、描述、是否需要拍照、是否是负面任务、任务价值、高级设置（是否需要备注、是否置顶、设置分类标签、初始值、每次递增）、是否完结）
   2. 在规定时间内完成可获得对应积分
2. 星愿奖励兑换

   1. 设置星愿（标题、寄语、模式、关联分类、设置奖励兑换所需星星、预览界面）
   2. 积分兑换心愿
   3. 完成任务解锁皮肤
   4. 分享
   
      1. 保存到相册
      2. 分享到小红书
   5. 重新编辑星愿
   6. 切换星愿
3. 打卡动态

   1. 每个时刻的打卡情况
   2. 每个打卡任务的动态
4. 每日打卡情况

   1. 用户活跃度
   2. 计数完成任务
5. 打卡小组件

   1. 打卡动态
   2. 打卡任务提醒
   3. 打卡日历

**交互流程图：**

<whiteboard token="IAckwfkduhdhkFb3uCAc3XY5nfQ"></whiteboard>





<whiteboard token="ZH0bwWhU4hQJGrbTVzdcPYwBnle"></whiteboard>

<whiteboard token="WDn7wD1kVhXkKUbEvbocaSCAnrb"></whiteboard>

<sheet sheet-id="SvqtwB" token="Rc9jsZmdEhyVhutaupycuUfnnPj"></sheet>

<sheet sheet-id="ANMJW0" token="Rc9jsZmdEhyVhutaupycuUfnnPj"></sheet>

# <cite doc-id="HiN6dhrpNodPwQx9ioYcQyO4nab" file-type="docx" title="后续更新迁移至 产品VI系统" type="doc"></cite>

## 包装<cite doc-id="FYanwUr2liptp4kDFB0cHFDNnSc" file-type="wiki" title="P003产品包装&amp;物料需求v1.1" type="doc"></cite>

## 说明书<cite doc-id="Bf1ndGi2MotEcyxYl9ucKx5Nnjg" file-type="docx" title="纸质&amp;电子产品说明书v2.1-20251103" type="doc"></cite>

# 附件资料

## <cite doc-id="Vb9fwaUUziUOQbkkhFbcuPG0nqf" file-type="wiki" title="P003_微信小程序_发布说明_1.0" type="doc"></cite>

## 护眼屏幕优势

1. 背光光源：“防蓝光背光处理（通过定制灯珠实现降低蓝光）” -护眼；
2. CG处理：

   - 3A膜（AG+AR），+ 定制氛围灯带（或曲面镜下方灯带） + 日常光吸收的完整设计，实现漫反射“泛光”效果，降低环境与屏幕对比度，同时能够屏蔽掉“杂光” ，实现防眩光、杂散光- 护眼
   - 3A膜（AF）-防指纹功能
3. 定制化模组DBEF：定向背光光源，搭配整套膜系设计，入眼亮度可达到300nits（护眼标准）；定制化模组DBEF提升光效增加屏幕亮度并节能（pk pad），去掉“杂光”- 护眼，实现一定视角范围内光效最高，用户低头看向屏幕的亮度低不伤眼；
4. 适配度高：适配电脑、笔记本、平板（&iPad）、手机各系统；可镜像&扩展使用；已购买竞品读写台用户也可适配；
5. 其他：

   - 亮度可调，适应多种环境亮度；单独看屏幕亮度也可以调节，搭配读写台，在高亮清晰效果的前提下，依然护眼；
   - 色温可调，兼顾夜间模式，全场景护眼；
   - 普通平板或ipad，放在读写台下面，亮度不够，有杂散光，且因偏振方向不匹配会产生彩虹纹，伤害眼睛；我们的屏幕结合读写台下面，依然保证了亮度，无彩虹条纹与杂散光，且节能，全方位护眼。
   - 相比远像屏，覆盖读写、网课等多场景，但体量更小，高性价比；

## 样机验收测试记录

### <cite doc-id="Pc2jw1cZliLP2zkCQjLchDcqnnJ" file-type="wiki" title="P003项目_读写台整机 &amp; 护眼屏 光热验证报告" type="doc"></cite>

## 设计阶段测试记录

### <cite doc-id="Pc2jw1cZliLP2zkCQjLchDcqnnJ" file-type="wiki" title="P003项目_读写台整机 &amp; 护眼屏 光热验证报告" type="doc"></cite>

### 竞品曲面镜&平面镜尺寸对比；FOV&放大倍数对比

<table><colgroup><col/><col/><col/><col/><col/><col/><col/><col/><col/><col/><col/><col/><col/><col/><col/><col/></colgroup><tbody><tr><td>品牌</td><td colspan="2"><b>曲面镜（mm）</b></td><td colspan="2"><b>平面镜（mm）</b></td><td>外观尺寸<b>（mm）</b></td><td>重量(kg)</td><td>产品与桌面距离</td><td>高度调节范围</td><td></td><td></td><td>眼盒（mm）</td><td>眼点位置（mm）</td><td>显示范围(mm)</td><td></td><td></td></tr><tr><td rowspan="2">Futurus</td><td rowspan="2"><b>有效视窗：</b><br/><b>335*255（TBD）</b></td><td rowspan="2">加工尺寸：</td><td rowspan="2"><b>有效视窗：</b><br/><b>335*360（TBD）</b></td><td rowspan="2">加工尺寸：</td><td rowspan="2">400*400*80（TBD)</td><td rowspan="2">&lt;7</td><td rowspan="2" vertical-align="top">114mm@3m</td><td rowspan="2">100mm(TBD）</td><td></td><td>正坐姿</td><td>140*80</td><td>280～330</td><td>354*215</td><td></td><td></td></tr><tr><td></td><td>后坐姿</td><td>110*60</td><td><b>350</b>～380</td><td>354*215</td><td></td><td></td></tr><tr><td>BOE</td><td><b>有效视窗：</b><br/>340*<b>255</b></td><td>加工尺寸：350*260*4.5</td><td><b>有效视窗：</b><br/>345*<b>370</b></td><td>加工尺寸：<br/>350*375</td><td>420*？*86</td><td>5.5</td><td>125mm@3m</td><td>70mm</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr><tr><td>安目佳</td><td><b>有效视窗：</b><br/><b>335*287</b></td><td>加工尺寸：340*290*3.5</td><td><b>有效视窗：</b><br/><b>332*332</b></td><td>加工尺寸：<br/>342*342</td><td>400*395*49</td><td>4.3</td><td>110mm@3m</td><td>有效范围55mm<br/>总范围140mm</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr></tbody></table>

<grid><column width-ratio="0.500000"><whiteboard token="CQkNwbuUXhjvlubpJTJcZnbRnwP"></whiteboard></column><column width-ratio="0.500000"><img name="image.png" alt="图片展示了竞品曲面镜和平面镜的FOV及放大倍数对比。左侧为竞品背板，眼点与竞品距离保持正常书写姿势，虚像尺寸为2000mm，眼点到虚像距离约400mm。右侧表格列出BOE和安目佳的虚像尺寸、FOV及放大倍率，BOE水平1130mm、垂直800mm，FOV为31.55°+22.62°，放大倍率3.80；安目佳水平1190mm、垂直840mm，FOV为33.14°+23.72°，放大倍率4.00。" href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NmU5N2RiNmFmZTExZTIzZDc3N2FlNzBiZTJlM2QwNjRfODI3YzY3Yzc3YjA5OGFjNTVjNGU5ZTE5NGQ0ODhiMWVfSUQ6NzUzMDk5MDIxNTMwMjY0MzcxNF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="image/png" scale="1.000000" src="HGNIb8CT1ojrZLxEmudcIHRvnPc"/></column></grid>

### 竞品入眼亮度测试20250722

1. **+13.3寸屏幕**

![图片为竞品入眼亮度测试记录表，对比了友商安目佳和BOE在不同照度档位下，A4纸和LCD（标称1000nit）的入眼亮度数据。其中，安目佳在低、中、高照度档位下，A4纸的入眼亮度分别为132、145、156，LCD为213@S光、178@P光；BOE在不同照度档位下，A4纸的入眼亮度有较大差异，LCD为80@S光、101@P光。该表与文档中竞品入眼亮度测试内容相关，用于展示不同条件下的入眼亮度情况。](https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZjIwNzM0NzkyOGM2MDYxM2UzYTAwYjRmNDAwNmM4MTFfYjg3OTdiNjI5MWY5ZDM5OTAzZTQzNDNiOTdhNDU1ZTlfSUQ6NzUzMDEyMTk4NDI0NTMxNzY2MF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM)

### 安目佳LED灯热测试20250722

![图片展示了安目佳LED灯热测试的相关内容。左侧为受试件（安目佳竞品）的灯带背面和灯带面，中间列出了测试位置，右侧是测试温度情况，灯带背面温度为48.2℃，中间位置温度较高；灯带面温度为75.4℃，中间位置温度也较高。该图片与文档中“安目佳LED灯热测试20250722”内容相关，直观呈现了测试设备及温度情况，与提升散热讨论方案相呼应。](https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=YzIxOTYzNjRjMDUwODQyYjcxYTJiYjZiODM5MDI1MDZfMDhhNmY0NjY3OTM2YzM0MjMyZDRhYmNiMWVkMGVjZDFfSUQ6NzUzMDExODIzODI2ODE5NDgxN18xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM)

20250723讨论方案：提升散热：满足遮光情况下缩短刺片，铝基板后面镂空至少1mm，亚克力开孔面积大于安目佳，进行热仿真。

### 灰玻璃测试记录20250722

![图片为灰玻璃测试记录表格，对比了不同供应商（旭鹏、翼利、伯恩）的处理工艺（着色玻璃、丝印）、厚度（4mm、1mm）、经过灰玻璃后的LCD亮度及透过率，还列出了LCD亮度目标值1000nit。旭鹏着色玻璃4mm厚度的LCD亮度为570nit，透过率为57%；翼利着色玻璃4mm厚度的LCD亮度为595nit，透过率为60%；伯恩丝印1mm厚度的LCD亮度分别为578nit、607nit、540nit，透过率分别为58%、61%、54%。该表格与文档中灰玻璃测试记录内容相关。](https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MzkzN2RlNTViMTU2YmExZTdjODk0N2M1ZGY0MzkyODhfZTA5YWQyYzVhMjIwYWQ5MjQ2NTNmYTI0YjI0NzE3YjRfSUQ6NzUzMDEyMjU2NDYzMTQ2MTg5Ml8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM)



## <cite doc-id="YRMdwbw1oiX7ZXkuPW6c4id3nAf" file-type="wiki" title="P003 光场书写台产品开发项目立项书_V1.0" type="doc"></cite>

## <cite doc-id="SroPwyQLsiM3FDkfvvEcu2U0nXg" file-type="wiki" title="P003项目零部件开发监控表&amp;供应商清单" type="doc"></cite>

## <cite doc-id="MD7EwHnuxiWpqmkmtLZcHRXEnoc" file-type="wiki" title="【2.5-1】P003技术点收集及申请策略" type="doc"></cite>

## 竞品收集<cite doc-id="K1pJwCnL6iVQ78k9bMGcgoupnJb" file-type="wiki" table-id="tblyiCifvnsUJsyC" title="P003-空间光学远望仪" type="doc" view-id="vewBTppurK"></cite>

## 相关展会资料收集

<bookmark name="www.weiq.com" href="https://www.weiq.com/"></bookmark>

<bookmark name="眼健康展|2025第34届健博会暨北京眼健康展览会_网纵会展网" href="http://www.vanzol.com/yaoexpo/about/173958.html"></bookmark>

<bookmark name="2025广州国际眼健康产业博览会将于2025年6月12-14日在广州·广交会展馆举办" href="https://www.ihe-china.com/cn/Invitation/11.EHE/2025/"></bookmark>

<bookmark name="2025全国眼健康产业博览会/视力保健展/青少年眼健康展" href="https://www.163.com/dy/article/JDBNE8ML053892UY.html"></bookmark>

<figure view-type="Preview"><source href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NWVmODI3YWQxZjNhMzViYTk0NWQwYmEyZTYxNmQ5ZGZfMjI5ZTQxZGNmMTQ3YjQ2ZTMxNjJiYjI2ODQ2YzU5N2JfSUQ6NzU2NjYyNjA3MjA4NDA4Njc4N18xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="video/quicktime" origin-height="640.000000" origin-width="360.000000" token="OFmYbAzLhoYn1pxkQhMcSjgonwf"/></figure>

## 重要会议记录

### **2025.1107-Alex体验样机后问题汇总：**

1. 平面镜LED灯侧面漏光，<cite type="user" uid-ref="u7" user-name="高曼莉Merry"></cite><cite type="user" uid-ref="u15" user-name="高进Rick"></cite>考虑优化；

![图片展示了空间光学读写台平面镜LED灯侧面漏光问题。画面中，平面镜LED灯部分被红色箭头和圆圈标注，灯条上有明显白色光点，表明存在漏光现象。该图片与文档中“平面镜LED灯侧面漏光”问题相关，是问题描述的直观体现，为后续优化提供参考依据。](https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=OThmM2ViNDY4NDMwMjVlZTFhN2NiYzM2MzQ1ZjFlY2RfZGUzMmZkZDI3MWViMTJkZTE3M2Y0NzA1MWE2N2NhNzJfSUQ6NzU2OTgxNDEzMjgxNDE4NDQ1MF8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM)

1. 曲面镜前壳体变形，与金属后壳缝隙大且不均匀，呈弧形缝隙，中间凸出严重，导致此处虚像呈弧形，<cite type="user" uid-ref="u7" user-name="高曼莉Merry"></cite><cite type="user" uid-ref="u15" user-name="高进Rick"></cite>考虑优化；

![图片展示的是空间光学读写台平面镜LED灯侧面漏光问题。画面中，多盏LED灯呈一行排列，灯体发出明亮的黄色光芒。画面下方有一条明显的黑色线条，线条两侧有明显的光线泄漏现象，形成光晕效果。该图片与文档中“平面镜LED灯侧面漏光”问题相关，是问题描述的直观体现，为后续优化方案提供参考依据。](https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=N2MyODhhZDdkNmIwNzE3Nzk2N2Y1ZTVlYWRhZTQxOGVfNzJhY2U3MzZmMjI5ZTg1YmJkNGExOTAzNmE3NTFlMjFfSUQ6NzU2OTgxNjM1ODI4OTg2Njc1M18xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM)

1. 以下几处增加圆角，避免割手、撞头提升安全性，<cite type="user" uid-ref="u7" user-name="高曼莉Merry"></cite><cite type="user" uid-ref="u15" user-name="高进Rick"></cite>输出R角大小<cite type="user" uid-ref="u16" user-name="武岳May"></cite>

第三张图侧壁内侧导角即可

<grid>
<column width-ratio="0.402038">
![图片展示的是空间光学读写台的侧壁内侧导角部分。画面中，一只手的食指指向侧壁内侧，该处有明显的导角设计。该图片与文档中“第三张图侧壁内侧导角即可”的内容对应，是针对2025.1107-Alex体验样机后问题汇总中“增加圆角，避免割手、撞头提升安全性”这一要求的示例，直观呈现了侧壁内侧导角的设计情况。](https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NDU2NTRhMjk4YmNiNTcwYzE1Mjc4OGNkY2MyMmFhYjhfMDJkNjZiZWI5MDE0Y2UzMjIyY2E1NTYxMTlkOWUwOTJfSUQ6NzU2OTgxODEzNzgwNzMzOTUyM18xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM)
</column>
<column width-ratio="0.430919">
![图片展示的是空间光学读写台的曲面镜前壳体部分。画面中，一只手正指向壳体上一处明显的弧形缝隙，缝隙中间凸出严重，导致此处虚像呈弧形。该图片与文档中“曲面镜前壳体变形，与金属后壳缝隙大且不均匀，呈弧形缝隙，中间凸出严重，导致此处虚像呈弧形”的问题描述对应，直观呈现了该问题所在位置及具体形态。](https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MWE1NDA1ZWRmYWNiZTQ0MTg5ODY1MDM2YjI2YmJlMzVfNmNhYzQwMmVmOGY3ODljMzE0Y2ZjZGJjZGMxZGVlN2ZfSUQ6NzU2OTgxODYwODE4NjE3OTYxMl8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM)
</column>
<column width-ratio="0.167042">
![图片 addCriterion图片展示了空间光学读写台的侧壁内侧导角情况。画面中，一只手正用 addCriterion图片展示了空间光学读写台的侧壁内侧导角情况。画面中，一只手正从侧壁内侧导角处伸出食指，手指尖端指向侧壁内侧导角处。背景中可以看到读写台](https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=OGViNGY4NmJlZjJjODg5Y2I5NjZmMjRhZTQ5ODIzNzlfMzYwNGU4MmQyYzQ1NGIyYjc0ODlhMGJhMDE0NDQzODhfSUQ6NzU2OTgxODkzMzE5MzM5MjE1Nl8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM)
</column>
</grid>

1. 电动版升降电机声音目前较刺耳，<cite type="user" uid-ref="u17" user-name="牛维兵"></cite>维兵老师看看能否寻外部资源研，请噪音专家究下降噪方案，软件或物理方式降噪，Alex也会帮忙咨询专家。



### 2025-10-28战略、运营、产品、技术、市场和品牌讨论

摘要



时间和日期: 2025-10-28 16:41:14

地点: [输入地点]

与会人员:[Speaker1] [Speaker2] [Speaker3] [Speaker4]

📝 会议记录



根据您提供的录音转写内容，这是一段围绕产品战略、定价策略、渠道合作、用户体验设计、软硬件开发进度及品牌定位等多个方面的深度讨论。以下是提炼出的核心要点，涵盖战略、运营、产品、技术、市场和品牌等关键维度：



一、渠道合作与利益分配（价值链设计）



与线下渠道（如“TMD”）的合作关系

初期担心专业销售团队（如“专业销售，导演”）难以承接产品。

线下客户接触产品后常会转向线上了解，存在线上线下互导流量的可能。

利润共享与价值感知设计

即使产品通过线上销售，线下渠道仍可通过“服务包”获取利润（如验光、配镜、照明改造等）。

强调“整包服务”的价值：消费者感知的是整套解决方案，哪怕我们的贡献占95%，店铺仍能获得品牌价值和客户留存。

防止渠道冲突

前期不强调用户从哪个渠道购买，避免与经销商抢量或价格冲突。

通过二维码等方式实现“联合销售”，由线下渠道参与分利。

未来用户导流策略

初期专注积累种子用户（1–2万），后期再通过线下渠道将线上用户导入门店。

二、产品差异化与用户价值设计



线下渠道的不可替代能力

线下提供“专业验光+数据同步”服务（如每年免费验光2次），可将数据导入实体档案系统。

此功能线上无法完全复制（如小程序需用户自行上传数据）。

创造“证据”提升信任

免费验光服务成为用户健康改善的“证据”，提高产品治疗效果的可信度。

对渠道而言，赠品式服务成本低，但能带来高价值流量。

三、目标人群与用户画像



核心目标用户

“理性思维的宝妈”群体，具备一定数理背景，重视科学育儿与教育投入。

这类用户是产品口碑传播的关键节点，对专业性和效果敏感。

用户裂变逻辑

强调产品若真有效，口碑会自然横向传播（“波及效应”），尤其在家长圈层中。

四、产品线规划与定价策略



四类产品层级



一（乞丐版）：仅基础高度传感器，无AI功能，用于价格竞争或促销。

二（主打款）：带传感器+小程序，解决“孩子不愿用”的痛点（如AI互动、坐姿提醒）。

三（AI增强版）：增加亲子对话总结、作业辅导、学习陪伴等功能。

四（豪华电动版）：全自动调节，按视力变化调整模式，目标高端/送礼市场。

定价逻辑（假设价格）



二：5000

三：6000

四：7000

一可作为“促销版”临时销售，但不主打。

定价原则



避免低价损伤品牌：即使功能接近竞品（如“阿木”），也不应长期低价，否则会拉低品牌调性。

成本高于竞品：估算我方成本比竞品高一倍（约1300–1400元/台，不含包装）。

入门款不追求极致低价：省几十元无意义，反而增加库存管理负担。

促销策略



推出“促销版”折扣至4000元，标价仍为5000元，用于冲量或渠道清货。

促销版建议不带拓展屏幕功能，形成“买得不爽”的双刃剑策略，引导用户购买主力款。

五、产品功能与用户体验设计



AI核心价值

激发孩子使用兴趣：通过传感器检测坐姿，AI生成报告帮助家长与孩子“谈判”。

增加陪伴感：AI可总结学习内容、辅助作业、生成亲子对话摘要。

视力监测与配套工具

提供“验光密码视力表”或试表：用户可定期打卡记录视力变化趋势。

虽非专业级，但提供趋势参考，增强使用粘性。

护眼配件

可搭配“特殊护眼显示屏”（类似护眼平板），亮度温和，避免普通PAD伤眼。

作为高附加值配件销售。

六、渠道策略与产品投放



乞丐版（一）不放线下门店



原因：父母无法实时查看数据变化，体验差，易引发不满。

仅线上投放，作为价格锚点或短期促销。

AI版本成败关键



若AI产品力强，则三款并存；若弱，则可能砍掉三，只留二和四。

七、品牌与商标策略



品牌架构借鉴苹果模式

公司母品牌：如“未来科技”（或“非设施”）。

产品子品牌：如“爱童”（发音类似AI Tong），形成“公司品牌 + 产品品牌”双标结构。

避免品牌低端化

宁可放弃低端市场，也不靠低价“乞丐版”拉销量，以防损害高端形象。

八、软硬件开发与生产进度



关键时间节点

10月5日：交付12台新状态样机，解决漏光问题，优化灯带与背面梯形设计。

11月17日：新铰链与主板到货，解决频闪（改用模拟调光）、高度传感器标定等问题。

当前成熟度

硬件成熟度约80%，主要问题集中在铰链、主板频闪、麦克风/扬声器、摄像头等。

小程序功能基本OK，嵌入式软件待调优。

三C认证准备

11月17日版本若问题全解决，将成为正式上市前最后验证版本。

要求所有问题清单“逐项勾除”，确保无遗留。

九、供应链与降本规划



当前挑战

成本高：金属结构、零部件多，导致BOM成本比竞品高约一倍。

未来降本方向

量产后优化结构设计。

考虑外壳由金属改为工程塑料（后期方案）。

提高集成度，压缩履约成本。

十、光学核心技术（产品杀手锏）



窄角变光技术

从特定角度看亮度低，从正视角度看亮度高，保护眼睛。

所有技术均为专利，构成核心壁垒。

验证要求

供应链提供光学模组实物样机。

1周内评审结构光学方案，10月30日前看到CNC样机。

目标：CNC样机直接通过三C认证，春节前完成产品开发。

十一、软件开发与发布计划



小程序与嵌入式软件

小程序已开发，关键节点：11月15日完成产品定义。

AI功能在12月31日前上线。

评审机制

重大版本由陈川、旅行等参与评审。

产品经理负责功能实现确认，避免“无评审直接上线”。

十二、总结：核心战略方向



先口碑后规模：放弃短期抢量，专注种子用户和宝妈群体口碑建设。

高端定位不动摇：不靠低价竞争，用产品力+服务包建立品牌壁垒。

软硬一体+AI驱动：AI不仅是功能，更是提升孩子使用意愿和家长信任的关键。

渠道共生而非对立：通过服务包、数据联动、联合销售实现共赢。

以光学专利为“杀手锏”：构建不可复制的技术护城河。

### 20250929 遗留问题清单梳理

1. **产品命名**，包含版本代次统一确认，发布
2. **小程序命名**--商标注册成功后选择最想要的名称，在此之前暂时用AI瞳卫士（但与公众号名称有偏差，且没有注册商标。备选：AI瞳；AI瞳卫士；AI瞳科技；AI瞳助手；AI瞳管家；AI瞳伴读）;<cite doc-id="XSxDdWmxVomLFHxkLDwczJw5nQb" file-type="docx" title="后续迁移至 产品中文名称库  更新" type="doc"></cite>
3. **按键+2.79寸屏幕**功能开发（金钰+新）

   - 霍尔开关和按键交互逻辑，研究下安目佳，补充逻辑图。（Charlie已跟供应商提供过一版本需求，基于样件实测调整）

   <figure view-type="Card"><source href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=MTY2MjI0Y2E3OTA2Njk4MmFmNmY0OTA2NDI3MzljMjVfOWEzYmEwMjU0MzYxMWRjOTk4NDU4ZjRlYTllYTRhZmNfSUQ6NzU1NTQzNzk4NDYzMzU1Mjg5N18xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="video/mp4" origin-height="640.000000" origin-width="360.000000" token="QEEVbuTKOojM1YxPTsXcLIKXnGd"/></figure>

   <figure view-type="Card"><source href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZmU2NzQwZDNkOTk4MzE3OGE5M2Q5YWVmMzk2ZjhhOWNfNDRkYzlhYjY3OWZlZmNkM2RlYjFhYTBmMTg0MDBlMjFfSUQ6NzU1NTQzODEwMjYyMzUzNTEwOF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM" mime="video/mp4" origin-height="360.000000" origin-width="640.000000" token="B206b8jr2oiw9Lx6dxLcboBznif"/></figure>

   - 亮度/色温定义补充，提供给主板开发供应商**<cite doc-id="DuVQw9irVimxmlkn3XAcISwNnjd" file-type="wiki" title="背光调节参数交互文件" type="doc"></cite>**；安目佳参考（最高位置，单位：照度）--3160（100%）/2830（90%）/2587（80%），后续基于实测调整参数；后续为了拍摄灯稳定不闪屏，改为占空比控制，不用电流来控制，大概率涉及到对供应商的需求变更。

   <figure view-type="Card"><source href="https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=NTZmOGNjZjVmZGQ5YzRlOWRhYWY0ZmFmNzk4NmNlZjlfNWRiZmM4ZWFiYzljYmRkNGNlNjhlMTZjNmZhNDFiMzJfSUQ6NzU1NTQzODI4NDcwNjMzMjY3Nl8xNzg0NTQwMjE0OjE3ODQ1NDM4MTRfVjM" mime="video/mp4" origin-height="360.000000" origin-width="640.000000" token="G4L2bQ36HoOvqcxCkkFcZkqxn5c"/></figure>

   - AI语音助手--三种反馈动画制作
   - 色温反馈图片
   - 其他...
4. **VI系统**-- logo/图形设计，场景应用（金钰+新）；**包装设计优化**--V0.2版本（金钰）；**标签**
5. **说明书--**节后初版制作（金钰+新）；
6. **~~专利~~**~~--节后与IPR对接（文瑄）；~~
7. **~~注塑件外观要求~~**~~--皮纹样品发给供应商评估中；~~
8. **~~底座+平面镜边框外观要求~~**~~--已给供应商提出反馈意见；~~
9. **~~406座椅~~**~~高度检查与底座调整（金钰）；~~
10. **406包装箱**，节后开始设计（金钰+新）





**补充：人在传感器-灯开/关的逻辑？？？**

LED灯，打开否个角度才开启，霍尔开关？其他传感器？延时开启。避免LED灯照射人眼；

### 20250716硬件方案沟通

1. 屏幕模组亮度按键调节的逻辑（显示亮度反馈）；屏幕上电产品LED灯熄灭；
2. 专利：人在+蓝牙、电动高度调节；
3. 电动升降精准度：0位传感器，位置记忆（断电后的位置），是否上位置传感器，各种场景：停电、多次后如何校准对位；

- 结构上做个
- 用霍尔开关，

1. 人在传感器布置位置，避让平面镜金属边框；
2. app设置人在传感器距离（参数调节）；
3. 不会记录历史数据问题
4. 通过蓝牙，需要实现固件升级
5. 是否显示当前时间

### 20250715 与Alex沟通

**Todo:**

- [x] 专利：读写台+墨水屏显示器;

- [x] <cite doc-id="XFS0d27XMoIWYhxaJ4xcguThnvL" file-type="docx" title="后续更新文档迁移至 20250813 V1.1_市场分析及销售策略" type="doc"></cite>（CC）；产品名称：儿瞳卫视;

- [x] pogopin在屏幕连接前没有电（避免电到人），必需连接屏幕才有电（Charlie评估）

### <cite doc-id="Fkz0wPCgCiphW2kYVS4cP0gwnmc" file-type="wiki" title="P003项目系统方案沟通记录" type="doc"></cite>

硬件：50X150   两个/三个电机接口(5pin)    两个灯板接口（4pin）  一个液晶接口（8-10pin）  一个按键接口 6pin,  一个人体传感器接口，一个电源接口（2pin）.

通过按键，对设备开关机（无待机电流强制要求），（手动版上电、开盖灯板自动亮起，无需按键）。  
通过按键调节灯板亮度，调节灯板色温，并在液晶上给予显示反馈，（及一键关闭灯板）。  
通过人在传感器，统计使用者时间，在液晶上显示并通过APP发送到手机上。  
通过按键，控制电机，调节设备翻盖开合，调节设备高低。  
液晶上显示，当前色温状态，~~当前时间，~~持续使用时间，使用者是否离开等信息（设备高度、对应VID、适配近视度数）。

### 20250623竞品专利风险评估会议纪要

**专利&商标相关<cite type="user" uid-ref="u18" user-name="赵海娇"></cite><cite type="user" uid-ref="u19" user-name="张承承"></cite><cite type="user" uid-ref="u16" user-name="武岳May"></cite>**

1. 重点友商专利无效掉，避免上市后被迫下架；
2. 追溯下最早的光路技术专利，确认是否侵权；
3. 考虑专利布局，竞品结构专利，影响我们的专利布局；
4. 我们的创新点：创新1：定向灯；创新2：平面镜膜系设计，70反、30透，不带偏振光，避免屏幕变色；创新3：折叠挡板；创新4：屏幕背光光路设计，指向性背光，定向亮度；创新5：物距高度精准调节：电动调节；创新6：自动电机开合方式；
5. 中文名字：孩之宝，考虑授权；AI生成一些挑选，先申请；
6. 卖点：市面上的远像屏全包式黑盒子会引起黄斑烧坏，且不可逆，我们是敞开式定向光源远像屏，不存在黄斑损坏问题；我们的产品配屏幕相对竞品远像屏更便宜，性价比更高；对比离焦镜片：对不上焦的远视眼镜，眼睛会不停聚焦远视；液晶屏一圈灯补光，避免黄斑烧坏；

**产品相关**

1. 屏幕收纳方式；屏幕两侧补光
2. 平面镜材质，可以考虑PC、亚克力；
3. 65W氮化钾电源；
4. 按营销策略分：标准版纯手动（可配屏）；pro版电动（可配屏）；Pro Max 电动➕屏幕组合；屏幕单卖；电动版升降支架单卖（可以配标准手动版主产品）..原则：通用设计，共用模具；九月底量产以Pro电动版为目标，保手动版…

### 20250618启动会会议纪要

**目标：**

概念设计尽快做完（2周内）

618前，临时项目组，开个动员会，基于50%的草版产品定义，尽快拉项目和研发（光学和结构、电子）资源

- 大曲面镜工艺，尺寸（供应链一起看一下），（光学，derek）；
- 6月底完成（3D打印）外观验证，组装成半功能样机；





1. 资源需求：1个资深的结构工程师（找Merry）、1个硬件工程师，1个光学工程师（方博，Derek）；
2. 项目计划：3C验证的最低标准，商标认证，宣传方案的制定，专利检索和申请；
3. action：项目流程图编制完成；
4. 供应链调研：研发提出所有零部件的要求，供应链端找到稳定的成熟的供应商
5. 产能规划：5万台/年，生命周期50万台；
6. 目标成本：不带屏幕目标成本价500元，带屏幕的成本价1500元左右；
7. 找买过产品的用户进行调研；
8. 一期：

   - 安全性：平面镜材质，玻璃材质外可以考虑PC、亚克力
   - 现有方案拆解，寻找供应商，更高级方案的电机的寻找。
9. 二期：

   - 光学设计：光学继续进行方案设计，亮度2500nits，入眼500nits
   - action：简化的最便宜的、成熟的人脸识别方案的调研
   - action：无线投屏方案调研以及成本对比。
   - 硬件接口：2路type C，是否需要HDMI in

<cite doc-id="WuuHdrl0qoA2e4xD7pQcnzeQnIf" file-type="docx" title="智能纪要：光场书写台产品-专家&amp;负责人动员会 2025年6月18日" type="doc"></cite>

### 20250606产品概念讨论会议纪要：

**Todo:**

1. **产品概念方案**<cite type="user" uid-ref="u16" user-name="武岳May"></cite>
2. **营销策略&渠道**—轻量化

   - 眼科专家技术交流；北京市区政府关系；——老板
   - **电商注册**—做好规划，周期、费用、所需资料调研<cite type="user" uid-ref="u20" user-name="崔秋阳"></cite><cite type="user" uid-ref="u21" user-name="赵梓聪Jim"></cite>；
   - **KOL 细化**—育儿、教育、近视防控、抖音直播带货资源等不同案例，视频链接等资料补齐<cite type="user" uid-ref="u20" user-name="崔秋阳"></cite><cite type="user" uid-ref="u21" user-name="赵梓聪Jim"></cite>
   - 3C认证必做，教育装备检测可选
3. **专利检索、专利申请**——注意策略，避免侵权他人，保护自己<cite type="user" uid-ref="u16" user-name="武岳May"></cite><cite type="user" uid-ref="u18" user-name="赵海娇"></cite><cite type="user" uid-ref="u19" user-name="张承承"></cite>；

   - 检索竞品、相似产品专利链接https://futurus.feishu.cn/share/base/view/shrcnNjroVut90A9AGQltdVxPYb
   - 基于产品理念、概念挖掘产品专利，提前申请
4. **注册商标**—<cite type="user" uid-ref="u16" user-name="武岳May"></cite><cite type="user" uid-ref="u18" user-name="赵海娇"></cite><cite type="user" uid-ref="u19" user-name="张承承"></cite>；IPR建议用FUTURUS。

- 重新注册需要7个月；
- 当前已注册可选择类别**第9大类 数码~~第10大类 医疗器械~~（不可用）**

  ![图片展示的是未来（北京）黑科技有限公司已注册商标信息。其中，第9大类数码类商标编号为71257144，申请号为TM2303CN，申请日期是2023年03月27日，类别为9，状态为有效，商标名称为FUTURUS，申请人是未来（北京）黑科技有限公司，提交方式为自行提交。该图片与文档中“注册商标”部分内容相关，用于说明已注册商标情况。](https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ODVmYWY5ZDA2Mjk5YmUzYWE5MGZjOGJkMDJiMTVmZGNfZjIwZjk2ZGVmMzk2NTA3YjQxNGNmZGNmMTk0MjQ5MGVfSUQ6NzUyMjAyODQ4NDQwODI3OTA0NF8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM)

  ![图片展示的是未来（北京）黑科技有限公司的商标信息。编号为47，商标名称为TM2306CN，注册号为71764263A，类别为9。商标图案为黑色不规则图形。该商标由公司自主提交，状态为有效，包含光学器械和仪器、光学玻璃、视频显示屏、全息图等类别。此图与文档中“注册商标”部分内容相关，是对已注册商标信息的呈现。](https://api3-eeft-drive.feishu.cn/space/api/box/stream/download/authcode/?code=ZWMwZjAxNjFjOWNjOGYyY2U3ZjY1MDAwMjY1NzQ0MzdfYjU1NDUwZTdmZTAxODA5ZjZiOTU3ZTUxNGZmNTU2YzlfSUQ6NzUyMjAyODQ4MDM1MzkyNzE2OV8xNzg0NTQwMjE1OjE3ODQ1NDM4MTVfVjM)
- <cite doc-id="XzfNwPBdiix8vWkvBGFcunhKnvd" file-type="wiki" title="商标" type="doc"></cite>

1. **产品名称**—利用AI取高大上的合适的<cite type="user" uid-ref="u16" user-name="武岳May"></cite>；

- <cite doc-id="XSxDdWmxVomLFHxkLDwczJw5nQb" file-type="docx" title="后续迁移至 产品中文名称库  更新" type="doc"></cite>