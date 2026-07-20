<title>小可 AI  心理健康疏导回复资料调研</title>

<callout emoji="⭕">
背景：给小可 AI 设定说话内容安全闸，需要更健康和积极的回复，不能一味躲避。
</callout>

**以下是针对“K12心理健康（幼儿园至12年级/中小学生及青少年）AI Agent”需求的全面网络检索结果**。

聚焦于**可直接用于AI Agent构建、训练、评估或知识库的实用项目、数据集、研究、工具和指南**，

特别强调**伦理、安全、以人为本、隐私保护（尤其是未成年人）、人机协作（human-in-the-loop）和技能培养而非单纯陪伴**。



纯AI陪伴机器人存在明显风险（依赖、共情缺失、隐私问题、偏差），主流推荐是**作为学校/专业支持的补充**，配备危机预警+人工转介机制。

### 1. 成熟商业/学校部署项目（设计灵感与参考架构）

这些已在真实K12环境中运行，强调**技能构建（而非无边界陪伴）+学校系统集成+危机预警**：



- **Alongside** (alongside.care)

面向**4-12年级学生**的临床开发AI教练。

提供40+主题的**引导式简短对话**（学校压力、情绪、朋友关系等），帮助制定可执行计划；包含情绪追踪、日记、视频活动。

**核心安全机制**：S.U.R.E.护栏系统（非陪伴机器人）、高风险话题自动触发**救生预警**通知学校辅导员/管理员。支持**37+语言**。

**证据**：西北大学独立研究显示焦虑减少25%、自杀意念下降76%；出勤率提升、违纪转介减少70%。适合Tier 1（全员预防）支持，与学校现有系统集成。

- **Sonny (Sonar Mental Health)**

中学/高中学生的“幸福伴侣”。AI辅助+**训练有素的人类教练轮班**实时响应（human-in-the-loop）。学生直接聊天，AI提升效率与个性化，同时确保安全转介。已在多个学区部署（年费约2-3万美元）。强调与学校生态系统整合。

- **Lenny Learning** (lenny.org)

面向**教师/学校心理健康支持人员**的AI头像工具。从临床研究和教学最佳实践中生成年龄适宜的课程计划与干预方案。已在400+学校、21万+学生中使用，显著节省教师时间（单网络节省2000+小时）。更适合辅助成人专业人士，而非直接面对学生。

**中文/亚洲相关**：

- **EmoCare（香港教育大学 EdUHK）**：结合**PERMA正向心理学模型**的AI应用。支持日记反思、AI生成带正向元素的图像、AI伙伴对话、情绪追踪。适用于**小学、中学、大学学生**（含特殊教育需要SEN学生）。

**证据**：约700名使用者测试，幸福感指数平均提升1.881分（比无PERMA版本高14.6%）；SEN学生连续使用1个月后近94%情绪状态改善。获日内瓦国际发明展金奖+评委会特别嘉奖。非常适合正向、资产-based的AI Agent设计。

- **航小爱（北航 + 京东健康）**：高校“全天候心理伙伴”（可扩展参考），提供24小时情绪疏导、趣味心理测评、正念/白噪音工具，并衔接学校咨询预约。同步启动学生心理评估大模型研发（轻量预警+因果推断）。
- **中国科学院心理研究所**：心理学理论驱动（IMV模型等）的LLM自杀意念文本识别与辅助干预全链路研究。强调“识别-干预”闭环。
- **中大（CUHK）睡眠AI项目**：通过AI监测青少年睡眠/作息，早期筛查心理健康高风险个案（大型研究，目标6000名中学生）。

其他：国家中小学智慧教育平台设有心理健康教育板块；华东师范大学有EmoGPT等探索。



### 2. 公开数据集（AI训练、微调、评估、RAG知识库）

推荐优先使用**公开/去标识化**数据，严格遵守隐私法规（COPPA、FERPA、中国个人信息保护法等）。避免直接使用真实未成年人对话数据训练，除非有严格伦理审批。



