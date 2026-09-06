/** 重启伤害报告：gap / 建连窗口 / 首 60 s 入站与「断连期产生」计数 / 停机落盘。 */
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createRestartReporter } from '../lib/restart-report.mjs'

test('停机落盘 → 下次启动读回算 gap；建连窗口；60 s 内入站与补推计数；时延', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-restart-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  const stateFile = path.join(dir, 'last-shutdown.json')
  let clock = 1_757_000_000_000
  const now = () => clock
  const a = createRestartReporter({ stateFile, now })
  a.markShutdown({ inflight: 2 })
  clock += 8_000 // 进程重启用了 8 s
  const b = createRestartReporter({ stateFile, now })
  await b.loadPrevious()
  clock += 5_000 // 建连 5 s
  b.markAllConnected(18)
  const connectedAt = clock
  // 断连期（connectedAt 之前）产生、现在才送到的消息：lag 6 s，算 redelivered
  clock += 1_000
  assert.equal(b.noteInbound({ createTime: connectedAt - 5_000 }), 6_000)
  // 连上之后才产生的普通消息：不算 redelivered
  clock += 1_000
  assert.equal(b.noteInbound({ createTime: clock - 200 }), 200)
  // 没有 create_time → null，不算时延
  assert.equal(b.noteInbound({}), null)
  // 60 s 窗口之外的不计入
  clock += 70_000
  b.noteInbound({ createTime: clock - 100 })
  const s = b.snapshot()
  assert.equal(s.gapMs, 13_000)
  assert.equal(s.connectWindowMs, 5_000)
  assert.equal(s.appCount, 18)
  assert.equal(s.previousInflight, 2)
  assert.equal(s.inboundInFirst60s, 3)
  assert.equal(s.redeliveredInFirst60s, 1)
  assert.equal(s.maxInboundLagMs, 6_000)
  assert.match(s.previousShutdownAt, /^2025-/)
})

test('没有上次停机记录：gap 为 null，其余照常；未连上前入站不计窗口', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-restart-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  const r = createRestartReporter({ stateFile: path.join(dir, 'none.json'), now: () => 1_757_000_000_000 })
  assert.equal(await r.loadPrevious(), null)
  r.noteInbound({ createTime: 1_757_000_000_000 })
  const s = r.snapshot()
  assert.equal(s.gapMs, null)
  assert.equal(s.connectWindowMs, null)
  assert.equal(s.inboundInFirst60s, 0)
})
