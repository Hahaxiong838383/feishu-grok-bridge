#!/usr/bin/env node
// MyCC Memory Flow V3 — 横向流程图，上方读取源，下方写入目标

const W = 2400, H = 1500;

const C = {
  blue:   { fill: '#F0F4FC', border: '#5178C6' },
  purple: { fill: '#EAE2FE', border: '#8569CB' },
  green:  { fill: '#DFF5E5', border: '#509863' },
  yellow: { fill: '#FEF1CE', border: '#D4B45B' },
  red:    { fill: '#FEE3E2', border: '#D25D5A' },
  dark:   { fill: '#1F2329', border: '#1F2329', text: '#FFFFFF' },
  gray:   { fill: '#F8F9FA', border: '#DEE0E3' },
  line:   '#BBBFC4',
};

// 主流程 Y 基线
const MY = 560;
// 上方源 Y
const TY = 80;
// 下方目标 Y
const BY = 900;

function mainNode(id, num, title, desc, color, x, w = 170) {
  return {
    type: 'frame', id, x, y: MY, width: w, height: 140,
    layout: 'vertical', gap: 2, padding: [8, 10, 10, 10],
    alignItems: 'center', justifyContent: 'center',
    fillColor: '#FFFFFF', borderColor: color.border, borderWidth: 3, borderRadius: 10,
    children: [
      { type: 'text', width: 'fill-container', height: 'fit-content',
        text: [{ content: num, bold: true, fontSize: 26, color: color.border }],
        textAlign: 'center' },
      { type: 'text', width: 'fill-container', height: 'fit-content',
        text: [{ content: title, bold: true, fontSize: 13, color: '#1F2329' }],
        textAlign: 'center' },
      { type: 'text', width: 'fill-container', height: 'fit-content',
        text: desc, fontSize: 11, textColor: '#646A73', textAlign: 'center' },
    ]
  };
}

function sourceNode(id, title, desc, color, x, y, w = 160) {
  return {
    type: 'frame', id, x, y, width: w, height: 'fit-content',
    layout: 'vertical', gap: 4, padding: [10, 12, 12, 12],
    alignItems: 'center',
    fillColor: color.fill, borderColor: color.border, borderWidth: 2, borderRadius: 8,
    children: [
      { type: 'text', width: 'fill-container', height: 'fit-content',
        text: [{ content: title, bold: true, fontSize: 12, color: color.border }],
        textAlign: 'center' },
      { type: 'text', width: 'fill-container', height: 'fit-content',
        text: desc, fontSize: 10, textColor: '#646A73', textAlign: 'center' },
    ]
  };
}

function phaseLabel(text, color, x, w) {
  return {
    type: 'frame', x, y: MY - 50, width: w, height: 36,
    layout: 'horizontal', gap: 0, padding: [6, 16, 6, 16],
    alignItems: 'center', justifyContent: 'center',
    fillColor: color.fill, borderColor: color.border, borderWidth: 2, borderRadius: 18,
    borderWidth: 0,
    children: [
      { type: 'text', width: 'fit-content', height: 'fit-content',
        text: [{ content: text, bold: true, fontSize: 14, color: color.border }],
        textAlign: 'center' },
    ]
  };
}

// ═══════════════════════════════════════
// 主流程节点（中间横行）
// ═══════════════════════════════════════
const gap = 195;
let x = 60;

const mainNodes = [
  // Phase 1: 冷启动注入
  mainNode('m1', '1', 'Session 启动', 'Claude Code\n加载 .mcp.json\nsettings.local.json', C.blue, x),
  mainNode('m2', '2', 'Hooks 自动注入', 'status.md\nuser-profile.md\n→ 系统提示词', C.blue, x += gap),
  mainNode('m3', '3', 'cc 必读', 'RECENT_EVENTS.md\nCLAUDE.md\nrules/*.md', C.blue, x += gap),
  mainNode('m4', '4', '始终注入', '[user/*] 偏好/方法论\n[agent/*] 技能/踩坑\nL0 概览 ~400tok', C.purple, x += gap),
  // Phase 2: 用户输入触发检索
  mainNode('m5', '5', '用户首条消息', '提取关键词\n触发按需检索', C.green, x += gap),
  mainNode('m6', '6', '三路检索', '关键词正则\nTF-IDF余弦\n向量语义Qwen3', C.purple, x += gap),
  mainNode('m7', '7', 'RRF 融合注入', '三路合并排序\n注入匹配[project/*]\n类别到上下文', C.purple, x += gap),
  // Phase 3: 执行
  mainNode('m8', '8', '任务执行', 'BRO-PDCA档位\n工具/Skill调用\nRPT循环验证', C.red, x += gap),
  mainNode('m9', '9', 'LSTM 实时写入', '部署完成→写\n决策做出→写\n用户纠正→写', C.red, x += gap),
  // Phase 4: Session结束
  mainNode('m10', '10', '三步写回', '①追加事件\n②六维度提取\n③矛盾检测', C.green, x += gap),
  mainNode('m11', '11', 'Stop Hook', 'curl :18080\n/memory/extract\n后端补充提取', C.green, x += gap),
];