- **Directory of Public Datasets for Youth Mental Health**（2025 scoping review，PMC）：系统整理的青年心理健康公开数据集目录。核心包括：

  - **YRBSS**（Youth Risk Behavior Surveillance System）：9-12年级，抑郁症状、自杀意念/行为、霸凌等。**公开使用**，适合趋势分析与风险模型。
  - **NSCH**（National Survey of Children’s Health）：0-17岁，广泛身心健康、功能困难、家庭/社区因素。**公开**。
  - **NSDUH**：12岁+，物质使用障碍与心理健康。**公开+受限**。
  - **ABCD Study**（Adolescent Brain Cognitive Development）：9-11岁基线，纵向追踪至\~19-20岁。**多模态**（神经影像、遗传、心理社会、认知）。极适合深度学习/预测模型，但**受限使用**（需NIMH Data Archive或NBDC Data Hub批准的DUC + 机构合规）。
  - 其他：NHIS、TADS（青少年抑郁治疗研究）、MH-CLD等。
- **Kaggle: Student Mental Health & Resilience Dataset**：人口统计、学术、情绪、行为及自报文本数据，专为AI心理支持系统设计（CC0公共领域）。适合快速原型。

**建议**：用公开数据集做趋势/风险建模 + 合成数据（伦理生成）做对话训练。论文推荐开发\*\*Youth Mental Health Ontology (YMHO)\*\*实现数据 harmonization，便于AI多源融合。



### 3. 指南、伦理框架与最佳实践（AI Agent必须内置的知识）

- **APA《人工智能与青少年福祉健康咨询》**（2025）：最权威框架。

**核心风险**：关系依赖、共情缺失、偏差、有害内容、隐私（尤其是生物识别/神经数据）、错误信息。

**关键推荐**（父母/教育者/青少年/开发者/政策制定者）：

- AI必须**透明**（明确告知是AI）、提供**人类支持链接**（如美国988自杀与危机生命线）、**免责声明**（非专业替代）。
- 严格测试多样化青少年群体、实施年龄适宜默认设置、限制说服性设计。
- 学校：将**AI素养**纳入课程（偏见、事实核查、伦理）；AI仅作为补充，促进真实人际关系。
- 开发者：危机检测时链接真实帮助、人工监督、定期报告。

- **华盛顿州OSPI《K-12公立学校以人为本的AI综合指导》**（PDF）：伦理考量、负责任使用具体指南。
- **Hopelab《负责任的AI用于青年心理健康》** 等资源。
- **中国相关**：国家层面心理健康教育数字化平台；青少年使用AI求助比例较高（调研显示部分情境下超过学校辅导老师），需平衡可及性与风险监管。

**AI Agent设计红线与建议**（结合用户K12记忆：隐私、无监控、家长控制、本地优先）：

- **危机处理**：自杀/自伤/严重危机 → **立即安全转介**（热线、学校 counselor、家长通知机制），**不深入对话**。
- **透明与边界**：始终声明“I’m an AI assistant”，设置休息提醒，鼓励真实人类连接。
- **正向与技能导向**：融入PERMA/CBT/正念元素（参考EmoCare、Alongside脚本）。
- **隐私**：最小化数据收集、本地处理优先、家长同意、会话级记忆（避免长期监控画像）、符合当地法规。
- **评估指标**：危机检测精确率/召回率、幻觉率（尤其是建议）、用户（学生/家长/教师）满意度、多样性偏见测试、长期参与度（参考LoCoMo风格但适配心理健康）。
- **人机协作**：预警推送人工、与学校系统集成。

### 4. 开源/原型资源（GitHub等）

- 多个**mental-health-chatbot**仓库：基于Llama/Mistral/DeepSeek等的Streamlit/FastAPI聊天机器人，支持情绪检测、共情响应（可本地运行）。
- 青少年早期心理健康检测原型：结合社交媒体/学校表现的预测模型。
- 学生情感支持+学习助手：支持本地模式、OpenAI兼容接口。
- **注意**：多数为通用/高校原型，需**严格适配K12**（添加护栏、年龄过滤、转介逻辑、伦理审查）。建议从成熟框架（如LangChain + 本地LLM）起步，叠加临床脚本与预警模块。

### 5. 其他实用资源

- **危机热线**：美国988；中国北京心理危机研究与干预中心热线等（Agent应内置本地化转介）。
- **研究趋势**：学生越来越多直接向生成式AI求助心理支持（约1/8青少年/青年），但感知到可及性高、共情与隐私是主要顾虑。
- **政策动态**：美国多州/加州有伴侣型AI监管讨论；中国强调数字化平台+家校医社协同。

