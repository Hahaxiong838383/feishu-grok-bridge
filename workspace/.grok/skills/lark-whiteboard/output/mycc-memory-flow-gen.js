#!/usr/bin/env node
// MyCC Memory & Context Flow V2 — 聚焦记忆调用和上下文处理
// 混合布局：左侧存储层 + 中间生命周期 + 右侧后台进化

const W = 1800;

// ═══════════════════════════════════════════
// 色板定义
// ═══════════════════════════════════════════
const C = {
  blue:   { fill: '#F0F4FC', border: '#5178C6' },
  purple: { fill: '#EAE2FE', border: '#8569CB' },
  green:  { fill: '#DFF5E5', border: '#509863' },
  yellow: { fill: '#FEF1CE', border: '#D4B45B' },
  red:    { fill: '#FEE3E2', border: '#D25D5A' },
  dark:   { fill: '#1F2329', border: '#1F2329', text: '#FFFFFF' },
  gray:   { fill: '#F8F9FA', border: '#DEE0E3' },
  line:   '#BBBFC4',
  accent: '#8569CB',
};

// ═══════════════════════════════════════════
// 辅助函数
// ═══════════════════════════════════════════
function numBadge(num, color) {
  return [{ content: num, bold: true, fontSize: 22, color }];
}

function card(id, num, title, desc, color, w = 200) {
  return {
    type: 'frame', id, width: w, height: 'fit-content',
    layout: 'vertical', gap: 2, padding: [6, 10, 10, 10],
    alignItems: 'center', justifyContent: 'center',
    fillColor: '#FFFFFF', borderColor: color.border, borderWidth: 2, borderRadius: 8,
    children: [
      { type: 'text', width: 'fill-container', height: 'fit-content',
        text: numBadge(num, color.border), textAlign: 'center' },
      { type: 'text', width: 'fill-container', height: 'fit-content',
        text: [{ content: title + '\n', bold: true, fontSize: 13, color: '#1F2329' },
               { content: desc, fontSize: 11, color: '#646A73' }],
        textAlign: 'center' },
    ]
  };
}

function sectionTitle(text, color) {
  return {
    type: 'text', width: 'fill-container', height: 'fit-content',
    text: [{ content: text, bold: true, fontSize: 18, color }],
    textAlign: 'center',
  };
}

function label(text, w = 'fit-content') {
  return {
    type: 'text', width: w, height: 'fit-content',
    text, fontSize: 12, textColor: '#646A73', textAlign: 'center',
  };
}

