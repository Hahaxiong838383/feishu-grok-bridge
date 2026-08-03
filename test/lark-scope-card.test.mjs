// 权限对账卡（卡片 2.0）。2026-08-01 真机验证于客户端 7.73.9。
//
// 这张卡要解决的认知问题：用户在后台勾了权限就以为 Bot 能用了。不是——
// token 是授权那一刻的快照。这个差异当天解释了三轮，用表比文字清楚。

import test from 'node:test'
import assert from 'node:assert/strict'
import { buildScopeTableCard } from '../lib/lark-scope-card.mjs'
import { SCOPES_RE, matchCommand } from '../lib/command-probe.mjs'

const BASE = {
  requiredCount: 512,
  appScopeCount: 240,
  tokenScopeCount: 148,
  missingInApp: Array.from({ length: 272 }, (_, i) => `domain${i % 32}:r${i}:read`),
  grantableByReauth: Array.from({ length: 93 }, (_, i) => `calendar:r${i}:read`),
}

function tableOf(card) {
  return card.body.elements.find((e) => e.tag === 'table')
}

test('卡片是 2.0 且表格在根层——表格不可内嵌是硬约束', () => {
  const card = buildScopeTableCard(BASE)
  assert.equal(card.schema, '2.0')
  assert.equal(card.config.update_multi, true, '2.0 只支持共享卡片')
  const tbl = tableOf(card)
  assert.ok(tbl, '表格必须直接挂在 body.elements 下')
  // 任何容器里都不许出现 table
  for (const e of card.body.elements) {
    if (e.tag === 'collapsible_panel') {
      assert.ok(!(e.elements || []).some((x) => x.tag === 'table'), '表格被塞进容器了，飞书会拒')
    }
  }
})

test('五行对账数据，token 那行点出「实际能力」', () => {
  const tbl = tableOf(buildScopeTableCard(BASE))
  assert.equal(tbl.rows.length, 5)
  assert.deepEqual(tbl.rows.map((r) => r.count), [512, 240, 148, 93, 272])
  const tokenRow = tbl.rows.find((r) => r.stage.includes('token'))
  assert.match(tokenRow.note, /实际能力/)
})

test('列宽合法——低于 80px 飞书直接报错', () => {
  const tbl = tableOf(buildScopeTableCard(BASE))
  for (const c of tbl.columns) {
    const w = c.width
    if (w === 'auto' || /%$/.test(w)) continue
    const px = Number(String(w).replace('px', ''))
    assert.ok(px >= 80 && px <= 600, `${c.name} 列宽 ${w} 超出 [80px,600px]`)
  }
})

test('padding 多值必须写满四个——两值会被拒', () => {
  const card = buildScopeTableCard(BASE)
  const walk = (el) => {
    for (const k of ['padding']) {
      const v = el?.[k]
      if (typeof v === 'string') {
        const parts = v.trim().split(/\s+/)
        assert.ok(parts.length === 1 || parts.length === 4, `${k}="${v}" 只能是 1 或 4 个值`)
      }
    }
    if (el?.header) walk(el.header)
    for (const c of el?.elements || []) walk(c)
  }
  for (const e of card.body.elements) walk(e)
})

// ---- 越权域：隐私红线，不能折叠、不能排在缺口后面 ----

test('有越权域时必须显著提示，且排在折叠面板之前', () => {
  const card = buildScopeTableCard({
    ...BASE,
    forbidden: [{ domain: 'corehr', count: 44 }, { domain: 'payroll', count: 10 }],
  })
  const idxWarn = card.body.elements.findIndex(
    (e) => e.tag === 'markdown' && /不该有的权限域/.test(e.content || ''),
  )
  const idxPanel = card.body.elements.findIndex((e) => e.tag === 'collapsible_panel')
  assert.ok(idxWarn >= 0, '越权必须提示')
  assert.ok(idxWarn < idxPanel, '越权警告不能排在缺口明细后面——缺权限只是不好用，多权限是风险')
  const warn = card.body.elements[idxWarn].content
  assert.match(warn, /人事/)
  assert.match(warn, /取消勾选/, '要给出可执行动作')
  assert.equal(card.header.template, 'orange', '有越权时标题该变色')
})

