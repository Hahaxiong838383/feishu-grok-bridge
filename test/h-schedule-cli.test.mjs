/**
 * H-0094：h-schedule CLI 参数面。
 * 互斥与用法属 CLI 自己的门（server 收不到这类请求），负向锁死。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'h-schedule.mjs')

function run(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, H_SCHEDULE_SOCKET: '/tmp/h-schedule-test-nonexistent.sock', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (c) => { out += c })
    child.stderr.on('data', (c) => { err += c })
    child.on('close', (code) => resolve({ code, out, err }))
  })
}

test('CLI：--run-at 与 --daily-at 互斥', async () => {
  const r = await run(['create', '--run-at', '2030-01-01T09:00:00+08:00', '--daily-at', '09:00', '--content', 'x'])
  assert.equal(r.code, 1)
  assert.match(r.err, /只能选一个/)
})

test('CLI：未知命令给出含 daily 的用法', async () => {
  const r = await run(['wat'])
  assert.equal(r.code, 1)
  assert.match(r.err, /--daily-at/)
})

test('CLI：缺 H_SCHEDULE_SOCKET 报不可用', async () => {
  const r = await run(['list'], { H_SCHEDULE_SOCKET: '' })
  assert.equal(r.code, 1)
  assert.match(r.err, /H_SCHEDULE_SOCKET/)
})
