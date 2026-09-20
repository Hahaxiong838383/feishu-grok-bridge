import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  ensureScheduleCliInstalled,
  startScheduleActionGateway,
} from '../lib/schedule-action-gateway.mjs'

function runCli(file, args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

test('Mini B2 租户 Unix Socket 网关：CLI 同步创建/查询/取消，uid 由宿主绑定且 socket=0600', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-schedule-gateway-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const userRoot = path.join(root, 'users', 'u-a')
  const sharedRoot = path.join(root, 'shared')
  const calls = []
  const controlClient = {
    enabled: true,
    async scheduleAction(uid, action, body) {
      calls.push({ uid, action, body })
      if (action === 'create') return { ok: true, schedule: { id: 'once-test', status: 'pending', ...body } }
      if (action === 'list') return { ok: true, schedules: [{ id: 'once-test', status: 'pending' }] }
      return { ok: true, schedule: { id: body.id, status: 'cancelled' } }
    },
  }
  const cli = await ensureScheduleCliInstalled({
    sourceFile: path.resolve('scripts/h-schedule.mjs'),
    sharedRoot,
  })
  const gateway = await startScheduleActionGateway({ uid: 'u-a', userRoot, controlClient })
  t.after(() => gateway.close())
  const mode = (await fs.stat(gateway.socketPath)).mode & 0o777
  assert.equal(mode, 0o600)
  const env = { ...process.env, H_SCHEDULE_SOCKET: gateway.socketPath }

  const created = await runCli(cli, [
    'create', '--name', '合同提醒', '--run-at', '2026-08-05T20:00:00+08:00',
    '--recipient', '川哥', '--content', '检查合同',
  ], env)
  assert.equal(created.code, 0, created.stderr)
  assert.equal(JSON.parse(created.stdout).schedule.id, 'once-test')
  assert.equal(calls[0].uid, 'u-a', '租户 uid 必须由 socket 宿主绑定，不能由 CLI 传入')
  assert.equal(calls[0].body.recipient, '川哥', 'CLI 必须原样传递授权收件人名称，由控制面做授权解析')

  const listed = await runCli(cli, ['list'], env)
  assert.equal(listed.code, 0, listed.stderr)
  assert.equal(JSON.parse(listed.stdout).schedules.length, 1)

  const cancelled = await runCli(cli, ['cancel', '--id', 'once-test'], env)
  assert.equal(cancelled.code, 0, cancelled.stderr)
  assert.equal(JSON.parse(cancelled.stdout).schedule.status, 'cancelled')
  assert.deepEqual(calls.map((call) => call.action), ['create', 'list', 'cancel'])

  // 2026-09-20 账本：bridge 对账「有提醒意图却无成功回执」的依据。成功 create 记 id/status。
  const ledger = gateway.ledgerSince(0)
  assert.deepEqual(ledger.map((entry) => [entry.action, entry.ok]), [['create', true], ['list', true], ['cancel', true]])
  assert.equal(ledger[0].id, 'once-test')
  assert.equal(ledger[0].status, 'pending')
  assert.ok(ledger.every((entry) => Number.isFinite(entry.at)))
  assert.deepEqual(gateway.ledgerSince(Date.now() + 60_000), [], '窗口之外不该有条目')
})

test('create 被控制面 4xx：CLI 退出 1 + 印出「未创建任何提醒」指引，账本记失败与原因', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-schedule-gateway-fail-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const userRoot = path.join(root, 'users', 'u-b')
  const controlClient = {
    enabled: true,
    async scheduleAction() {
      const error = new Error('control /internal/schedule-action: 每人最多 20 个待触发的一次性提醒，本次没有创建；用 h-schedule list 查看')
      error.status = 400
      throw error
    },
  }
  const cli = await ensureScheduleCliInstalled({
    sourceFile: path.resolve('scripts/h-schedule.mjs'),
    sharedRoot: path.join(root, 'shared'),
  })
  const gateway = await startScheduleActionGateway({ uid: 'u-b', userRoot, controlClient })
  t.after(() => gateway.close())
  const env = { ...process.env, H_SCHEDULE_SOCKET: gateway.socketPath }

  const failed = await runCli(cli, [
    'create', '--name', '提醒', '--run-at', '2026-09-21T09:00:00+08:00', '--recipient', '川哥', '--content', 'x',
  ], env)
  assert.equal(failed.code, 1)
  assert.equal(failed.stdout, '', '失败不得输出假回执')
  assert.match(failed.stderr, /每人最多 20 个待触发的一次性提醒/)
  assert.match(failed.stderr, /未创建任何提醒/, '模型要看到「该怎么回」的指引')
  assert.match(failed.stderr, /没有设置成功/)

  const listFail = await runCli(cli, ['list'], env)
  assert.equal(listFail.code, 1)
  assert.doesNotMatch(listFail.stderr, /未创建任何提醒/, '指引只在 create 失败时印')

  const ledger = gateway.ledgerSince(0)
  assert.deepEqual(ledger.map((entry) => [entry.action, entry.ok]), [['create', false], ['list', false]])
  assert.match(ledger[0].error, /每人最多 20 个/)
})

test('CLI 在网关缺失时 fail-loud，不得输出假回执', async () => {
  const result = await runCli(path.resolve('scripts/h-schedule.mjs'), ['list'], {
    ...process.env,
    H_SCHEDULE_SOCKET: path.join(os.tmpdir(), `missing-${process.pid}.sock`),
  })
  assert.notEqual(result.code, 0)
  assert.match(result.stderr, /h-schedule:/)
  assert.equal(result.stdout, '')
})