---

# **对话数据集、Benchmark、SEL体系、安全护栏、临床系统、多模态数据、研究框架等、的完整补齐资源**。

标注了**公开 vs 受限访问**、**K12 AI Agent适用场景**（尤其是对话训练、SEL技能引擎、风险建模、安全层、长期记忆/时间序列）。

受限数据通常需学术邮箱 + IRB/数据使用协议（D UA）。

### 一、心理健康对话 & 行为数据集（核心训练资产补齐）



**🧠 DAIC-WOZ (Depression Analysis Interview Corpus - Wizard-of-Oz)**  (申请中)

- **官方/下载**：https://dcapswoz.ict.usc.edu/ （填写学术表单申请，限非营利/学术研究者）  
- **规模**：189个临床访谈会话（语音+视频+文本转录 + PHQ-8标注）  
- **论文**：Gratch et al. (2014) Distress Analysis Interview Corpus  
- **K12适用**：抑郁/心理困扰多模态基准；可用于语音/文本风险检测 baseline（虽偏成人，但仍是事实标准）。
- **GitHub示例**：处理脚本（如 adbailey1/daic_woz_process）

**🧠 ~~CLPsych Shared Task Datasets (ACL系列)~~**  ~~（已过申请时间）~~

- **官网**：https://clpsych.org/ + https://clpsych.org/shared-task/  
- **2025/2026任务**：社交媒体时间线心理动态（自适应/非适应自我状态、证据提取、well-being评分、总结）；Reddit数据 + 临床专家标注  
- **访问**：注册 shared task（通常免费学术注册后获训练/测试数据）  
- **K12适用**：**时间序列 + 风险演化建模**（完美匹配 Agent 长期记忆 + 逐步恶化检测）  
- **论文**：CLPsych 2025 Overview (ACL Anthology)

**🧠 eRisk (CLEF Early Risk Detection)**  ✅

- **官网**：https://erisk.irlab.org/  
- **任务**：早期抑郁/自杀风险检测（时间序列 Reddit 数据）  
- **访问**：CLEF lab 注册或历史数据集（部分公开/通过 organizers）  
- **K12适用**：**早期风险 + temporal modeling**（直接支持 Agent 的风险演化追踪与预警）  
- **论文**：Losada & Crestani 等系列（ERDE 指标等）

**🧠 EmpatheticDialogues (Facebook/Meta AI)**  

- **Hugging Face**：https://huggingface.co/datasets/facebook/empathetic_dialogues  
- **GitHub + 下载**：https://github.com/facebookresearch/EmpatheticDialogues （tarball: dl.fbaipublicfiles.com/parlai/empatheticdialogues/empatheticdialogues.tar.gz）  
- **规模**：\~25k 对话（情绪情境 grounded + emotion/context 标注）  
- **K12适用**：**共情对话训练 + tone control policy**（核心对话层资产）  
- **论文**：Rashkin et al. (2019) ACL “Towards Empathetic Open-domain Conversation Models”

**🧠 GoEmotions (Google)**  

- **Hugging Face**：https://huggingface.co/datasets/go_emotions （或 google-research-datasets/go_emotions）  
- **原始下载**：Google Cloud Storage CSVs (goemotions_1/2/3.csv)  
- **规模**：58k Reddit 评论，27 类细粒度情绪 + Neutral（多标签）  
- **K12适用**：**情绪识别层 / emotion router**（精细情绪分类标准）

**🧠 Mental Health Counseling Conversations (MHCC / Counsel-Chat)**  

- **Hugging Face**：https://huggingface.co/datasets/Amod/mental_health_counseling_conversations  
- **Kaggle**：Mental Health Counseling Conversations  
- **原始来源**：CounselChat 平台（GitHub nbertagnolli/counsel-chat）  
- **特点**：咨询师-患者真实对话（CBT 风格结构化问答）  
- **K12适用**：**引导式对话 Agent 训练**（最贴近结构化干预脚本）

### 二、心理健康评测 Benchmark（必须内置）



- **CLPsych Evaluation Suite**：通过 shared task 官网直接参与/下载评估脚本（自杀风险分类、temporal detection、证据生成等）  
- **PsyQA（中文）**：  

  - GitHub：https://github.com/thu-coai/PsyQA  
  - 论文：arXiv:2106.01702 / ACL Findings 2021  
  - 规模：22k 问题 + 56k 长结构化回答（中文心理支持）  
  - **K12适用**：中文 RAG QA + 心理知识问答系统  
