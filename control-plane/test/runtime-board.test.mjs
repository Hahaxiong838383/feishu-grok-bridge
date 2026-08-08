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
  const src = fnSource('rtRoute') + '\n' + fnSource('rtPoly') + '\n' + fnSource('rtRelations')
  // eslint-disable-next-line no-new-func
  return new Function('RT_EDGES', src + '\nreturn { rtRoute, rtPoly, rtRelations }')
}

// id 用小驼峰（injectProfile / editWeb…），字符类必须含大写。
// 2026-08-08 真踩过：只写 [a-z]+ 时 19 个节点只抠到 14 个，而下面的正例锚当时
// 只断言「≥10」——门槛比真实数量松，于是**静默放过**。锚要绑真实数量。
const NODE_RE = /\{id:'([a-zA-Z]+)',band:(\d)/g
const EDGE_RE = /\{from:'([a-zA-Z]+)',to:'([a-zA-Z]+)'/g

function graph() {
  const nodes = []
  const edges = []
  for (const m of DASH.matchAll(NODE_RE)) nodes.push({ id: m[1], band: Number(m[2]) })
  for (const m of DASH.matchAll(EDGE_RE)) edges.push({ from: m[1], to: m[2] })
  return { nodes, edges }
}

test('抠图抠全了 —— 用另一个独立计数对撞，不设宽松下界', () => {
  const { nodes, edges } = graph()
  // 独立计数：数字面量里 band: / to:' 出现了多少次。它与上面的正则用的是
  // 不同的模式，抠漏时两个数会对不上——而「>=10」这种下界对不上也照样通过。
  const bandKeys = (DASH.match(/,band:\d/g) || []).length
  const toKeys = (DASH.match(/,to:'[a-zA-Z]+'/g) || []).length
  assert.equal(nodes.length, bandKeys, '节点抠漏了：正则 ' + nodes.length + ' 个 vs band: 键 ' + bandKeys + ' 个')
  assert.equal(edges.length, toKeys, '连线抠漏了：正则 ' + edges.length + ' 条 vs to: 键 ' + toKeys + ' 条')
  assert.ok(nodes.length >= 15, '节点总数塌到 ' + nodes.length + '，链路多半被删了一截')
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

// 这一屏的价值就在于把「编辑 → 下发 → 落盘 → 装载 → 运行」整条链画出来。
// 少任何一段，它就退回成一张「实例上有什么」的静态清单——那正是改版前的样子。
test('五段链路各自的关键环节都在，且顺序连得上', () => {
  const { nodes, edges } = graph()
  const band = Object.fromEntries(nodes.map((n) => [n.id, n.band]))
  for (const id of ['editWeb', 'editChat', 'queue', 'sync', 'injectProfile', 'injectHead', 'loadSkills', 'recall', 'writeback']) {
    assert.ok(id in band, '缺关键环节 ' + id)
  }
  // 编辑 → 队列 → 取走 → 落盘：后台改的东西不经过队列就等于没画出真机制
  assert.ok(edges.some((e) => e.from === 'editWeb' && e.to === 'queue'), '后台编辑没连到队列')
  assert.ok(edges.some((e) => e.from === 'queue' && e.to === 'sync'), '队列没连到实例来取')
  // 六份落盘物必须都有「谁把它放上去的」这条上游
  for (const id of ['persona', 'agreements', 'workspace', 'rules', 'skills', 'memory']) {
    assert.ok(edges.some((e) => e.to === id), id + ' 没有任何上游——用户看不出它是怎么来的')
  }
  // 装载面每个节点都必须既有落盘物喂它、又喂给引擎，否则它是个装饰
  for (const id of ['injectProfile', 'injectHead', 'loadSkills', 'recall']) {
    assert.ok(edges.some((e) => e.to === id), id + ' 没有上游')
    assert.ok(edges.some((e) => e.from === id && e.to === 'engine'), id + ' 没有连到引擎')
  }
  // 泳道号必须单调：装载面在落盘面右边，运行面在最右
  assert.ok(band.persona < band.injectProfile, '落盘面排在了装载面右边')
  assert.ok(band.injectProfile < band.engine, '装载面排在了引擎右边')
})

/** 抠出某个节点对象的字面量源码（从 {id:'X',band: 到配平的右花括号）。 */
function nodeLiteral(id) {
  const head = DASH.indexOf("{id:'" + id + "',band:")
  assert.notEqual(head, -1, '渲染结果里找不到节点 ' + id)
  let depth = 0
  for (let i = head; i < DASH.length; i++) {
    if (DASH[i] === '{') depth++
    else if (DASH[i] === '}') {
      depth--
      if (depth === 0) return DASH.slice(head, i + 1)
    }
  }
  throw new Error('节点 ' + id + ' 的花括号没配平')
}

test('注入通道的文字取自服务端实测值，不在前端写死', () => {
  // 不同引擎的注入方式完全不同（grok --rules / kimi workspace 镜像 / omp 双通道）。
  // 前端写死任何一条，换个引擎的用户看到的就是假的。
  //
  // ⚠️ 断言必须**限定在该节点自己的字面量里**。第一版写成 DASH.includes('sp.via')，
  // 把 value 改成写死字符串后测试照样全绿——因为 sp.via 在别处（rows 里）还出现。
  // 全文包含式断言盯的是「字符串在不在」，不是「这一处保证成立」。
  for (const [id, field] of [['injectProfile', 'sp.via'], ['injectHead', 'ch.via'], ['loadSkills', 'sk.via']]) {
    const lit = nodeLiteral(id)
    const m = lit.match(/\n\s*value:([^\n]*)/)
    assert.ok(m, id + ' 没有 value 字段')
    assert.ok(m[1].includes(field), id + ' 的 value 没用服务端的 ' + field + '，实际是: ' + m[1].trim())
  }
  assert.ok(DASH.includes('c.scopeNote'), '没有原样显示服务端要求必须原样显示的那句')
})

test('机制常量必须与实测读数视觉可分 —— 否则「每 10 秒」会被当成刚量出来的', () => {
  // 固定节奏（轮询间隔）不是读数。混在一起显示，用户会以为那是实时值。
  assert.ok(DASH.includes('mech:true'), '没有任何节点被标成机制常量')
  assert.ok(DASH.includes('rt-node.is-mech'), '机制节点没有区别于实测节点的样式')
  assert.ok(DASH.includes('不是刚量出来的读数'), '详情里没有说明这是固定节奏而非读数')
})

test('记忆是唯一的双向环节：经检索喂给引擎，经回写回到记忆库', () => {
  const { nodes, edges } = graph()
  const has = (f, t) => edges.some((e) => e.from === f && e.to === t)
  // v1.46 起记忆不再直连引擎——中间各有一环（检索 / 回写），那才是真机制。
  assert.ok(has('memory', 'recall') && has('recall', 'engine'), '缺「记忆 → 检索 → 引擎」这条召回链')
  assert.ok(has('engine', 'writeback') && has('writeback', 'memory'), '缺「引擎 → 回写 → 记忆」这条学习链')

  // 回流分支（rtPath 的第三个分支）只有在存在「从右往左」的边时才会被走到。
  // 没有这条断言，删掉最后一条回流边不会有任何测试变红，而那个分支就成了死代码。
  const band = Object.fromEntries(nodes.map((n) => [n.id, n.band]))
  const backEdges = edges.filter((e) => band[e.to] < band[e.from])
  assert.ok(backEdges.length >= 1, '一条回流边都没有，rtPath 的回流分支成了死代码')
  assert.ok(
    backEdges.some((e) => e.from === 'writeback' && e.to === 'memory'),
    '回写没有真的从右边绕回记忆库',
  )
})

// v1.47 起走线是正交折线，「不遮挡」靠的是**竖直段只出现在沟道/列外通道/上下紧邻两卡之间**
// 这条结构性质，而不是调参。所以这里验的是折点坐标本身。
test('rtRoute 四种走法的折点都落在允许的通道上', () => {
  const { rtRoute } = loadPure()([])

  // side：右缘出 → 沟道竖直 → 左缘入。中间两点的 x 必须都等于沟道 x。
  const side = rtRoute([100, 30], [200, 90], { mode: 'side', gutterX: 160 })
  assert.deepEqual(side, [[100, 30], [160, 30], [160, 90], [200, 90]], 'side 折点不对: ' + JSON.stringify(side))

  // stack：同列上下紧邻，直上直下，不绕
  const stack = rtRoute([50, 60], [50, 200], { mode: 'stack' })
  assert.deepEqual(stack, [[50, 60], [50, 200]], 'stack 不该有折点: ' + JSON.stringify(stack))

  // outer：同列不相邻，绕列外右侧通道
  const outer = rtRoute([100, 30], [100, 300], { mode: 'outer', outerX: 420 })
  assert.deepEqual(outer, [[100, 30], [420, 30], [420, 300], [100, 300]], 'outer 折点不对: ' + JSON.stringify(outer))

  // lane：跨列/回流。竖直段必须落在两侧沟道上，横向段落在底部通道上——
  // 第一版让它从卡片下缘直接垂下，竖直段就穿过了同列下方的卡。
  const lane = rtRoute([100, 30], [600, 40], { mode: 'lane', laneY: 700, gutterFrom: 160, gutterTo: 560 })
  assert.deepEqual(
    lane,
    [[100, 30], [160, 30], [160, 700], [560, 700], [560, 40], [600, 40]],
    'lane 折点不对: ' + JSON.stringify(lane),
  )
  assert.equal(lane[2][1], 700, 'lane 的竖直段没有降到底部通道')
  assert.equal(lane[1][0], lane[2][0], 'lane 的第一段竖直线没有贴在起点侧沟道上')
  assert.equal(lane[3][0], lane[4][0], 'lane 的第二段竖直线没有贴在终点侧沟道上')

  // 四种走法必须真的不同——写成一个分支也能让上面某条碰巧通过
  const shapes = [side, stack, outer, lane].map((p) => JSON.stringify(p))
  assert.equal(new Set(shapes).size, 4, '四种走法产出了相同的折线')
})

test('rtPoly 把折线变成圆角路径，且不产生 NaN', () => {
  const { rtPoly } = loadPure()([])
  const d = rtPoly([[0, 0], [100, 0], [100, 100]], 9)
  assert.ok(!/NaN|Infinity/.test(d), '路径里出现了 NaN/Infinity: ' + d)
  assert.match(d, /^M 0 0 /, '起点不对: ' + d)
  assert.ok(d.includes('Q'), '拐角没有做成圆角: ' + d)
  assert.ok(d.trim().endsWith('100 100'), '终点不对: ' + d)

  // 退化输入：重合点会让方向向量除以 0。这里必须安静跳过，不能吐 NaN——
  // NaN 进了 path，整条线不渲染，而页面看起来一切正常。
  const degenerate = rtPoly([[0, 0], [0, 0], [50, 50]], 9)
  assert.ok(!/NaN/.test(degenerate), '重合点产生了 NaN: ' + degenerate)

  // 两点直线不需要圆角
  assert.equal(rtPoly([[0, 0], [10, 10]], 9), 'M 0 0 L 10 10')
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

// 川哥 2026-08-08 的要求原话：「点击卡片时，焦点不要切换移动，浏览器画面不要下移，
// 像管理台的架构图画板里一样，直接自适应从左或者右侧弹出卡片对应的具体内容。」
// 三个硬词各配一条：不下移 / 浮出 / 自适应左右。
test('点卡片不许滚动页面 —— 详情浮出，不是把整页推走', () => {
  const src = fnSource('rtOpen')
  assert.ok(!src.includes('scrollIntoView'), 'rtOpen 里又出现了 scrollIntoView，点一下会把整页推走')
  assert.ok(src.includes('rtPlaceDrawer'), 'rtOpen 没有给详情定位，浮层会永远停在同一侧')
})

test('详情是浮层且左右两侧都实现了 —— 只做一侧＝挡住半个画板', () => {
  assert.match(DASH, /\.rt-drawer\{position:absolute/, '详情不是浮层（改回块级会把画板推下去）')
  // ⚠️ 这两条第一版写成 `at-left{left:`，删掉主规则后**照样全绿**——
  // 窄屏媒体查询里有条兜底 `at-right,.at-left{left:auto;right:auto}`，把它匹配走了。
  // 又是「断言作用域比缺陷大」。改成要求带**具体偏移量**（数字开头），auto 不会命中。
  assert.match(DASH, /\.rt-drawer\.on\.at-right\{right:\d/, '缺右侧浮出样式（或只写了 auto）')
  assert.match(DASH, /\.rt-drawer\.on\.at-left\{left:\d/, '缺左侧浮出样式（或只写了 auto）')
  // 窄屏浮层会盖满小屏，必须退回块级
  assert.match(DASH, /@media\(max-width:1120px\)\{[^@]*\.rt-drawer\{position:static/, '窄屏没有退回块级')
})

test('浮出侧由卡片位置决定：点右半边从左弹，点左半边从右弹', () => {
  // rtPlaceDrawer 依赖 DOM，这里只验判定式本身——它是「自适应」这个要求的全部内容。
  const src = fnSource('rtPlaceDrawer')
  assert.ok(/center\s*>\s*board\.clientWidth\s*\/\s*2/.test(src), '没有按卡片中心与画板中线比较: ' + src)
  assert.ok(src.includes("toggle('at-left'"), '没有切左侧')
  assert.ok(src.includes("toggle('at-right'"), '没有切右侧')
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