// ═══════════════════════════════════════════
// 区域 A：记忆三层存储（左侧竖栏）
// ═══════════════════════════════════════════
const storageColumn = {
  type: 'frame', id: 'storage', width: 340, height: 'fit-content',
  layout: 'vertical', gap: 16, padding: 20,
  fillColor: C.gray.fill, borderColor: C.gray.border, borderWidth: 2, borderRadius: 12,
  children: [
    sectionTitle('记忆三层存储', '#1F2329'),
    // Resource 层
    {
      type: 'frame', id: 'store-resource', width: 'fill-container', height: 'fit-content',
      layout: 'vertical', gap: 8, padding: 14,
      fillColor: C.blue.fill, borderColor: C.blue.border, borderWidth: 2, borderRadius: 8,
      children: [
        { type: 'text', width: 'fill-container', height: 'fit-content',
          text: [{ content: 'Resource 层（24h流水）', bold: true, fontSize: 14, color: C.blue.border }],
          textAlign: 'center' },
        card('s-recent', 'R1', 'RECENT_EVENTS.md', '24h滚动事件流\nLSTM实时写入门', C.blue, 'fill-container'),
      ]
    },
    // Item 层
    {
      type: 'frame', id: 'store-item', width: 'fill-container', height: 'fit-content',
      layout: 'vertical', gap: 8, padding: 14,
      fillColor: C.purple.fill, borderColor: C.purple.border, borderWidth: 2, borderRadius: 8,
      children: [
        { type: 'text', width: 'fill-container', height: 'fit-content',
          text: [{ content: 'Item 层（原子事实库）', bold: true, fontSize: 14, color: C.purple.border }],
          textAlign: 'center' },
        card('s-items', 'I1', 'memory-items.md', '509行 | 20+命名空间\n#base + →Δ 残差版本链', C.purple, 'fill-container'),
        card('s-vectors', 'I2', 'memory-vectors.json', 'Qwen3-Embed 512维\n274条向量索引', C.purple, 'fill-container'),
      ]
    },
    // Category + Profile 层
    {
      type: 'frame', id: 'store-cat', width: 'fill-container', height: 'fit-content',
      layout: 'vertical', gap: 8, padding: 14,
      fillColor: C.green.fill, borderColor: C.green.border, borderWidth: 2, borderRadius: 8,
      children: [
        { type: 'text', width: 'fill-container', height: 'fit-content',
          text: [{ content: 'Category + Profile 层', bold: true, fontSize: 14, color: C.green.border }],
          textAlign: 'center' },
        card('s-memory', 'C1', 'MEMORY.md', '高层索引\n项目指针+状态', C.green, 'fill-container'),
        card('s-profile', 'C2', 'user-profile.md', 'v5.6 动态画像\n每周自动重建', C.green, 'fill-container'),
        card('s-status', 'C3', 'status.md', '当前焦点/系统状态\n每30min自动刷新', C.green, 'fill-container'),
      ]
    },
    // 辅助存储
    {
      type: 'frame', width: 'fill-container', height: 'fit-content',
      layout: 'vertical', gap: 8, padding: 14,
      fillColor: C.yellow.fill, borderColor: C.yellow.border, borderWidth: 2, borderRadius: 8,
      borderWidth: 0,
      children: [
        { type: 'text', width: 'fill-container', height: 'fit-content',
          text: [{ content: '辅助存储', bold: true, fontSize: 14, color: C.yellow.border }],
          textAlign: 'center' },
        card('s-blackboard', 'A1', 'blackboard.md', 'GWT多Agent共享状态', C.yellow, 'fill-container'),
        card('s-tasklog', 'A2', 'task-log.md', '任务执行记录\nfriction_skill × token', C.yellow, 'fill-container'),
        card('s-traj', 'A3', 'trajectories/*.jsonl', '完整执行轨迹\nplan/decision/friction', C.yellow, 'fill-container'),
      ]
    },
  ]
};

// ═══════════════════════════════════════════
// 区域 B：Session 生命周期（中间主区）
// ═══════════════════════════════════════════