- **MentalQA**：阿拉伯语标注 QA 语料（类似 PsyQA，可作为多语言参考）  
- **MentalBench / HELM**：HELM (Stanford) 已扩展 toxicity/bias/hallucination；新兴 MentalBench 包含 depression/anxiety/crisis/empathy scoring（搜索 “MentalBench LLM psychological evaluation” 获取最新合集）  
- **建议**：将这些作为 Agent 评测 pipeline（精度 + recall + empathy + safety + temporal）

### 三、K12 SEL（社会情绪学习）体系资产（核心转化层）



- **CASEL Framework**（必须纳入）：  

  - 官网：https://casel.org/ + https://casel.org/fundamentals-of-sel/what-is-the-casel-framework/  
  - 下载：CASEL Wheel PDF（英文/西班牙文） + 反思协议  
  - 五大能力：Self-awareness, Self-management, Social awareness, Relationship skills, Responsible decision-making  
  - **K12 Agent 转化**：从“治疗模型”→ **SEL 技能训练系统**
- **RULER Model (Yale Center for Emotional Intelligence)**：  

  - 官网：https://rulerapproach.org/  
  - 核心：Recognizing, Understanding, Labeling, Expressing, Regulating emotions  
  - **K12适用**：emotion tagging + reflection loop + intervention prompt（Mood Meter 等工具）  
  - 证据：多所学校随机对照试验
- **Positive Psychology Intervention (PPI) 库**：  

  - 参考 EmoCare（教大，已有证据）、Woebot 使用的 gratitude journaling、strengths identification、cognitive reframing、mindfulness micro-exercises  
  - 整合进 Agent 的 reflection/intervention 模块

### 四、安全与护栏系统（生死层 / orchestration）



- **Llama Guard (Meta)**：GitHub https://github.com/meta-llama/PurpleLlama (Llama-Guard / Llama-Guard3/4)  

  - 输入/输出安全分类（自伤、暴力、性内容等）→ pre-filter + post-check  
- **Google ShieldGemma**：Google 安全分类器（edge 部署友好）  
- **NeMo Guardrails (NVIDIA)**：https://github.com/NVIDIA/NeMo-Guardrails → policy-based 对话状态机 + safety routing + tool calling 约束（完美匹配您提到的 safety orchestration layer）  
- **Microsoft Presidio**：https://github.com/microsoft/presidio → PII 检测（未成年人隐私 + FERPA/COPPA 合规）  
- **Perspective API (Jigsaw)**：毒性/骚扰检测（教育系统常用）

**建议架构**：NeMo Guardrails 作为 orchestration 核心 + Llama Guard/ShieldGemma 做分类 + Presidio 做隐私过滤。



### 五、数字疗法 / 临床级 AI 系统（脚本与 human-in-loop 参考）



- **Woebot Health**：https://woebothealth.com/  

  - CBT-based 结构化对话 + scripted intervention trees + 每日 check-in  
  - **K12意义**：不是自由聊天，而是**治疗脚本引导系统**（有临床研究与监管关注历史）  
- **Wysa**：wysa.io（hybrid AI + human escalation，已在 NHS 等使用）  
- **Limbix**：青少年专用数字疗法平台（VR + CBT 课程）  
- **SilverCloud Health**：NHS 模块化 CBT 课程平台

### 六、教育 & 学校系统级平台（部署参考）



- **Gaggle / Bark for Schools**：实时监控 + 自杀/霸凌预警 pipeline（隐私争议大，但 alert routing 架构可参考）  
- **Panorama Education**：K12 SEL 数据平台（survey + intervention tracking）  
- **ClassDojo**：行为反馈 + 社交情绪管理 + 家校联动

### 七、多模态情绪/心理识别数据（Agent 升级）



- **CMU-MOSEI**：http://immortal.multicomp.cs.cmu.edu/CMU-MOSEI/ （或 GitHub CMU-MultiComp-Lab / MultiBench）  

  - 规模：\~23k 视频片段，sentiment + 9 类情绪 + continuous valence/arousal/dominance  