// ═══════════════════════════════════════
// 阶段标签
// ═══════════════════════════════════════
const phaseLabels = [
  phaseLabel('Phase 1  冷启动注入', C.blue, 60, 720),
  phaseLabel('Phase 2  关键词检索', C.purple, 60 + gap * 4, 580),
  phaseLabel('Phase 3  任务执行', C.red, 60 + gap * 7, 380),
  phaseLabel('Phase 4  Session 结束', C.green, 60 + gap * 9, 380),
];

// ═══════════════════════════════════════
// 上方：读取源（数据流入主流程）
// ═══════════════════════════════════════
const topNodes = [
  // 喂给 m1
  sourceNode('t1', '.mcp.json', 'ghost-os\nopen-feishu-mcp\nopenspace', C.gray, 60, TY),
  sourceNode('t2', 'settings.local.json', '权限白名单\nHooks配置\nMCP服务器', C.gray, 240, TY),

  // 喂给 m2
  sourceNode('t3', 'status.md', '当前焦点\n系统状态\n每30min刷新', C.blue, 60 + gap, TY + 10),
  sourceNode('t4', 'user-profile.md', 'v5.6动态画像\n每周一重建\n身份/偏好/技术栈', C.blue, 60 + gap + 180, TY + 10),

  // 喂给 m3
  sourceNode('t5', 'RECENT_EVENTS', '24h滚动事件流\n上次做了什么\n当前状态', C.blue, 60 + gap * 2, TY),
  sourceNode('t6', 'CLAUDE.md', '316行全局规则\nBRO-PDCA\n行为约束', C.gray, 60 + gap * 2 + 180, TY),

  // 喂给 m4
  sourceNode('t7', '[user/*] 类别', '偏好/方法论/规则\ntopOfMind\n资产-GitHub', C.purple, 60 + gap * 3, TY + 10),
  sourceNode('t8', '[agent/*] 类别', '技能经验\n踩坑教训\n跨项目通用', C.purple, 60 + gap * 3 + 180, TY + 10),

  // 喂给 m6/m7
  sourceNode('t9', 'memory-items.md', '509行原子事实\n20+命名空间\n#base + →Δ', C.purple, 60 + gap * 5, TY),
  sourceNode('t10', 'memory-vectors.json', 'Qwen3-Embed 512维\n274条向量索引\nOllama本地推理', C.purple, 60 + gap * 5 + 180, TY),

  // 喂给 m8
  sourceNode('t11', 'skills/*/SKILL.md', '60+ 自定义Skill\n匹配用户意图\n路由到对应Skill', C.red, 60 + gap * 7, TY + 10),
  sourceNode('t12', 'multi-agent/RULES', 'cc/codex/gemini\n路由规则\nblackboard共享', C.red, 60 + gap * 7 + 180, TY + 10),
];

// ═══════════════════════════════════════
// 下方：写入目标（数据从主流程流出）
// ═══════════════════════════════════════
const bottomNodes = [
  // m9 写出
  sourceNode('b1', 'RECENT_EVENTS', '实时追加事件\n不等session结束\nLSTM输入门', C.red, 60 + gap * 8, BY),
  sourceNode('b2', 'trajectories/*.jsonl', '>10min任务创建\nplan/decision/friction\n关键节点实时追加', C.red, 60 + gap * 8 + 180, BY),

  // m10 写出
  sourceNode('b3', 'RECENT_EVENTS', '追加session摘要\n所有事件汇总\n- `HH:MM` 格式', C.green, 60 + gap * 9, BY),
  sourceNode('b4', 'memory-items.md', '六维度扫描提取\n①个人②偏好③事件\n④时间⑤修正⑥助手', C.green, 60 + gap * 9 + 180, BY),

  // m10 矛盾检测细节
  sourceNode('b5', '矛盾检测流程', '同#tag冲突扫描\n矛盾→删旧写新\n补充→写→Δ增量\n不确定→[?conflict]', C.yellow, 60 + gap * 10 + 140, BY),

  // m11 写出
  sourceNode('b6', 'task-log.md', '时间/类型/引擎\nfriction_skill\n~token_cost', C.green, 60 + gap * 10, BY),

  // 后台进化（最右下角）
  sourceNode('b7', '每日04:00 巩固', '主动遗忘(>7天删)\nΔ≥3条→重建基线\nProfile每周重建', C.yellow, 60 + gap * 4, BY, 190),
  sourceNode('b8', '22:33 /learn', 'grep friction轨迹\n帕累托评估\n红/黄自主实施', C.yellow, 60 + gap * 5, BY, 190),
  sourceNode('b9', '周日 /retro', '周度复盘\ntoken效率趋势\n归档5-Archive', C.yellow, 60 + gap * 6, BY, 190),

  // 残差版本链
  sourceNode('b10', '残差版本链 v4', '#base 基线事实\n→Δ 增量修正\n→supersedes 核弹', C.purple, 60 + gap * 3, BY, 190),
];

