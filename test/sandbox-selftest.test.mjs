/**
 * 沙箱自检（2026-09-17 事故后加）：定期空跑一次沙箱，只验「引擎能不能被拉起来」，
 * 不调模型、不产生账单。触发点由川哥定：**每天凌晨 3–4 点** + **引擎二进制更新后**。
 *
 * 为什么需要它：那次故障期间 healthz 一直 18/18 connected、出口正常，
 * 而所有沙箱租户的任务在模型启动前就挂了七天。**连接绿证明不了程序能起来。**
 * 每次任务重算挂载参数（4d6eff0）能自愈「旧版本被删」这一类；
 * 救不回来的是软链本身断掉、二进制损坏、挂载矩阵坏掉——那些要靠这个自检发现。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createSandboxSelfTest } from '../lib/sandbox-selftest.mjs'

function fakeSpec(binPath) {
  return { uid: 'u-1', engine: 'grok', runtime: 'bwrap', grokBinHost: binPath, grokBin: '/sandbox/grok', bwrapBin: '/usr/bin/bwrap' }
}

function makeDeps({ exitCode = 0, binPath = '/bin/one', resolveBin = () => binPath, specs } = {}) {
  const runs = []
  return {
    runs,
    deps: {
      specs: specs || (() => [fakeSpec(binPath)]),
      buildArgs: (spec) => ['--ro-bind', spec.grokBinHost, spec.grokBin],
      resolveBin,
      run: async (bin, args) => {
        runs.push({ bin, args })
        if (exitCode !== 0) throw Object.assign(new Error(`exit ${exitCode}`), { code: exitCode })
        return { ok: true }
      },
      log: () => {},
    },
  }
}

test('自检成功：记录 ok、耗时、用到的二进制路径', async () => {
  const { deps, runs } = makeDeps({})
  const st = createSandboxSelfTest({ ...deps, now: () => 1000 })
  const r = await st.check('manual')
  assert.equal(r.ok, true)
  assert.equal(r.reason, 'manual')
  assert.equal(runs.length, 1, '必须真的起了一次进程')
  const snap = st.snapshot()
  assert.equal(snap.ok, true)
  assert.equal(snap.lastReason, 'manual')
  assert.equal(snap.consecutiveFails, 0)
})

test('自检失败：ok=false 且带错误原文，不抛给调用方', async () => {
  const { deps } = makeDeps({ exitCode: 1 })
  const st = createSandboxSelfTest({ ...deps, now: () => 1000 })
  const r = await st.check('nightly')
  assert.equal(r.ok, false)
  assert.match(String(st.snapshot().lastError), /exit 1/)
  assert.equal(st.snapshot().consecutiveFails, 1)
})

test('没有沙箱租户时跳过，不报失败（fail-open）', async () => {
  const { deps, runs } = makeDeps({ specs: () => [] })
  const st = createSandboxSelfTest({ ...deps, now: () => 1 })
  const r = await st.check('nightly')
  assert.equal(r.skipped, 'no-sandbox-app')
  assert.equal(r.ok, true)
  assert.equal(runs.length, 0)
})

test('引擎更新后触发：二进制真实路径变了才跑，没变不跑', async () => {
  let current = '/bin/v1'
  const { deps, runs } = makeDeps({ resolveBin: () => current })
  const st = createSandboxSelfTest({ ...deps, now: () => 1 })
  await st.tick() // 首次拿到规格：记基线 + 跑一次 startup
  assert.equal(runs.length, 1, '首次拿到规格要跑一次基线自检')
  assert.equal(st.snapshot().lastReason, 'startup')
  await st.tick()
  assert.equal(runs.length, 1, '没变就不跑')
  current = '/bin/v2'
  await st.tick()
  assert.equal(runs.length, 2, '路径变了必须再跑一次')
  assert.equal(st.snapshot().lastReason, 'engine-updated')
  await st.tick()
  assert.equal(runs.length, 2, '同一新版本不重复跑')
})

test('夜间窗口：进入 03:00–04:00 跑一次，同一天不重复', async () => {
  let t = Date.parse('2026-09-18T18:00:00Z') // 次日 02:00 CST
  const { deps, runs } = makeDeps({})
  const st = createSandboxSelfTest({ ...deps, now: () => t, nightlyHour: 3, timeZoneOffsetMin: 480 })
  await st.tick() // 首次：startup 基线
  assert.equal(runs.length, 1, '首次基线')
  await st.tick()
  assert.equal(runs.length, 1, '02:00 不在夜间窗口，不再跑')
  t = Date.parse('2026-09-18T19:20:00Z') // 03:20 CST
  await st.tick()
  assert.equal(runs.length, 2, '03:20 应触发')
  assert.equal(st.snapshot().lastReason, 'nightly')
  t = Date.parse('2026-09-18T19:50:00Z') // 03:50 CST 同一天
  await st.tick()
  assert.equal(runs.length, 2, '同一天不重复')
  t = Date.parse('2026-09-19T19:20:00Z') // 第二天 03:20
  await st.tick()
  assert.equal(runs.length, 3, '隔天要再跑')
})

test('自检自身抛错不传染调用方，且记为失败', async () => {
  const st = createSandboxSelfTest({
    specs: () => {
      throw new Error('boom')
    },
    buildArgs: () => [],
    resolveBin: () => '/bin/x',
    run: async () => ({ ok: true }),
    now: () => 1,
  })
  const r = await st.check('manual')
  assert.equal(r.ok, false)
  assert.match(String(r.error), /boom/)
})