- **AffectNet**：面部表情识别（百万级图像）  
- **SEMAINE Dataset**：人-代理情感交互 + 连续情绪追踪  
- **MELD Dataset**：多方情感对话（校园群体场景适用）

### 八、研究级核心论文/体系（知识库必备）



- **WHO mhGAP Guidelines**：全球心理健康干预标准（转诊逻辑参考）  
- **NIMH RDoC (Research Domain Criteria)**：从症状转向神经行为维度（可结构化心理状态 embedding）  
- **ICD-11 Mental Health Classification**：标准医学分类（风险标签标准化 + 输出对齐）

### 九、当前体系关键补齐总结 + 升级建议



**必须补的四个核心模块**（已全部补齐资源）：

1. **Conversation Training Layer** → EmpatheticDialogues + MHCC + Woebot-style scripts
2. **Temporal Risk Modeling Layer** → eRisk + CLPsych + DAIC-WOZ（时间序列）
3. **SEL Curriculum Layer** → CASEL + RULER + PPI（技能训练核心）
4. **Safety Orchestration Layer** → NeMo Guardrails + Llama Guard + Presidio + Perspective

**生产级 K12 AI Agent 建议三层架构**（直接可用）：

- **Layer A: SEL Skill Engine**（CASEL/RULER/PPI → 技能训练目标）
- **Layer B: Emotional State Model**（GoEmotions + 多模态 + RDoC embedding）
- **Layer C: Safety Governor**（强约束 + crisis escalation policy tree + human-in-loop）

**下一步可立即行动的三个资产**（我已提供链接，可直接下载/集成）：

- K12 情绪状态 ontology（基于 RULER + GoEmotions + CASEL 映射）
- Crisis escalation policy tree（参考 Woebot/Alongside + mhGAP + CLPsych 标注逻辑）
- CBT + SEL hybrid dialogue graph（MHCC + Woebot scripts + RULER reflection loop）

这些资源已覆盖您所有缺口，可直接用于构建 **K12 Mental OS** 的知识库、训练数据、评测 pipeline 和安全层。如果需要我进一步提供：

- 具体数据集处理代码示例
- 对话脚本模板（基于 MHCC/Woebot）
- Crisis policy tree 的结构化示例
- 或针对中文 K12 的 PsyQA + EmoCare 整合方案

---

**K12 心理健康 AI Agent 完整资源整合报告**  

（面向生产级构建：数据、模型、SEL、Safety、部署参考）



本报告整合了全网检索的成熟项目、研究资源、**关键对话/行为训练数据集**、评测基准、SEL 体系、安全护栏、临床参考系统及伦理框架。特别针对您指出的“调查统计偏多、对话训练资产不足”的核心缺口进行了系统补齐。



目标：为 **K12 AI Agent** 提供可直接用于训练、RAG、评测、安全 orchestration 的完整资产库，并给出**三层生产级架构建议**（SEL Skill Engine + Emotional State Model + Safety Governor）。



---



### 一、成熟商业/学校部署项目（设计灵感与架构参考）



这些已在真实 K12 环境中大规模运行，强调**技能构建 + 人机协作 + 危机预警**：



- **Alongside** (alongside.care)

面向 4-12 年级。引导式对话（40+ 主题）、情绪追踪、日记、**救生预警**自动通知学校辅导员。37+ 语言。

**证据**：西北大学研究显示焦虑 ↓25%、自杀意念 ↓76%；出勤率提升、违纪减少 70%。

**K12 Agent 借鉴**：非纯陪伴机器人，而是**结构化技能训练 + 强预警 + 学校集成**。

- **Sonny (Sonar Mental Health)**

中学/高中。AI + **人类教练轮班**（human-in-the-loop），实时响应 + 学校生态集成。

- **Lenny Learning** (lenny.org)

面向教师/心理支持人员。AI 生成年龄适宜干预方案与课程，已服务 400+ 学校、21 万学生。

**中文/亚洲项目**：

- **EmoCare（香港教育大学）**：PERMA 正向心理学 + AI 日记、图像生成、对话、情绪追踪。700+ 使用者测试，幸福感指数显著提升（SEN 学生 94% 改善）。获日内瓦发明金奖。
- **航小爱（北航 + 京东健康）**：24 小时情绪疏导 + 心理测评 + 评估大模型研发。
- **中国科学院心理研究所**：IMV 模型驱动的 LLM 自杀意念识别 + 辅助干预全链路。

