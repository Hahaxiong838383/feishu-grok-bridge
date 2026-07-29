import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import test from 'node:test'

import { ensureLarkCliConfig } from '../lib/lark-cli-scaffold.mjs'

test('新用户用现有 Bot 凭据初始化 lark-cli，secret 只走 stdin', async (t) => {
  const userRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'h-lark-scaffold-'))
  t.after(() => fs.rm(userRoot, { recursive: true, force: true }))
  const secret = 'secret-value-must-not-enter-argv'
  let captured = null
  let stdin = ''
  const spawnFn = (bin, args, opts) => {
    captured = { bin, args, opts }
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdin = new Writable({
      write(chunk, _encoding, callback) {
        stdin += chunk.toString('utf8')
        callback()
      },
      final(callback) {
        fs.mkdir(path.join(userRoot, '.lark-cli'), { recursive: true })
          .then(() => fs.writeFile(
            path.join(userRoot, '.lark-cli', 'config.json'),
            '{"apps":[{"appId":"cli_test"}]}\n',
          ))
          .then(() => {
            callback()
            child.emit('close', 0)
          }, callback)
      },
    })
    return child
  }
  const result = await ensureLarkCliConfig({
    userRoot,
    appId: 'cli_test',
    appSecret: secret,
    brand: 'feishu',
    cliBin: '/bin/lark-cli',
    spawnFn,
  })
  assert.equal(result.created, true)
  assert.equal(stdin, secret)
  assert.deepEqual(captured.args.slice(0, 5), ['config', 'init', '--app-id', 'cli_test', '--app-secret-stdin'])
  assert.doesNotMatch(JSON.stringify(captured), new RegExp(secret))
  assert.equal(captured.opts.env.HOME, userRoot)
  assert.equal(captured.opts.env.LARK_CLI_NO_PROXY, '1')
})

test('已有配置幂等跳过，不重复写凭据', async (t) => {
  const userRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'h-lark-scaffold-existing-'))
  t.after(() => fs.rm(userRoot, { recursive: true, force: true }))
  await fs.mkdir(path.join(userRoot, '.lark-cli'), { recursive: true })
  await fs.writeFile(
    path.join(userRoot, '.lark-cli', 'config.json'),
    '{"apps":[{"appId":"cli_test"}]}\n',
  )
  let spawned = false
  const result = await ensureLarkCliConfig({
    userRoot,
    appId: 'cli_test',
    appSecret: 'secret',
    spawnFn: () => {
      spawned = true
      throw new Error('must not spawn')
    },
  })
  assert.equal(result.created, false)
  assert.equal(result.migrated, undefined)
  assert.equal(spawned, false)
})

test('旧 App 配置先备份，再迁移到当前 Bot App', async (t) => {
  const userRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'h-lark-scaffold-migrate-'))
  t.after(() => fs.rm(userRoot, { recursive: true, force: true }))
  const configFile = path.join(userRoot, '.lark-cli', 'config.json')
  await fs.mkdir(path.dirname(configFile), { recursive: true })
  await fs.writeFile(configFile, '{"apps":[{"appId":"cli_old"}]}\n')
  const spawnFn = () => {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdin = new Writable({
      write(_chunk, _encoding, callback) {
        callback()
      },
      final(callback) {
        fs.writeFile(configFile, '{"apps":[{"appId":"cli_current"}]}\n')
          .then(() => {
            callback()
            child.emit('close', 0)
          }, callback)
      },
    })
    return child
  }
  const result = await ensureLarkCliConfig({
    userRoot,
    appId: 'cli_current',
    appSecret: 'secret',
    spawnFn,
  })
  assert.equal(result.created, false)
  assert.equal(result.migrated, true)
  assert.equal(JSON.parse(await fs.readFile(configFile, 'utf8')).apps[0].appId, 'cli_current')
  assert.equal(JSON.parse(await fs.readFile(result.backupFile, 'utf8')).apps[0].appId, 'cli_old')
})

test('迁移失败时恢复旧 App 配置', async (t) => {
  const userRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'h-lark-scaffold-rollback-'))
  t.after(() => fs.rm(userRoot, { recursive: true, force: true }))
  const configFile = path.join(userRoot, '.lark-cli', 'config.json')
  await fs.mkdir(path.dirname(configFile), { recursive: true })
  const original = '{"apps":[{"appId":"cli_old"}]}\n'
  await fs.writeFile(configFile, original)
  const spawnFn = () => {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdin = new Writable({
      write(_chunk, _encoding, callback) {
        callback()
      },
      final(callback) {
        fs.writeFile(configFile, '{"apps":[{"appId":"cli_wrong"}]}\n')
          .then(() => {
            callback()
            child.emit('close', 0)
          }, callback)
      },
    })
    return child
  }
  await assert.rejects(
    ensureLarkCliConfig({
      userRoot,
      appId: 'cli_current',
      appSecret: 'secret',
      spawnFn,
    }),
    /did not select current app/,
  )
  assert.equal(await fs.readFile(configFile, 'utf8'), original)
})
