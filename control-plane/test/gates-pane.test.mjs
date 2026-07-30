/**
 * 管理台「动作门」面板渲染测试。
 *
 * 为什么必须有：sanitizeReport 是严格白名单，html 是模板字符串——两处任一漏接，
 * 页面都会**静默空着且零报错**。这里从「dev198 推的原始 report」一路测到
 * 「页面上出现人话」，把静默截断堵在发版之前。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { adminPage } from '../lib/html.mjs'
import { sanitizeReport } from '../lib/runtime-metrics-store.mjs'

const RAW_GATES = {
  ok: true,
  mode: 'audit',
  days: 7,
  tenantsSeen: 3,
  lastEventAt: '2026-07-31T00:49:17.000Z',
  gates: {
    format: {
      triggered: 10,
      violations: 4,
      bypassed: 0,
      exempt: 1,
      allowed: 5,
      violationRate: 40,
      falseDenyRate: 0,
      reasons: { missing_skeleton: 3, literal_backslash_n: 1 },
    },
    bypass: {
      triggered: 0, violations: 0, bypassed: 0, exempt: 0, allowed: 0,
      violationRate: null, falseDenyRate: null, reasons: {},
    },
    readback: {
      triggered: 6, violations: 1, bypassed: 0, exempt: 0, allowed: 5,
      violationRate: 16.7, falseDenyRate: null,
      reasons: { no_readback_after_write: 1 },
    },
  },
}

test('① sanitizeReport 必须接住 gates（白名单漏接就会静默丢字段）', () => {
  const out = sanitizeReport({ schemaVersion: 1, host: {}, platform: {}, gates: RAW_GATES })
  assert.ok(out.gates, 'gates 被白名单吃掉了')
  assert.equal(out.gates.ok, true)
  assert.equal(out.gates.mode, 'audit')
  assert.equal(out.gates.gates.format.triggered, 10)
  assert.equal(out.gates.gates.format.violationRate, 40)
  assert.equal(out.gates.gates.format.reasons.missing_skeleton, 3)
  assert.equal(out.gates.tenantsSeen, 3)
})

test('② sanitizeReport 对缺失/畸形 gates 不炸，返回 null', () => {
  assert.equal(sanitizeReport({ schemaVersion: 1 }).gates, null)
  assert.equal(sanitizeReport({ schemaVersion: 1, gates: 'x' }).gates, null)
  const weird = sanitizeReport({
    schemaVersion: 1,
    gates: { ok: true, gates: { format: { triggered: -5, violationRate: 999 } } },
  })
  assert.equal(weird.gates.gates.format.triggered, 0, '负数要被夹住')
  assert.equal(weird.gates.gates.format.violationRate, 100, '超 100 的百分比要被夹住')
})

const render = (gates) =>
  adminPage({
    users: [],
    unlinkedBots: [],
    skills: [],
    orgs: [],
    orphanReport: { summary: {} },
    sqliteOps: {},
    runtimeMetrics: { latest: gates ? { gates } : null, peaks: {}, windowHours: 24, capacity: {} },
  })

test('③ 面板渲染：tab 注册了、数字出现了、人话出现了', () => {
  const html = render(RAW_GATES)
  assert.match(html, /data-tab="gates"/, 'tab 没注册')
  assert.match(html, /id="pane-gates"/, '面板没渲染')
  assert.match(html, /动作门/)
  // 三个门都在
  assert.match(html, /格式门/)
  assert.match(html, /旁路门/)
  assert.match(html, /回读门/)
  // 数字在
  assert.match(html, /40%/, '违规率没显示')
  // 人话在——这是川哥点名要的
  assert.match(html, /遇到几次/)
  assert.match(html, /这三个数字怎么读/)
  assert.match(html, /描述写成了一行流水账/, 'reason code 没被翻译成人话')
  assert.match(html, /该换行的地方没有真的换行/)
  assert.match(html, /写完之后没有回读验证/)
  // 观察模式必须说清「一次都没有真的拦」
  assert.match(html, /观察中/)
  assert.match(html, /一次都不会真的拦|一次都没有真的拦/)
})

test('④ 面板不撒谎：切到 enforce 后文案必须跟着变', () => {
  const html = render({ ...RAW_GATES, mode: 'enforce' })
  assert.match(html, /拦截中/)
  assert.match(html, /拦下几次/)
  assert.doesNotMatch(html, /一次都不会真的拦/, 'enforce 下不能还说「不会真的拦」')
})

test('⑤ 没有数据时给的是解释而不是空白', () => {
  const html = render(null)
  assert.match(html, /id="pane-gates"/)
  assert.match(html, /还没有数据/)
  assert.match(html, /纯聊天不会产生任何数据/, '要解释为什么可能是空的')
})

test('⑥ 面板必须说清「0 次违规」不等于「一切正常」', () => {
  const html = render(RAW_GATES)
  assert.match(html, /不能直接读成/, '缺少对零值的告警说明——这正是 fail-open 的坑')
})
