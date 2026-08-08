import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHmac } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'

import { createCompanyHEngineWorker, loadWorkerConfig } from '../company-h-engine-worker.mjs'

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return server.address().port
}

function signed(secret, body, timestamp = Date.now()) {
  return {
    'content-type': 'application/json',
    'x-h-engine-timestamp': String(timestamp),
    'x-h-engine-signature': createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex'),
  }
}

test('临时 H Worker 强制 HMAC 并只返回 Grok 最终文本', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'company-h-worker-'))
  const grokHome = path.join(root, '.grok')
  const grokBin = path.join(root, 'grok')
  await fs.mkdir(grokHome)
  await fs.writeFile(path.join(grokHome, 'auth.json'), '{}')
  await fs.writeFile(grokBin, '#!/bin/sh\n')
  await fs.chmod(grokBin, 0o700)
  const secret = 'w'.repeat(48)
  const spawnFn = () => {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => {}
    queueMicrotask(() => {
      child.stdout.end('权限化回答')
      child.stderr.end()
      child.emit('close', 0)
    })
    return child
  }
  const server = createCompanyHEngineWorker({
    config: {
      secret,
      grokBin,
      grokHome,
      home: root,
      workspace: root,
      proxyUrl: '',
      maxClockSkewMs: 300_000,
      maxBodyBytes: 8192,
      maxOutputBytes: 8192,
      timeoutMs: 1000,
      maxConcurrency: 1,
    },
    spawnFn,
  })
  const port = await listen(server)
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const body = JSON.stringify({ prompt: '只根据证据回答' })
  const forbidden = await fetch(`http://127.0.0.1:${port}/v1/infer`, { method: 'POST', body })
  assert.equal(forbidden.status, 403)
  const accepted = await fetch(`http://127.0.0.1:${port}/v1/infer`, { method: 'POST', headers: signed(secret, body), body })
  const payload = await accepted.json()
  assert.equal(accepted.status, 200)
  assert.equal(payload.reply, '权限化回答')
  assert.equal(payload.runtime.credentialMode, 'existing-h-platform-oauth')
})

test('正式凭据模式使用独立 HOME 与 Grok 凭据目录', () => {
  const config = loadWorkerConfig({
    H_ENGINE_WORKER_SECRET: 's'.repeat(48),
    H_ENGINE_WORKER_HOME: '/srv/h-platform/company-agent-home',
    H_ENGINE_WORKER_CREDENTIAL_MODE: 'company-dedicated-oauth',
  })
  assert.equal(config.home, '/srv/h-platform/company-agent-home')
  assert.equal(config.grokHome, '/srv/h-platform/company-agent-home/.grok')
  assert.equal(config.credentialMode, 'company-dedicated-oauth')
})

test('CPA 模式通过 Grok Build 自定义模型别名注入密钥', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'company-h-worker-cpa-'))
  const grokHome = path.join(root, '.grok')
  const grokBin = path.join(root, 'grok')
  await fs.mkdir(grokHome)
  await fs.writeFile(path.join(grokHome, 'config.toml'), '[models]\n')
  await fs.writeFile(grokBin, '#!/bin/sh\n')
  await fs.chmod(grokBin, 0o700)
  const secret = 'c'.repeat(48)
  let spawnArgs
  let spawnOptions
  const spawnFn = (_bin, args, options) => {
    spawnArgs = args
    spawnOptions = options
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => {}
    queueMicrotask(() => {
      child.stdout.end('CPA 权限化回答')
      child.stderr.end()
      child.emit('close', 0)
    })
    return child
  }
  const config = loadWorkerConfig({
    HOME: root,
    H_ENGINE_WORKER_SECRET: secret,
    H_ENGINE_WORKER_HOME: root,
    H_ENGINE_WORKER_WORKSPACE: root,
    H_ENGINE_WORKER_CREDENTIAL_MODE: 'cpa-api-key',
    H_ENGINE_WORKER_PROVIDER: 'cpa-openai-compatible',
    H_ENGINE_WORKER_MODEL: 'grok-4.5',
    H_ENGINE_WORKER_GROK_MODEL: 'cpa-grok-4-5',
    CPA_API_KEY: 'k'.repeat(48),
    GROK_BIN: grokBin,
    GROK_HOME: grokHome,
  })
  const server = createCompanyHEngineWorker({ config, spawnFn })
  const port = await listen(server)
  t.after(() => new Promise((resolve) => server.close(resolve)))

  const readiness = await fetch(`http://127.0.0.1:${port}/readyz`).then((response) => response.json())
  assert.equal(readiness.ready, true)
  assert.equal(readiness.provider, 'cpa-openai-compatible')
  assert.equal(readiness.model, 'grok-4.5')

  const body = JSON.stringify({ prompt: '只根据证据回答' })
  const accepted = await fetch(`http://127.0.0.1:${port}/v1/infer`, { method: 'POST', headers: signed(secret, body), body })
  const payload = await accepted.json()
  assert.equal(payload.reply, 'CPA 权限化回答')
  assert.deepEqual(spawnArgs.slice(0, 2), ['--model', 'cpa-grok-4-5'])
  assert.equal(spawnOptions.env.CPA_API_KEY, 'k'.repeat(48))
  assert.equal(spawnArgs.includes('k'.repeat(48)), false)
  assert.equal(payload.runtime.provider, 'cpa-openai-compatible')
  assert.equal(payload.runtime.model, 'grok-4.5')
})