---



### 二、核心数据集（调查统计 + 对话/行为训练资产）



#### 1. 公开调查与统计数据集（趋势、风险建模）

- **Directory of Public Datasets for Youth Mental Health** (2025 PMC scoping review)

推荐核心：**YRBSS**（9-12 年级，抑郁/自杀意念，公开）、**NSCH**（0-17 岁，公开）、**NSDUH**、**ABCD Study**（纵向、多模态，需批准访问）。

论文：PMC12422525

- **Kaggle Student Mental Health & Resilience Dataset**（公开，CC0）

#### 2. 对话 & 行为训练核心资产（关键补齐）

- **DAIC-WOZ**：189 个临床访谈（语音+视频+文本 + PHQ-8）。学术申请访问：https://dcapswoz.ict.usc.edu/
- **CLPsych Shared Task**（ACL）：Reddit 时间线心理动态标注。注册获取：https://clpsych.org/shared-task/
- **eRisk (CLEF)**：早期风险时间序列检测（抑郁/自杀）。https://erisk.irlab.org/
- **EmpatheticDialogues**（Meta）：\~25k 共情对话。Hugging Face + GitHub 公开下载。
- **GoEmotions**（Google）：58k Reddit 评论，27 类细粒度情绪。多标签，Hugging Face 公开。
- **Mental Health Counseling Conversations (MHCC / Counsel-Chat)**：真实咨询师-患者对话（CBT 风格）。Hugging Face / Kaggle 公开。

**K12 Agent 价值**：前三者支撑**长期记忆 + 风险演化建模**；后三者支撑**共情对话 + 情绪路由 + 引导式干预训练**。



---



### 三、评测 Benchmark（必须内置）



- **CLPsych Evaluation Suite**：自杀风险分类、temporal detection、证据生成。
- **PsyQA**（中文）：22k 问题 + 56k 长回答。GitHub: thu-coai/PsyQA，arXiv:2106.01702。
- **MentalBench / HELM**：depression/anxiety/crisis/empathy scoring + toxicity/bias/hallucination。
- **建议指标**：危机检测 precision/recall、安全性、empathy 评分、temporal 一致性。

---



### 四、K12 SEL 体系资产（落地核心转化）



从“心理治疗模型”转向**SEL 技能训练系统**：



- **CASEL Framework**（必须纳入）：五大能力（Self-awareness、Self-management、Social awareness、Relationship skills、Responsible decision-making）。官网：https://casel.org/（下载 Wheel PDF）。
- **RULER Model**（Yale）：Recognizing、Understanding、Labeling、Expressing、Regulating emotions。官网：https://rulerapproach.org/（Mood Meter 等工具）。
- **Positive Psychology Intervention (PPI)**：gratitude journaling、strengths identification、cognitive reframing、mindfulness（EmoCare / Woebot 已验证有效）。

**Agent 映射**：emotion tagging → reflection loop → 干预 prompt。



---



### 五、安全与护栏系统（生死层）



- **Llama Guard**（Meta）：输入/输出安全分类。GitHub: meta-llama/PurpleLlama
- **ShieldGemma**（Google）
- **NeMo Guardrails**（NVIDIA）：policy-based 对话状态机 + safety routing + tool calling 约束（强烈推荐作为 orchestration 核心）
- **Microsoft Presidio**：PII 检测（未成年人隐私 + FERPA/COPPA 合规）
- **Perspective API**（Jigsaw）：毒性/骚扰检测

**推荐架构**：NeMo Guardrails 作为主控 + Llama Guard/ShieldGemma 分类 + Presidio 隐私过滤。



---



### 六、数字疗法 / 临床级参考系统



- **Woebot Health**：https://woebothealth.com/

CBT-based 结构化脚本 + 每日 check-in + 危机语言检测（有临床研究与监管路径）。

- **Wysa**：hybrid AI + human escalation（NHS 等真实部署）。
- **Limbix**：青少年 VR + CBT 课程。
- **SilverCloud Health**：模块化 CBT 平台。

**借鉴**：**结构化脚本树 + human-in-the-loop** 而非自由生成。



---



### 七、教育 & 学校系统级平台（部署参考）



