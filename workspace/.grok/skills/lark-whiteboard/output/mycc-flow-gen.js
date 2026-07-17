#!/usr/bin/env node
// mycc Session Lifecycle Top30 Flow Chart Generator

const phases = [
  {
    id: 'p1', label: 'Phase 1\n系统初始化',
    fill: '#F0F4FC', border: '#5178C6',
    nodes: [
      { id: 'n1',  num: '1',  text: '.mcp.json\nMCP服务器加载' },
      { id: 'n2',  num: '2',  text: 'settings.local.json\n权限/Hooks/MCP' },
      { id: 'n3',  num: '3',  text: 'CLAUDE.md\n全局行为规则' },
      { id: 'n4',  num: '4',  text: '~/.claude/rules/*.md\n编码/测试/安全规则' },
      { id: 'n5',  num: '5',  text: 'MEMORY.md\nauto-memory索引' },
    ]
  },
  {
    id: 'p2', label: 'Phase 2\n记忆注入',
    fill: '#EAE2FE', border: '#8569CB',
    nodes: [
      { id: 'n6',  num: '6',  text: 'RECENT_EVENTS.md\n最近24h事件流' },
      { id: 'n7',  num: '7',  text: 'status.md\n当前焦点/系统状态' },
      { id: 'n8',  num: '8',  text: 'memory-items.md\nTF-IDF语义匹配注入' },
      { id: 'n9',  num: '9',  text: 'user-profile.md\n用户画像注入' },
      { id: 'n10', num: '10', text: 'blackboard.md\n多Agent共享状态' },
    ]
  },
  {
    id: 'p3', label: 'Phase 3\n任务接收',
    fill: '#DFF5E5', border: '#509863',
    nodes: [
      { id: 'n11', num: '11', text: '用户输入\nBRO-PDCA档位判断' },
      { id: 'n12', num: '12', text: 'BRO-PDCA方法论.md\n任务分解参考' },
      { id: 'n13', num: '13', text: 'status.md\nGoal Cascading对照' },
      { id: 'n14', num: '14', text: 'HOT置信度自评\n高/中/低标注' },
    ]
  },
  {
    id: 'p4', label: 'Phase 4\n任务路由',
    fill: '#FEF1CE', border: '#D4B45B',
    nodes: [
      { id: 'n15', num: '15', text: 'multi-agent/RULES.md\n多Agent路由规则' },
      { id: 'n16', num: '16', text: 'skills/*/SKILL.md\n匹配相关Skill' },
      { id: 'n17', num: '17', text: 'harness/routing.md\n路由决策参考' },
    ]
  },
  {
    id: 'p5', label: 'Phase 5\n任务执行',
    fill: '#FEE3E2', border: '#D25D5A',
    nodes: [
      { id: 'n18', num: '18', text: '环境前置检查\nproxy/端口/进程' },
      { id: 'n19', num: '19', text: 'harness/lifecycle.md\n生命周期参考' },
      { id: 'n20', num: '20', text: 'trajectories/*.jsonl\n创建轨迹文件' },
      { id: 'n21', num: '21', text: '工具/Skill调用\n执行核心操作' },
      { id: 'n22', num: '22', text: 'RPT循环验证\n中间结果检查' },
      { id: 'n23', num: '23', text: 'RECENT_EVENTS.md\n实时写入关键事件' },
    ]
  },
  {
    id: 'p6', label: 'Phase 6\n验证收尾',
    fill: '#F0F4FC', border: '#5178C6',
    nodes: [
      { id: 'n24', num: '24', text: 'Verify 目标验证\n测试通过/指标改善' },
      { id: 'n25', num: '25', text: 'Guard 回归防护\nlint/test/build' },
      { id: 'n26', num: '26', text: 'task-log.md\n记录任务结果' },
      { id: 'n27', num: '27', text: '元认知检查\n振荡/纠正/惊讶度' },
    ]
  },
  {
    id: 'p7', label: 'Phase 7\nSession结束',
    fill: '#EAE2FE', border: '#8569CB',
    nodes: [
      { id: 'n28', num: '28', text: 'stop-memory-check.sh\n退出验证钩子' },
      { id: 'n29', num: '29', text: 'RECENT_EVENTS.md\n追加Session摘要' },
      { id: 'n30', num: '30', text: 'memory-items.md\n提取原子事实' },
    ]
  }
];

