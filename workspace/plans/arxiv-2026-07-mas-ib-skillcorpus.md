# Case：2026-07 两篇 arXiv + OpenClaw/Hermes 路径

## A. When Do Multi-Agent Systems Help? (IB) — arXiv:2607.16133

- **问题**：MAS vs SAS 增益不一致，缺机制解释。
- **机制**：有界 relay = IB；无限带宽 MAS≡SAS；增益当 context reduction > β·relay loss。
- **实验**：5 benchmark × 3 模型尺度；relay 近充分则帮，丢信息则伤（强模型更敏感）。
- **对本桥**：保持单执行 Agent；session 并行≠MAS；handoff/卡片/history 要保任务相关字段。

## B. SkillCorpus — arXiv:2607.15557

- **问题**：SKILL.md 生态碎片冗余，实任务增益不明。
- **机制**：821k→96k；utility/robustness/safety；检索+选择；coverage + harness 双边界。
- **结果**：SkillsBench 约 +7.5pp 量级；策展与检索各贡献一部分。
- **对本桥**：skills-first + 质量门；缺覆盖就写 skill；弱 harness（不执行）先修桥。

## C. 先前细读：OpenClaw / Hermes 飞书通道

- **过程**：读源码 → 差距表 → 改造清单（P0～P3）→ 实现 → accept 测试 → 实飞媒体/health → commit。
- **教训**：对标必须落到路径与验收；「对齐 OpenClaw」= 可测行为而非名词对齐。

## D. 跨次经验（固化进 skill）

1. 全文 > 卡片  
2. 条件化增益 > 绝对口号  
3. 映射本仓 > 空泛行业建议  
4. 清单+验收 > 长文  
5. 反通胀（Agent/Skill）  
