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