// Layout constants
const CANVAS_W = 1600;
const PHASE_PAD = 20;
const PHASE_GAP = 32;
const NODE_GAP = 16;
const LABEL_W = 160;
const NODE_H = 80;
const NUM_SIZE = 24;

// Build phase rows
const phaseChildren = [];
let connectors = [];

// Calculate node width based on count per phase
function nodeWidth(count) {
  const available = CANVAS_W - LABEL_W - PHASE_PAD * 3 - NODE_GAP * (count - 1);
  return Math.floor(available / count);
}

for (const phase of phases) {
  const nw = nodeWidth(phase.nodes.length);

  const nodeElements = phase.nodes.map(n => ({
    type: 'frame',
    id: n.id,
    width: nw,
    height: NODE_H,
    layout: 'vertical',
    gap: 2,
    padding: [4, 8, 8, 8],
    alignItems: 'center',
    justifyContent: 'center',
    fillColor: '#FFFFFF',
    borderColor: phase.border,
    borderWidth: 2,
    borderRadius: 8,
    children: [
      {
        type: 'text',
        width: 'fill-container',
        height: 'fit-content',
        text: [{ content: n.num, bold: true, fontSize: NUM_SIZE, color: phase.border }],
        textAlign: 'center',
      },
      {
        type: 'text',
        width: 'fill-container',
        height: 'fit-content',
        text: n.text,
        fontSize: 12,
        textColor: '#1F2329',
        textAlign: 'center',
      }
    ]
  }));

  const phaseRow = {
    type: 'frame',
    id: phase.id,
    width: 'fill-container',
    height: 'fit-content',
    layout: 'horizontal',
    gap: NODE_GAP,
    padding: PHASE_PAD,
    alignItems: 'stretch',
    fillColor: phase.fill,
    borderColor: phase.border,
    borderWidth: 2,
    borderRadius: 12,
    children: [
      {
        type: 'text',
        width: LABEL_W,
        height: 'fit-content',
        text: [{ content: phase.label, bold: true, fontSize: 16, color: phase.border }],
        textAlign: 'center',
        verticalAlign: 'middle',
      },
      {
        type: 'frame',
        width: 'fill-container',
        height: 'fit-content',
        layout: 'horizontal',
        gap: NODE_GAP,
        padding: 0,
        alignItems: 'stretch',
        borderWidth: 0,
        children: nodeElements,
      }
    ]
  };

  phaseChildren.push(phaseRow);
}

// Phase-to-phase connectors (vertical arrows between phases)
const phaseConnections = [
  { from: 'n5',  to: 'n6',  label: '' },
  { from: 'n10', to: 'n11', label: '' },
  { from: 'n14', to: 'n15', label: '' },
  { from: 'n17', to: 'n18', label: '' },
  { from: 'n23', to: 'n24', label: '' },
  { from: 'n27', to: 'n28', label: '' },
];

// Intra-phase connectors (horizontal arrows within phases)
const intraConnections = [
  // Phase 1
  { from: 'n1', to: 'n2' }, { from: 'n2', to: 'n3' }, { from: 'n3', to: 'n4' }, { from: 'n4', to: 'n5' },
  // Phase 2
  { from: 'n6', to: 'n7' }, { from: 'n7', to: 'n8' }, { from: 'n8', to: 'n9' }, { from: 'n9', to: 'n10' },
  // Phase 3
  { from: 'n11', to: 'n12' }, { from: 'n12', to: 'n13' }, { from: 'n13', to: 'n14' },
  // Phase 4
  { from: 'n15', to: 'n16' }, { from: 'n16', to: 'n17' },
  // Phase 5
  { from: 'n18', to: 'n19' }, { from: 'n19', to: 'n20' }, { from: 'n20', to: 'n21' }, { from: 'n21', to: 'n22' }, { from: 'n22', to: 'n23' },
  // Phase 6
  { from: 'n24', to: 'n25' }, { from: 'n25', to: 'n26' }, { from: 'n26', to: 'n27' },
  // Phase 7
  { from: 'n28', to: 'n29' }, { from: 'n29', to: 'n30' },
];