// ═══════════════════════════════════════
// 连线
// ═══════════════════════════════════════
function conn(from, to, fa, ta, color, label, style) {
  return {
    type: 'connector',
    connector: {
      from, to, fromAnchor: fa, toAnchor: ta,
      lineShape: style || 'curve',
      lineColor: color, lineWidth: 2,
      endArrow: 'triangle',
      label: label || undefined,
    }
  };
}

const connectors = [
  // 主流程横向连线
  conn('m1','m2','right','left', C.line),
  conn('m2','m3','right','left', C.line),
  conn('m3','m4','right','left', C.line),
  conn('m4','m5','right','left', C.line),
  conn('m5','m6','right','left', C.line),
  conn('m6','m7','right','left', C.line),
  conn('m7','m8','right','left', C.line),
  conn('m8','m9','right','left', C.line),
  conn('m9','m10','right','left', C.line),
  conn('m10','m11','right','left', C.line),

  // 上方源 → 主流程（向下箭头）
  conn('t1','m1','bottom','top', C.blue.border),
  conn('t2','m1','bottom','top', C.blue.border),
  conn('t3','m2','bottom','top', C.blue.border, 'Hooks注入'),
  conn('t4','m2','bottom','top', C.blue.border),
  conn('t5','m3','bottom','top', C.blue.border, '必读'),
  conn('t6','m3','bottom','top', C.gray.border),
  conn('t7','m4','bottom','top', C.purple.border, '始终注入'),
  conn('t8','m4','bottom','top', C.purple.border),
  conn('t9','m6','bottom','top', C.purple.border, '三路检索'),
  conn('t10','m6','bottom','top', C.purple.border),
  conn('t11','m8','bottom','top', C.red.border, 'Skill匹配'),
  conn('t12','m8','bottom','top', C.red.border),

  // 主流程 → 下方目标（向下箭头）
  conn('m9','b1','bottom','top', C.red.border, '实时写'),
  conn('m9','b2','bottom','top', C.red.border, '轨迹'),
  conn('m10','b3','bottom','top', C.green.border, 'Step1'),
  conn('m10','b4','bottom','top', C.green.border, 'Step2+3'),
  conn('m11','b6','bottom','top', C.green.border, '记录'),
  conn('b4','b5','right','left', C.yellow.border, '矛盾检测'),

  // 后台进化 ← task-log/trajectories
  conn('b6','b8','bottom','top', C.yellow.border, '分析'),
  conn('b2','b8','bottom','top', C.yellow.border, 'grep'),

  // 后台进化 → 上方存储（回流）
  conn('b7','t9','left','bottom', C.yellow.border, '巩固重建'),
  conn('b7','t4','left','bottom', C.yellow.border, 'Profile重建'),

  // 残差版本链 → memory-items
  conn('b10','t9','top','bottom', C.purple.border, '版本管理'),
];

// ═══════════════════════════════════════
// 组装文档
// ═══════════════════════════════════════
const doc = {
  version: 2,
  nodes: [
    // 标题
    { type: 'text', x: 60, y: 10, width: W - 120, height: 'fit-content',
      text: [
        { content: 'MyCC 记忆系统完整数据流 — 从 Session 启动到结束的记忆调用与上下文处理\n', bold: true, fontSize: 24, color: '#1F2329' },
        { content: '上方：读取源（数据流入） ← 中间：主流程（从左到右） → 下方：写入目标（数据流出）+ 后台进化', fontSize: 13, color: '#646A73' },
      ],
      textAlign: 'center' },

    // 行标签
    { type: 'text', x: 0, y: TY + 30, width: 50, height: 'fit-content',
      text: [{ content: '读\n取\n源', bold: true, fontSize: 16, color: C.blue.border }],
      textAlign: 'center' },
    { type: 'text', x: 0, y: MY + 40, width: 50, height: 'fit-content',
      text: [{ content: '主\n流\n程', bold: true, fontSize: 16, color: '#1F2329' }],
      textAlign: 'center' },
    { type: 'text', x: 0, y: BY + 30, width: 50, height: 'fit-content',
      text: [{ content: '写\n入\n目\n标', bold: true, fontSize: 16, color: C.green.border }],
      textAlign: 'center' },

    ...phaseLabels,
    ...mainNodes,
    ...topNodes,
    ...bottomNodes,
    ...connectors,
  ]
};

const fs = require('fs');
const out = __dirname + '/mycc-v3.json';
fs.writeFileSync(out, JSON.stringify(doc, null, 2));
console.log('Generated:', out, '| nodes:', doc.nodes.length);