// B1: 冷启动注入
const coldStart = {
  type: 'frame', id: 'cold-start', width: 'fill-container', height: 'fit-content',
  layout: 'vertical', gap: 12, padding: 16,
  fillColor: C.blue.fill, borderColor: C.blue.border, borderWidth: 2, borderRadius: 12,
  children: [
    sectionTitle('1 冷启动注入（Session 开始）', C.blue.border),
    // 始终注入
    {
      type: 'frame', width: 'fill-container', height: 'fit-content',
      layout: 'vertical', gap: 8, padding: 12,
      fillColor: '#FFFFFF', borderColor: C.blue.border, borderWidth: 2, borderRadius: 8,
      borderDash: 'dashed',
      children: [
        { type: 'text', width: 'fill-container', height: 'fit-content',
          text: [{ content: '始终注入（Hooks自动 + cc必读）', bold: true, fontSize: 13, color: C.blue.border }],
          textAlign: 'left' },
        {
          type: 'frame', width: 'fill-container', height: 'fit-content',
          layout: 'horizontal', gap: 10, padding: 0, alignItems: 'stretch',
          borderWidth: 0,
          children: [
            card('cs1', '1', 'status.md', 'Hooks自动注入\n焦点+系统状态', C.blue, 'fill-container'),
            card('cs2', '2', 'user-profile.md', 'Hooks自动注入\n用户画像', C.blue, 'fill-container'),
            card('cs3', '3', 'RECENT_EVENTS', 'cc必读\n24h上下文', C.blue, 'fill-container'),
            card('cs4', '4', '[user/*]类别', '始终注入\n偏好/方法论/规则', C.blue, 'fill-container'),
            card('cs5', '5', '[agent/*]类别', '始终注入\n技能/踩坑记录', C.blue, 'fill-container'),
          ]
        }
      ]
    },
    // 关键词匹配注入
    {
      type: 'frame', width: 'fill-container', height: 'fit-content',
      layout: 'vertical', gap: 8, padding: 12,
      fillColor: '#FFFFFF', borderColor: C.purple.border, borderWidth: 2, borderRadius: 8,
      borderDash: 'dashed',
      children: [
        { type: 'text', width: 'fill-container', height: 'fit-content',
          text: [{ content: '按需注入（用户首条消息触发三路检索）', bold: true, fontSize: 13, color: C.purple.border }],
          textAlign: 'left' },
        {
          type: 'frame', width: 'fill-container', height: 'fit-content',
          layout: 'horizontal', gap: 10, padding: 0, alignItems: 'stretch',
          borderWidth: 0,
          children: [
            card('cs6', '6', '关键词正则', '确定性匹配\n飞书→[project/技术-飞书]', C.purple, 'fill-container'),
            card('cs7', '7', 'TF-IDF余弦', '模糊匹配+2类别\n长短文本鲁棒', C.purple, 'fill-container'),
            card('cs8', '8', '向量语义检索', 'Qwen3-Embed\n泛化"bot API"↔"飞书机器人"', C.purple, 'fill-container'),
            card('cs9', '9', 'RRF融合排序', '三路合并\n注入Top匹配类别', C.purple, 'fill-container'),
          ]
        },
        { type: 'text', width: 'fill-container', height: 'fit-content',
          text: [{ content: 'L0概览（~400 token）始终注入 — 让cc知道存在哪些project记忆类别', fontSize: 11, color: '#646A73' }],
          textAlign: 'center' },
      ]
    },
  ]
};

// B2: 执行中记忆操作
const execution = {
  type: 'frame', id: 'execution', width: 'fill-container', height: 'fit-content',
  layout: 'vertical', gap: 12, padding: 16,
  fillColor: C.red.fill, borderColor: C.red.border, borderWidth: 2, borderRadius: 12,
  children: [
    sectionTitle('2 执行中记忆操作（LSTM实时写入门）', C.red.border),
    {
      type: 'frame', width: 'fill-container', height: 'fit-content',
      layout: 'horizontal', gap: 10, padding: 0, alignItems: 'stretch',
      borderWidth: 0,
      children: [
        card('ex1', '10', '实时写RECENT', '部署完成/配置变更\n决策做出/用户纠正\n不攒到session结束', C.red, 'fill-container'),
        card('ex2', '11', '轨迹JSONL', '>10min任务创建\nplan→decision→friction\n关键节点实时追加', C.red, 'fill-container'),
        card('ex3', '12', '按需读memory', '执行中遇到新关键词\n再次触发检索注入\n沿因果链扩展召回', C.red, 'fill-container'),
        card('ex4', '13', 'blackboard更新', '多Agent任务分发\ncc/codex/gemini状态\nGWT共享状态写入', C.red, 'fill-container'),
      ]
    },
  ]
};

// B3: Session 结束记忆写回
const sessionEnd = {
  type: 'frame', id: 'session-end', width: 'fill-container', height: 'fit-content',
  layout: 'vertical', gap: 12, padding: 16,
  fillColor: C.green.fill, borderColor: C.green.border, borderWidth: 2, borderRadius: 12,
  children: [
    sectionTitle('3 Session 结束（三步写回 + Hook）', C.green.border),
    {
      type: 'frame', width: 'fill-container', height: 'fit-content',
      layout: 'horizontal', gap: 10, padding: 0, alignItems: 'stretch',
      borderWidth: 0,
      children: [
        card('se1', '14', 'Step1: 追加事件', 'RECENT_EVENTS.md\n本session所有事件\n- `HH:MM` 事件描述', C.green, 'fill-container'),
        card('se2', '15', 'Step2: 六维度提取', 'memory-items.md\n①个人②偏好③事件\n④时间⑤修正⑥助手', C.green, 'fill-container'),
        card('se3', '16', 'Step3: 矛盾检测', '同#tag冲突扫描\n矛盾→删旧写新\n补充→写Δ增量\n不确定→加[?conflict]', C.green, 'fill-container'),
        card('se4', '17', 'Stop Hook触发', 'curl :18080\n/memory/extract-session\n后端自动提取补充', C.green, 'fill-container'),
      ]
    },
  ]
};