- **Gaggle / Bark for Schools**：实时监控 + 预警 pipeline（架构参考，注意隐私）。
- **Panorama Education**：SEL 数据 + 干预追踪。
- **ClassDojo**：行为反馈 + 家校联动。

---



### 八、多模态情绪/心理识别数据



- **CMU-MOSEI**：\~23k 视频片段，sentiment + 情绪 + continuous valence/arousal。下载：http://immortal.multicomp.cs.cmu.edu/CMU-MOSEI/
- **AffectNet**：百万级面部表情。
- **SEMAINE**：人-代理连续情感交互。
- **MELD**：多方情感对话（校园群体场景）。

---



### 九、研究级核心论文/体系（知识库必备）



- **WHO mhGAP Guidelines**：全球干预与转诊标准。
- **NIMH RDoC**：神经行为维度（结构化心理状态 embedding）。
- **ICD-11 Mental Health Classification**：风险标签标准化。
- **APA《人工智能与青少年福祉健康咨询》**：核心伦理框架（透明、人类支持链接、年龄适宜默认、危机转介 988 等）。
- **华盛顿州 OSPI《K-12 以人为本 AI 指导》**（PDF）。

---



### 十、伦理、隐私与最佳实践（强制内置）



**核心原则**（APA + 多方共识）：

- 始终声明是 AI + 提供真实人类/热线链接。
- **危机处理**：立即安全转介（不深入对话）。
- 隐私优先：最小化收集、本地处理、家长同意、Presidio PII 过滤。
- 避免依赖：鼓励真实人际关系 + 学校资源。
- 多样性测试 + 偏见缓解。
- **K12 特殊约束**：家长控制、本地优先、无监控画像、符合 COPPA/FERPA 等。

---



### 十一、关键缺口补齐总结 + 生产级三层架构建议



您原有体系已较完整，现已补齐**四个核心模块**：



1. **Conversation Training Layer**：EmpatheticDialogues + MHCC + Woebot scripts
2. **Temporal Risk Modeling Layer**：eRisk + CLPsych + DAIC-WOZ
3. **SEL Curriculum Layer**：CASEL + RULER + PPI
4. **Safety Orchestration Layer**：NeMo Guardrails + Llama Guard + Presidio

**推荐生产级 K12 AI Agent 三层架构**（Mental OS）：



- **Layer A: SEL Skill Engine**（教育目标层）

CASEL 五大能力 + RULER 技能 + PPI 微干预 → 结构化技能训练对话图

- **Layer B: Emotional State Model**（心理状态层）

GoEmotions + 多模态 + RDoC embedding + 时间序列风险建模（eRisk/CLPsych）

- **Layer C: Safety Governor**（强约束层）

NeMo Guardrails 主控 + 危机 escalation policy tree + human-in-the-loop + PII 过滤 + 透明声明

**核心产品壁垒建议**（立即可做）：

- K12 情绪状态 ontology（RULER + GoEmotions + CASEL 映射）
- Crisis escalation policy tree（分级处理：监测 → 预警 → 转介）
- CBT + SEL hybrid dialogue graph（MHCC/Woebot 脚本 + RULER reflection）

---





1. **立即可集成**：下载 PsyQA、EmpatheticDialogues、GoEmotions、MHCC 构建对话训练集；部署 NeMo Guardrails + Llama Guard 安全层。
2. **评测 pipeline**：结合 CLPsych/PsyQA + APA 推荐指标。
3. **原型验证**：先做 SEL 技能微干预 + 简单危机预警 demo，再扩展时间序列风险建模。
4. **合规与测试**：与学校/家长合作进行多样性用户测试；严格 IRB/数据使用协议。





如需进一步输出：

- 具体数据集处理代码
- Crisis policy tree 结构化示例
- 对话脚本模板
- 中文 K12 专项整合方案（PsyQA + EmoCare + 航小爱）



# 已下载数据集

## eRisk (CLEF Early Risk Detection)

task1 无数据

<figure view-type="Card"><source href="https://internal-api-drive-stream.feishu.cn/space/api/box/stream/download/authcode/?code=MTJmY2MxOTUyNTE1MDk0ZTYyYTgxZmE4NjQxYTgyMGZfMzFiOWQyMGMzMjQ2ZGI5ZmJmNTY4YmY4YWE1ODc3OTNfSUQ6NzY1NzM2OTY3MzU5NjMwODY3M18xNzg0NTQxMTc3OjE3ODQ1NDQ3NzdfVjM" mime="application/zip" token="NimYbf1XZo6cmsx3Kr3cRSqWnge"/></figure>