for (const c of intraConnections) {
  connectors.push({
    type: 'connector',
    connector: {
      from: c.from,
      to: c.to,
      fromAnchor: 'right',
      toAnchor: 'left',
      lineShape: 'polyline',
      lineColor: '#BBBFC4',
      lineWidth: 2,
      endArrow: 'triangle',
    }
  });
}

for (const c of phaseConnections) {
  connectors.push({
    type: 'connector',
    connector: {
      from: c.from,
      to: c.to,
      fromAnchor: 'bottom',
      toAnchor: 'top',
      lineShape: 'polyline',
      lineColor: '#8569CB',
      lineWidth: 3,
      endArrow: 'triangle',
      label: c.label || undefined,
    }
  });
}

// Assemble document
const doc = {
  version: 2,
  nodes: [
    // Title
    {
      type: 'frame',
      width: CANVAS_W,
      height: 'fit-content',
      layout: 'vertical',
      gap: PHASE_GAP,
      padding: [32, 32, 40, 32],
      children: [
        {
          type: 'text',
          width: 'fill-container',
          height: 'fit-content',
          text: [
            { content: 'MyCC Session Lifecycle\n', bold: true, fontSize: 28, color: '#1F2329' },
            { content: 'Claude Code 启动 → 任务执行 → Session 结束  Top 30 文件调用流程', fontSize: 16, color: '#646A73' },
          ],
          textAlign: 'center',
        },
        ...phaseChildren,
        // Legend
        {
          type: 'frame',
          width: 'fill-container',
          height: 'fit-content',
          layout: 'horizontal',
          gap: 24,
          padding: 16,
          justifyContent: 'center',
          alignItems: 'center',
          borderWidth: 0,
          children: [
            { type: 'text', width: 'fit-content', height: 'fit-content', text: '图例：', fontSize: 14, textColor: '#646A73' },
            { type: 'rect', width: 20, height: 20, fillColor: '#F0F4FC', borderColor: '#5178C6', borderWidth: 2, borderRadius: 4 },
            { type: 'text', width: 'fit-content', height: 'fit-content', text: '初始化/验证', fontSize: 13, textColor: '#646A73' },
            { type: 'rect', width: 20, height: 20, fillColor: '#EAE2FE', borderColor: '#8569CB', borderWidth: 2, borderRadius: 4 },
            { type: 'text', width: 'fit-content', height: 'fit-content', text: '记忆/收尾', fontSize: 13, textColor: '#646A73' },
            { type: 'rect', width: 20, height: 20, fillColor: '#DFF5E5', borderColor: '#509863', borderWidth: 2, borderRadius: 4 },
            { type: 'text', width: 'fit-content', height: 'fit-content', text: '任务接收', fontSize: 13, textColor: '#646A73' },
            { type: 'rect', width: 20, height: 20, fillColor: '#FEF1CE', borderColor: '#D4B45B', borderWidth: 2, borderRadius: 4 },
            { type: 'text', width: 'fit-content', height: 'fit-content', text: '路由', fontSize: 13, textColor: '#646A73' },
            { type: 'rect', width: 20, height: 20, fillColor: '#FEE3E2', borderColor: '#D25D5A', borderWidth: 2, borderRadius: 4 },
            { type: 'text', width: 'fit-content', height: 'fit-content', text: '执行', fontSize: 13, textColor: '#646A73' },
          ]
        }
      ]
    },
    ...connectors,
  ]
};

const fs = require('fs');
const outPath = __dirname + '/mycc-flow.json';
fs.writeFileSync(outPath, JSON.stringify(doc, null, 2));
console.log('Generated:', outPath);