// ═══════════════════════════════════════════
// 区域 C：后台进化（右侧竖栏）
// ═══════════════════════════════════════════
const evolutionColumn = {
  type: 'frame', id: 'evolution', width: 320, height: 'fit-content',
  layout: 'vertical', gap: 16, padding: 20,
  fillColor: C.gray.fill, borderColor: C.gray.border, borderWidth: 2, borderRadius: 12,
  children: [
    sectionTitle('后台记忆进化', '#1F2329'),
    // 每日巩固
    {
      type: 'frame', width: 'fill-container', height: 'fit-content',
      layout: 'vertical', gap: 8, padding: 14,
      fillColor: C.yellow.fill, borderColor: C.yellow.border, borderWidth: 2, borderRadius: 8,
      children: [
        { type: 'text', width: 'fill-container', height: 'fit-content',
          text: [{ content: '每日04:00 记忆巩固', bold: true, fontSize: 14, color: C.yellow.border }],
          textAlign: 'center' },
        card('ev1', 'E1', '主动遗忘', 'eventDate过期>7天→删\n>90天★<3→归档\n>120天→无条件归档', C.yellow, 'fill-container'),
        card('ev2', 'E2', 'Δ自动巩固', '同#base下Δ≥3条\n→重建基线（合并）\n清除旧Δ条目', C.yellow, 'fill-container'),
        card('ev3', 'E3', 'Profile重建', '每周一04:00\n从[user/*]+about-me\n汇总结构化画像', C.yellow, 'fill-container'),
      ]
    },
    // 进化闭环
    {
      type: 'frame', width: 'fill-container', height: 'fit-content',
      layout: 'vertical', gap: 8, padding: 14,
      fillColor: C.red.fill, borderColor: C.red.border, borderWidth: 2, borderRadius: 8,
      children: [
        { type: 'text', width: 'fill-container', height: 'fit-content',
          text: [{ content: '进化闭环', bold: true, fontSize: 14, color: C.red.border }],
          textAlign: 'center' },
        card('ev4', 'E4', '09:00 摩擦提取', 'grep friction轨迹\nfriction_skill聚类\n帕累托评估', C.red, 'fill-container'),
        card('ev5', 'E5', '22:33 /learn', 'BRO结构化进化\n红/黄→自主实施\n白→等确认', C.red, 'fill-container'),
        card('ev6', 'E6', '周日 /retro', '周度复盘\ntoken效率趋势\n归档到5-Archive', C.red, 'fill-container'),
      ]
    },
    // 版本链
    {
      type: 'frame', width: 'fill-container', height: 'fit-content',
      layout: 'vertical', gap: 8, padding: 14,
      fillColor: C.purple.fill, borderColor: C.purple.border, borderWidth: 2, borderRadius: 8,
      children: [
        { type: 'text', width: 'fill-container', height: 'fit-content',
          text: [{ content: '残差版本链（v4）', bold: true, fontSize: 14, color: C.purple.border }],
          textAlign: 'center' },
        card('ev7', 'V1', '#base 基线', '主题核心事实\n低频变化', C.purple, 'fill-container'),
        card('ev8', 'V2', '→Δ 增量修正', '高频小变更\n按时间排序叠加', C.purple, 'fill-container'),
        card('ev9', 'V3', '→supersedes', '核弹选项\n旧base+所有Δ归零', C.purple, 'fill-container'),
      ]
    },
  ]
};

// ═══════════════════════════════════════════
// 主区域组装
// ═══════════════════════════════════════════
const centerColumn = {
  type: 'frame', width: 'fill-container', height: 'fit-content',
  layout: 'vertical', gap: 20, padding: 0,
  borderWidth: 0,
  children: [coldStart, execution, sessionEnd],
};

