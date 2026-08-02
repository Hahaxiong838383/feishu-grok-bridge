import test from 'node:test'
import assert from 'node:assert/strict'
import { epochIso } from '../lib/memory-mirror.mjs'

// ai-memory sqlite 的 created_at/updated_at/last_accessed_at 实测为微秒级 epoch
// （2026-08-02 全平台 10 库 255 行 100% 为 16 位）。旧实现只分秒/毫秒两档，
// 微秒被当毫秒解析成 "+058540-09-01T…" 公元五万年时间戳，直接进
// conflicts.memory.updatedAt 与后台「创建/最近使用」展示。

const PROD_US = 1784972932787607 // 生产 rayman.chen 库真实 created_at

test('微秒（生产真实值）按微秒归一', () => {
  assert.equal(epochIso(PROD_US), '2026-07-25T09:48:52.787Z')
})

test('毫秒仍按毫秒解析', () => {
  assert.equal(epochIso(1784972932787), '2026-07-25T09:48:52.787Z')
})

test('秒仍按秒解析', () => {
  assert.equal(epochIso(1784972932), '2026-07-25T09:48:52.000Z')
})

test('纳秒防御档也归一', () => {
  assert.equal(epochIso(1784972932787607000), '2026-07-25T09:48:52.787Z')
})

test('回归：任何数量级都不得产出公元五万年形态（+ 开头的扩展年份）', () => {
  for (const v of [1784972932, 1784972932787, PROD_US, 1784972932787607000]) {
    const iso = epochIso(v)
    assert.ok(iso && !iso.startsWith('+'), `${v} → ${iso}`)
  }
})

test('sqlite 取出的字符串形态数字同样归一', () => {
  assert.equal(epochIso(String(PROD_US)), '2026-07-25T09:48:52.787Z')
})

test('空值与非法输入返回 null', () => {
  for (const v of [null, undefined, 0, -1, NaN, 'abc', '']) {
    assert.equal(epochIso(v), null, `input=${String(v)}`)
  }
})
