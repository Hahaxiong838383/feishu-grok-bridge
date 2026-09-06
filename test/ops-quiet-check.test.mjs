/** ops/quiet-check.py：距最近入站秒数；无入站 none；坏输入 unreachable。 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const PROBE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ops', 'quiet-check.py')
const probe = (input) => spawnSync('python3', [PROBE], { input, encoding: 'utf8' }).stdout.trim()

test('取全部 App 里最近的一次入站，输出距今秒数', () => {
  const now = Date.now()
  const out = probe(JSON.stringify({ apps: { a: { lastInboundAt: now - 125_000 }, b: { lastInboundAt: now - 5_000 }, c: {} } }))
  const n = Number(out)
  assert.ok(Number.isInteger(n) && n >= 5 && n <= 8, `期望 ≈5，得到 ${out}`)
})

test('没有任何入站记录 → none；非 JSON → unreachable', () => {
  assert.equal(probe(JSON.stringify({ apps: { a: {}, b: { lastInboundAt: null } } })), 'none')
  assert.equal(probe(JSON.stringify({})), 'none')
  assert.equal(probe('nope'), 'unreachable')
})