// ═══════════════════════════════════════════
// 连线
// ═══════════════════════════════════════════
const connectors = [
  // 存储 → 冷启动注入
  { from: 's-status',  to: 'cs1',  fa: 'right', ta: 'left', color: C.accent, label: 'Hooks注入' },
  { from: 's-profile', to: 'cs2',  fa: 'right', ta: 'left', color: C.accent, label: 'Hooks注入' },
  { from: 's-recent',  to: 'cs3',  fa: 'right', ta: 'left', color: C.blue.border, label: '必读' },
  { from: 's-items',   to: 'cs6',  fa: 'right', ta: 'left', color: C.purple.border, label: '三路检索' },
  { from: 's-vectors', to: 'cs8',  fa: 'right', ta: 'left', color: C.purple.border, label: '向量索引' },

  // 冷启动 → 执行
  { from: 'cs9', to: 'ex1', fa: 'bottom', ta: 'top', color: C.line },

  // 执行中 → 存储回写
  { from: 'ex1', to: 's-recent',   fa: 'left', ta: 'right', color: C.red.border, label: '实时写' },
  { from: 'ex2', to: 's-traj',     fa: 'left', ta: 'right', color: C.red.border, label: '实时写' },
  { from: 'ex4', to: 's-blackboard', fa: 'left', ta: 'right', color: C.red.border, label: '更新' },

  // 执行 → Session结束
  { from: 'ex4', to: 'se1', fa: 'bottom', ta: 'top', color: C.line },

  // Session结束 → 存储回写
  { from: 'se1', to: 's-recent', fa: 'left', ta: 'right', color: C.green.border, label: '追加' },
  { from: 'se2', to: 's-items',  fa: 'left', ta: 'right', color: C.green.border, label: '提取' },

  // Session结束 → task-log
  { from: 'se4', to: 's-tasklog', fa: 'left', ta: 'right', color: C.green.border, label: '记录' },

  // 进化 → 存储
  { from: 'ev2', to: 's-items', fa: 'left', ta: 'right', color: C.yellow.border, label: '重建基线' },
  { from: 'ev3', to: 's-profile', fa: 'left', ta: 'right', color: C.yellow.border, label: '重建' },

  // task-log → 进化
  { from: 's-tasklog', to: 'ev4', fa: 'right', ta: 'left', color: C.red.border, label: '分析' },
  { from: 's-traj',    to: 'ev4', fa: 'right', ta: 'left', color: C.red.border, label: 'grep' },
].map(c => ({
  type: 'connector',
  connector: {
    from: c.from, to: c.to,
    fromAnchor: c.fa, toAnchor: c.ta,
    lineShape: 'curve',
    lineColor: c.color || C.line,
    lineWidth: 2,
    endArrow: 'triangle',
    label: c.label,
  }
}));

// ═══════════════════════════════════════════
// 文档组装
// ═══════════════════════════════════════════
const doc = {
  version: 2,
  nodes: [
    {
      type: 'frame', width: W, height: 'fit-content',
      layout: 'vertical', gap: 20, padding: [32, 32, 40, 32],
      children: [
        // 标题
        { type: 'text', width: 'fill-container', height: 'fit-content',
          text: [
            { content: 'MyCC 记忆系统 × 上下文处理 完整数据流\n', bold: true, fontSize: 26, color: '#1F2329' },
            { content: '三层存储 | 三路检索 | LSTM实时写入 | 六维度提取 | 矛盾检测 | 残差版本链 | 进化闭环', fontSize: 14, color: '#646A73' },
          ],
          textAlign: 'center' },
        // 三列布局
        {
          type: 'frame', width: 'fill-container', height: 'fit-content',
          layout: 'horizontal', gap: 20, padding: 0,
          alignItems: 'start',
          borderWidth: 0,
          children: [storageColumn, centerColumn, evolutionColumn],
        },
      ]
    },
    ...connectors,
  ]
};

const fs = require('fs');
const out = __dirname + '/mycc-memory-flow.json';
fs.writeFileSync(out, JSON.stringify(doc, null, 2));
console.log('Generated:', out);
