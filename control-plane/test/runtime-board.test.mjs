// 用户后台「它怎么工作」白盒画板（v1.45.0）
//
// 这一屏从平铺清单改成了「节点 + 连线 + 上下游高亮」。清单坏了看得见（少一行），
// 画板坏了**看不见**：连线端点引用了一个不存在的节点 id，rtDraw 里 box[e.from]
// 取到 undefined 就 return，那条线安静地不画——页面照常渲染、控制台无报错。
// 所以这里的重点不是「有没有渲染」，是**图本身自洽**，以及几何函数真的分了支。
//
// 手法：把渲染出来的 script 里那几个纯函数原文抠出来 new Function 起来真跑。
// 不做「源码里含某字符串」式断言——那种断言在函数整个写错时照样绿
// （[[feedback_acceptance_numbers_need_causal_link]]）。

import assert from 'node:assert/strict'
import test from 'node:test'

import { dashboardPage } from '../lib/html.mjs'

const DASH = dashboardPage(
  { uid: 'u-test', name: '测试用户', appId: 'cli_test', org: '', role: 'user' },
  { memory: { totals: { pages: 3 } } },
)

/** 从渲染结果里抠出某个 function 的完整源码（按大括号配平找结尾）。 */
function fnSource(name) {
  const head = DASH.indexOf('function ' + name + '(')
  assert.notEqual(head, -1, '渲染结果里找不到函数 ' + name)
  let depth = 0
  let started = false
  for (let i = head; i < DASH.length; i++) {
    const ch = DASH[i]
    if (ch === '{') {
      depth++
      started = true
    } else if (ch === '}') {
      depth--
      if (started && depth === 0) return DASH.slice(head, i + 1)
    }
  }
  throw new Error('函数 ' + name + ' 的大括号没配平')
}

/** 把纯函数装进沙箱真跑；RT_EDGES 由调用方注入。 */
function loadPure() {
  const src = fnSource('rtPath') + '\n' + fnSource('rtRelations')
  // eslint-disable-next-line no-new-func
  return new Function('RT_EDGES', src + '\nreturn { rtPath, rtRelations }')
}

