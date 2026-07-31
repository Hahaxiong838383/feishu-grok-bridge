import fs from 'node:fs/promises'
import path from 'node:path'
import { ensureSigningKeyPair } from './token.mjs'

export const DEFAULT_PORTS = Object.freeze({
  router: 18110,
  policy: 18111,
  gateway: 18112,
  audit: 18113,
  tools: 18114,
  metrics: 18115,
})

export function buildConfig(overrides = {}) {
  const runtimeRoot = path.resolve(
    overrides.runtimeRoot || process.env.H_AB_RUNTIME_ROOT || path.join(process.cwd(), 'poc', 'mini-ab', '.runtime'),
  )
  const host = overrides.host || process.env.H_AB_HOST || '127.0.0.1'
  const ports = { ...DEFAULT_PORTS, ...(overrides.ports || {}) }
  const url = (name) => `http://${host}:${ports[name]}`
  return {
    runtimeRoot,
    host,
    ports,
    urls: {
      router: url('router'),
      policy: url('policy'),
      gateway: url('gateway'),
      audit: url('audit'),
      tools: url('tools'),
      metrics: url('metrics'),
    },
    files: {
      fakeToolState: path.join(runtimeRoot, 'state', 'fake-tools.json'),
      auditDb: path.join(runtimeRoot, 'state', 'audit.sqlite'),
      supervisorPid: path.join(runtimeRoot, 'run', 'supervisor.pid'),
    },
  }
}

export async function ensureRuntime(config) {
  await fs.mkdir(path.join(config.runtimeRoot, 'state'), { recursive: true, mode: 0o700 })
  await fs.mkdir(path.join(config.runtimeRoot, 'run'), { recursive: true, mode: 0o700 })
  await fs.mkdir(path.join(config.runtimeRoot, 'logs'), { recursive: true, mode: 0o700 })
  const keys = {}
  for (const name of ['identity', 'policy', 'gateway']) {
    keys[name] = await ensureSigningKeyPair(config.runtimeRoot, name)
  }
  return { ...config, keys }
}