test('无越权时不出警告，标题保持蓝色', () => {
  const card = buildScopeTableCard({ ...BASE, forbidden: [] })
  assert.ok(!card.body.elements.some((e) => /不该有的权限域/.test(e.content || '')))
  assert.equal(card.header.template, 'blue')
})

test('全齐时给正向结论，不留空白', () => {
  const card = buildScopeTableCard({
    requiredCount: 512, appScopeCount: 512, tokenScopeCount: 512,
    missingInApp: [], grantableByReauth: [], forbidden: [],
  })
  const last = card.body.elements.at(-1)
  assert.match(last.content, /权限齐备/)
  assert.ok(!card.body.elements.some((e) => e.tag === 'collapsible_panel'), '没缺口就不该有折叠面板')
})

test('下一步指引按实际缺口给，不说空话', () => {
  const card = buildScopeTableCard({ ...BASE, consoleUrl: 'https://open.feishu.cn/app/cli_x/auth' })
  // P2b 起末位可能是重新授权按钮（action），指引取最后一个 markdown 元素
  const last = [...card.body.elements].reverse().find((e) => e.tag === 'markdown').content
  assert.match(last, /点下方按钮重新授权/)
  assert.match(last, /93 项/)
  assert.match(last, /https:\/\/open\.feishu\.cn\/app\/cli_x\/auth/)
})

// ---- 命令词 ----

test('「权限」系列命中 scopes，不被「授权」抢走', () => {
  for (const s of ['权限', '我的权限', '权限对账', '查权限', '/scopes']) {
    assert.equal(matchCommand(s), 'scopes', `${s} 应走对账`)
  }
  // 「授权」是另一件事（发卡），必须还归 auth
  for (const s of ['授权', '重新授权', '检查授权']) {
    assert.equal(matchCommand(s), 'auth', `${s} 应走授权流程`)
  }
})

test('正常语句不被命令词误吞', () => {
  for (const s of ['权限不够怎么办', '帮我查下权限相关的文档', '给张三加权限', '设计一个权限管理系统']) {
    assert.notEqual(matchCommand(s), 'scopes', `${s} 不该被当命令`)
    assert.ok(!SCOPES_RE.test(s))
  }
})

// ── P2b（契约 2026-08-03.5）：重新授权按钮 ──────────────────────────────

test('待重新授权 >0 → 出现 lark_reauth 回调按钮且禁转发', () => {
  const card = buildScopeTableCard({
    requiredCount: 512,
    appScopeCount: 512,
    tokenScopeCount: 171,
    grantableByReauth: Array.from({ length: 341 }, (_, i) => `s:${i}`),
  })
  // 2.0 废弃 tag:action（真机 400），按钮必须直接躺在 body.elements
  assert.ok(!card.body.elements.some((e) => e.tag === 'action'), '2.0 禁用 action 模块')
  const btn = card.body.elements.find((e) => e.tag === 'button')
  assert.ok(btn, '必须有 button 元素')
  assert.equal(btn.behaviors[0].type, 'callback')
  assert.equal(btn.behaviors[0].value.cmd, 'lark_reauth')
  assert.match(btn.text.content, /分 2 批/, '341 项按 200/批 = 2 批，按钮要说清')
  assert.equal(card.config.enable_forward, false, '带回调按钮必须禁转发')
})

test('无待重新授权 → 不出按钮、不禁转发', () => {
  const card = buildScopeTableCard({
    requiredCount: 512,
    appScopeCount: 512,
    tokenScopeCount: 512,
    grantableByReauth: [],
  })
  assert.ok(!card.body.elements.some((e) => e.tag === 'button' || e.tag === 'action'))
  assert.equal(card.config.enable_forward, undefined)
})
