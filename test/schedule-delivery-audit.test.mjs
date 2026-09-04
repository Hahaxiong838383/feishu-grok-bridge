import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { countDeliverySends } from '../lib/schedule-delivery-audit.mjs'

// TSV 样本逐字节按生产格式造（tab 分隔；错格式=判据套错载体，恒 0）
const LINES = [
  '2026-09-04T00:41:00Z\tuid=u-test\tpid=1\tcmd=im +chat-messages-list --as\tas=user',
  '2026-09-04T00:42:00Z\tuid=u-test\tpid=2\tcmd=im +messages-send --as --user-id --markdown\tas=user',
  '2026-09-04T00:43:00Z\tuid=u-test\tpid=3\tcmd=docs +create --as\tas=user',
  '2026-09-04T00:44:00Z\tuid=u-test\tpid=4\tcmd=im +messages-reply --as\tas=user',
  '2026-09-04T00:45:00Z\tuid=u-test\tpid=5\tcmd=im +messages-search --as\tas=user',
]

test('对账：只数发送类命令，读类不算（正负锚同卷）', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-audit-'))
  await fs.writeFile(path.join(dir, 'u-test.log'), LINES.join('\n') + '\n')
  const r = await countDeliverySends({ auditDir: dir, uid: 'u-test', sinceMs: Date.parse('2026-09-04T00:40:00Z') })
  assert.equal(r.available, true)
  assert.equal(r.sends, 2, 'send + reply 各 1；list/search/docs 不算')
  await fs.rm(dir, { recursive: true, force: true })
})

test('对账：sinceMs 窗口生效——窗口前的发送不算', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-audit-'))
  await fs.writeFile(path.join(dir, 'u-test.log'), LINES.join('\n') + '\n')
  const r = await countDeliverySends({ auditDir: dir, uid: 'u-test', sinceMs: Date.parse('2026-09-04T00:43:30Z') })
  assert.equal(r.sends, 1, '只剩 00:44 的 reply')
  await fs.rm(dir, { recursive: true, force: true })
})

test('对账：audit 文件不存在 = available:false，绝不冒充「0 次发送」', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-audit-'))
  const r = await countDeliverySends({ auditDir: dir, uid: 'u-nolog', sinceMs: 0 })
  assert.equal(r.available, false, '「没日志」和「没发送」必须可区分（阴性二义性）')
  await fs.rm(dir, { recursive: true, force: true })
})
