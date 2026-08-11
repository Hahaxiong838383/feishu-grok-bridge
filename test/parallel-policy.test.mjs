import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createParallelPolicy } from '../lib/parallel-policy.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// 需求原文（2026-08-11 拍板）：每租户平均 3 个名额，动态总量不超过 30。
// 期望值在此写死，禁止从实现或 env 派生——测试与实现共用同一参数值 =
// 参数错则双双恒绿（见 H-0087 门槛绑错跳教训）。
const REQUIRED_PER_TENANT = 3
const REQUIRED_CAP = 30

function policyWith(tenantCount, opts = {}) {
  return createParallelPolicy({ countTenants: () => tenantCount, ...opts })
}

test('总量 = 租户数 × 3：当前 10 租户拿满 30', () => {
  assert.equal(policyWith(10).effectiveMax(), 30)
})

test('cap 30 封顶：11 租户仍是 30', () => {
  assert.equal(policyWith(11).effectiveMax(), REQUIRED_CAP)
  assert.equal(policyWith(100).effectiveMax(), REQUIRED_CAP)
})

test('小规模按人头给：2 租户 6 个、1 租户 3 个', () => {
  assert.equal(policyWith(2).effectiveMax(), 6)
  assert.equal(policyWith(1).effectiveMax(), REQUIRED_PER_TENANT)
})

test('0 租户回落到下限 3（与旧默认一致），不会归零卡死', () => {
  assert.equal(policyWith(0).effectiveMax(), REQUIRED_PER_TENANT)
})

test('动态性：同一实例随租户数变化，无需重启', () => {
  let count = 2
  const policy = createParallelPolicy({ countTenants: () => count })
  assert.equal(policy.effectiveMax(), 6)
  count = 5
  assert.equal(policy.effectiveMax(), 15)
  count = 20
  assert.equal(policy.effectiveMax(), REQUIRED_CAP)
})

test('countTenants 抛错 → 收缩到下限 3（fail-safe 方向是少开，不是放大）', () => {
  const policy = createParallelPolicy({
    countTenants: () => {
      throw new Error('registry unavailable')
    },
  })
  assert.equal(policy.effectiveMax(), REQUIRED_PER_TENANT)
})

test('非法参数消毒回默认；显式合法小 cap 优先于下限', () => {
  assert.equal(policyWith(10, { perTenant: 0 }).effectiveMax(), 30)
  assert.equal(policyWith(10, { perTenant: Number.NaN }).effectiveMax(), 30)
  assert.equal(policyWith(10, { cap: -1 }).effectiveMax(), 30)
  // 运维显式把 cap 设小（如灰度收口）必须生效——cap 赢过 per-tenant 下限
  assert.equal(policyWith(10, { cap: 1 }).effectiveMax(), 1)
})

test('snapshot 暴露公式全要素，healthz 可验收', () => {
  const snap = policyWith(4).snapshot()
  assert.deepEqual(snap, { perTenant: 3, cap: 30, tenants: 4, effectiveMax: 12 })
})

// ── wiring：bridge.mjs 必须真用动态值；死形态零残留 ──
test('bridge wiring：旧常量形态死绝，三个租约点全走 effectiveMax()', () => {
  const src = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8')

  // 旧死亡形态：maxActive 传常量（漏改一处 = 该路径容量被钉死）
  assert.equal(/maxActive: maxParallel\b/.test(src), false, '不得残留 maxActive: maxParallel')

  // orphan recovery / proactive / 正常任务三个 open 点，各自现算容量
  const dynamicLeases = src.match(/maxActive: parallelPolicy\.effectiveMax\(\)/g) || []
  assert.equal(dynamicLeases.length, 3, `期望 3 个动态租约点，实际 ${dynamicLeases.length}`)

  // 并发让位判断（canStartConcurrent）吃动态值
  assert.match(src, /foregroundYields\.activeCount\(\) < parallelPolicy\.effectiveMax\(\)/)

  // 需求数字进代码默认值：每租户 3、cap 30
  assert.match(src, /GROK_PARALLEL_PER_TENANT \|\| 3\b/)
  assert.match(src, /GROK_MAX_PARALLEL \|\| 30\b/)

  // 租户口径：handles 的 unique uid（owner 无 uid 按 appId 计一户）
  assert.match(src, /new Set\(handles\.map\(\(h\) => h\.ctx\?\.uid \|\| h\.appId\)\)\.size/)

  // shared 解构 + 字面量两侧都传 parallelPolicy（漏一侧 = startApp 内 ReferenceError）
  const sharedRefs = src.match(/^    parallelPolicy,$/gm) || []
  assert.ok(sharedRefs.length >= 2, `shared 两侧应各有 parallelPolicy，实际 ${sharedRefs.length}`)

  // healthz 必须暴露公式快照（perTenant/cap/tenants/effectiveMax）——容量的观测口
  assert.match(src, /parallelPolicy: parallelPolicy\.snapshot\(\)/)
  assert.match(src, /maxParallel: parallelPolicy\.effectiveMax\(\)/)
})
