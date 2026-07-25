/**
 * 开场白冷却单测。
 *
 * 这条链路的失败模式是**刷屏**：进会话事件每次打开会话都触发，冷却算错
 * = 用户每点一下会话被推一张卡。所以 claim 的语义要逐条锁死。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { GreetingState } from '../lib/greeting-state.mjs'

async function tmpFile(name) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'greet-'))
  return path.join(dir, name)
}

const APP = 'cli_app1'
const U = 'ou_user1'

test('首次 claim 通过，冷却期内再 claim 拒绝', async () => {
  const g = new GreetingState(await tmpFile('s.json'), { cooldownMs: 1000 })
  assert.equal(await g.claim(APP, U, 1_000_000), true)
  assert.equal(await g.claim(APP, U, 1_000_500), false, '冷却期内必须拒')
  assert.equal(await g.claim(APP, U, 1_001_001), true, '过了冷却应放行')
})

test('isFirstTime 只在从未打过招呼时为真', async () => {
  const g = new GreetingState(await tmpFile('s.json'), { cooldownMs: 1000 })
  assert.equal(await g.isFirstTime(APP, U), true)
  await g.claim(APP, U, 1_000_000)
  assert.equal(await g.isFirstTime(APP, U), false)
})

test('不同 App / 不同用户互不干扰', async () => {
  const g = new GreetingState(await tmpFile('s.json'), { cooldownMs: 10_000 })
  assert.equal(await g.claim('cli_a', 'ou_1', 100), true)
  assert.equal(await g.claim('cli_b', 'ou_1', 100), true, '换 App 应独立计')
  assert.equal(await g.claim('cli_a', 'ou_2', 100), true, '换用户应独立计')
  assert.equal(await g.claim('cli_a', 'ou_1', 200), false)
})

test('缺 appId/openId 一律不打招呼', async () => {
  const g = new GreetingState(await tmpFile('s.json'))
  assert.equal(await g.claim('', U), false)
  assert.equal(await g.claim(APP, ''), false)
})

test('cooldownMs=0 时每次都放行（用于调试）', async () => {
  const g = new GreetingState(await tmpFile('s.json'), { cooldownMs: 0 })
  assert.equal(await g.claim(APP, U, 100), true)
  assert.equal(await g.claim(APP, U, 100), true)
})

test('状态落盘并可被新实例读回（重启不该重复打招呼）', async () => {
  const f = await tmpFile('s.json')
  const g1 = new GreetingState(f, { cooldownMs: 60_000 })
  assert.equal(await g1.claim(APP, U, 1_000_000), true)
  await g1._save()
  const g2 = new GreetingState(f, { cooldownMs: 60_000 })
  assert.equal(await g2.claim(APP, U, 1_000_100), false, '重启后仍应在冷却内')
  assert.equal(await g2.isFirstTime(APP, U), false)
})

test('落盘是原子替换，不留半个 JSON', async () => {
  const f = await tmpFile('s.json')
  const g = new GreetingState(f, { cooldownMs: 1000 })
  await g.claim(APP, U, 1)
  await g._save()
  const raw = await fs.readFile(f, 'utf8')
  assert.doesNotThrow(() => JSON.parse(raw))
  await assert.rejects(fs.access(`${f}.tmp`), '临时文件应已被 rename 掉')
})

test('读盘损坏时 fail-closed：不打招呼，而不是狂打', async () => {
  const f = await tmpFile('s.json')
  await fs.writeFile(f, '{ 这不是合法 JSON', 'utf8')
  const g = new GreetingState(f, { cooldownMs: 1000 })
  assert.equal(await g.claim(APP, U, 1), false, '读不出来时宁可不打招呼')
})