const NODE_RE = /\{id:'([a-z]+)',band:(\d)/g
const EDGE_RE = /\{from:'([a-z]+)',to:'([a-z]+)'/g

function graph() {
  const nodes = []
  const edges = []
  for (const m of DASH.matchAll(NODE_RE)) nodes.push({ id: m[1], band: Number(m[2]) })
  for (const m of DASH.matchAll(EDGE_RE)) edges.push({ from: m[1], to: m[2] })
  return { nodes, edges }
}

test('抠图本身没抠空 —— 没有这条，下面每条一致性断言都会真空通过', () => {
  const { nodes, edges } = graph()
  assert.ok(nodes.length >= 10, '只抠到 ' + nodes.length + ' 个节点，正则多半没对上')
  assert.ok(edges.length >= 16, '只抠到 ' + edges.length + ' 条连线，正则多半没对上')
})

test('每条连线的两端都是已声明的节点 —— 写错 id 的线会静默不画', () => {
  const { nodes, edges } = graph()
  const ids = new Set(nodes.map((n) => n.id))
  for (const e of edges) {
    assert.ok(ids.has(e.from), '连线起点 ' + e.from + ' 不是任何节点的 id')
    assert.ok(ids.has(e.to), '连线终点 ' + e.to + ' 不是任何节点的 id')
  }
})

test('没有孤立节点：每个节点至少连一条线', () => {
  const { nodes, edges } = graph()
  const touched = new Set()
  for (const e of edges) {
    touched.add(e.from)
    touched.add(e.to)
  }
  for (const n of nodes) {
    assert.ok(touched.has(n.id), '节点 ' + n.id + ' 没有任何连线，画板上会是个孤岛')
  }
})

test('五个阶段每个都有节点 —— 空列会渲染成一个只有标题的空栏', () => {
  const { nodes } = graph()
  for (let band = 0; band <= 4; band++) {
    assert.ok(nodes.some((n) => n.band === band), '第 ' + band + ' 阶段一个节点都没有')
  }
})

test('记忆是唯一的双向环节：既喂给引擎，也被引擎写回 —— 回流分支的存在理由', () => {
  const { edges } = graph()
  assert.ok(
    edges.some((e) => e.from === 'memory' && e.to === 'engine'),
    '缺「记忆 → 引擎」（召回）',
  )
  assert.ok(
    edges.some((e) => e.from === 'engine' && e.to === 'memory'),
    '缺「引擎 → 记忆」（回写）；删掉它 rtPath 的回流分支就成了死代码',
  )
})

test('rtPath 三种走向各走各的分支，且端点落在正确的边上', () => {
  const { rtPath } = loadPure()([])
  const a = { x: 0, y: 0, w: 100, h: 60 }

  // 目标在右边 → 从 a 的右缘中点出发
  const right = rtPath(a, { x: 200, y: 0, w: 100, h: 60 })
  assert.match(right, /^M 100 30 C /, '右向连线没有从右缘中点出发: ' + right)

  // 目标在正下方 → 从 a 的下缘中点出发
  const down = rtPath(a, { x: 0, y: 200, w: 100, h: 60 })
  assert.match(down, /^M 50 60 C /, '下向连线没有从下缘中点出发: ' + down)

  // 目标在左上（引擎把记忆写回去）→ 走回流：两端都在下缘
  const back = rtPath({ x: 400, y: 200, w: 100, h: 60 }, { x: 0, y: 0, w: 100, h: 60 })
  assert.match(back, /^M 450 260 C /, '回流连线没有从下缘出发: ' + back)
  assert.ok(back.trim().endsWith(' 50 60'), '回流连线没有收在目标下缘: ' + back)

  // 三种走向必须真的不同——写成一个分支也能让上面三条里的某条碰巧通过
  assert.equal(new Set([right, down, back]).size, 3, '三种走向产出了相同的路径')
})

test('rtRelations 分得清上游下游，且没选中时什么都不亮', () => {
  const edges = [
    { from: 'instance', to: 'memory' },
    { from: 'memory', to: 'engine' },
    { from: 'engine', to: 'memory' },
    { from: 'engine', to: 'deliver' },
  ]
  const { rtRelations } = loadPure()(edges)

  const mem = rtRelations('memory')
  assert.deepEqual([...mem.up].sort(), ['engine', 'instance'], 'memory 的上游算错')
  assert.deepEqual([...mem.down].sort(), ['engine'], 'memory 的下游算错')
  assert.deepEqual([...mem.inc].sort(), [0, 2], '入边下标算错')
  assert.deepEqual([...mem.out].sort(), [1], '出边下标算错')

  const none = rtRelations('')
  assert.equal(none.up.size + none.down.size + none.inc.size + none.out.size, 0, '没选中却算出了关系')
})

test('画板骨架齐全，箭头颜色跟着连线走', () => {
  for (const id of ['rtBoard', 'rtLines', 'rtCols', 'rtDrawer', 'rtDrawerBody', 'rtEdges', 'rtHint', 'rtFresh']) {
    assert.ok(DASH.includes('id="' + id + '"'), '画板缺元素 #' + id)
  }
  assert.ok(DASH.includes('marker id="rtArrow"'), '缺箭头 marker 定义')
  // 高亮时连线换成蓝/紫，箭头必须跟着换；写死 fill 会留下一堆灰箭头
  assert.ok(DASH.includes('.rt-arrowhead{fill:context-stroke}'), '箭头没有继承连线颜色')
})

test('清单没被画板顶掉：逐项明细仍然渲染，且分组能被点亮', () => {
  assert.ok(DASH.includes('function rtRenderList'), '逐项明细渲染函数没了')
  assert.ok(DASH.includes('data-rt-group') || DASH.includes('rtGroup'), '明细分组没有可定位的标记')
  assert.ok(DASH.includes('.rt-group.is-focus'), '选中节点时对应分组没有高亮样式')
})

test('画板这一整块也不许出现 innerHTML —— 节点里有执行机来的文件名与 skill 名', () => {
  for (const name of ['rtRenderBoard', 'rtRenderList', 'rtOpen', 'rtDraw', 'rtRow']) {
    const src = fnSource(name)
    assert.ok(!src.includes('.innerHTML'), name + ' 里出现了 innerHTML')
  }
})