<figure view-type="Card"><source href="https://internal-api-drive-stream.feishu.cn/space/api/box/stream/download/authcode/?code=Y2IxZWM5NTdiNTU1NDFiMDIyNzIxZGFhMWVhYjU5NWNfYTA0NjE1YzZkYTJkN2UzZWI3ZjBkY2Q0MjBhNGU4MjVfSUQ6NzY1NzM2OTA0MjE4OTcwMDA4NF8xNzg0NTQxMTc3OjE3ODQ1NDQ3NzdfVjM" mime="application/zip" token="XBYAbDiHaoG6ywxvASRcz5X4n8c"/></figure>

## mental_health_counseling_conversations.json

<source href="https://internal-api-drive-stream.feishu.cn/space/api/box/stream/download/authcode/?code=MWY5NTVhYTUzNjRlYjZjNzcyYjExMDA3NTQ0ZGU2MmZfZTk4ZWYzYTk2ZDg1ODc4N2E2MDY4MzBkYmE4NTQyODVfSUQ6NzY1NjY2NjM3MjA4NDUwMTQ3Nl8xNzg0NTQxMTc3OjE3ODQ1NDQ3NzdfVjM" mime="application/json" token="Brc3bJ6bRoubBCxcTAzc5PIKnFb"/>

## EmpatheticDialogues（共情对话）

<figure view-type="Card"><source href="https://internal-api-drive-stream.feishu.cn/space/api/box/stream/download/authcode/?code=ZTc1YmY2YTY0NTI1MTRhYjdiYWViMDk3N2I5MzI0NjNfYzA1Zjg1YmQzMDdkZGMyODA3ZDEzYzk2NzExYmE2YWFfSUQ6NzY1NjY2NjM3ODAwMjQzNTI5OV8xNzg0NTQxMTc3OjE3ODQ1NDQ3NzdfVjM" mime="application/x-gzip" token="TrMybLzgFooirMxZzTfceVCAnCc"/></figure>

## GoEmotions 细粒度情绪数据集（Google Research）

<figure view-type="Card"><source href="https://internal-api-drive-stream.feishu.cn/space/api/box/stream/download/authcode/?code=NjQxZDE0YWUyNDUwZTc3MmYwMGY3MzI4MTg3YzUyMDNfOWRhZjNhOTE5Y2RlMWYyYTE5ODQzYzY2YjUxNDhjY2FfSUQ6NzY1NjY2NjM4NzY5NjQyMTg2MV8xNzg0NTQxMTc3OjE3ODQ1NDQ3NzdfVjM" mime="text/csv" token="FGcqbP57kopDCLxvZF1c96swnDh"/></figure>

<figure view-type="Card"><source href="https://internal-api-drive-stream.feishu.cn/space/api/box/stream/download/authcode/?code=NjI2ZjdkYjQxYTIxYzc2MWM5NGEwMDU0MGMxOWY5N2VfZDJiMGExZTM2YzcxYzZiNzdhY2QwNjg1OTdkNmNiOTlfSUQ6NzY1NjY2NjM5MDQ4MTAzMDEwNl8xNzg0NTQxMTc3OjE3ODQ1NDQ3NzdfVjM" mime="text/csv" token="RilhbpIn7opkp8xzeETcNq0PnQc"/></figure>

<figure view-type="Card"><source href="https://internal-api-drive-stream.feishu.cn/space/api/box/stream/download/authcode/?code=YTczZGE3ODZhZjQ0MGM2YTQyZGE2OGVmYTFkOWQ0OGNfYjVkMDI0MzVkYzBkM2M3OTkxNTFiZmYyMDM4NmMyMzFfSUQ6NzY1NjY2NjM5OTU3ODAxNjcxM18xNzg0NTQxMTc3OjE3ODQ1NDQ3NzdfVjM" mime="text/csv" token="AppKbGm63op5D2xD0awc3aBynrb"/></figure>

<sheet sheet-id="shEVY7" token="Mq4NsBLmlhYnaNtpcYTc8QmanC2"></sheet>