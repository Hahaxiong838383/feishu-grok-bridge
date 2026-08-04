#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'

function option(name, fallback = '') {
  const index = process.argv.indexOf(name)
  return index >= 0 ? String(process.argv[index + 1] || '') : fallback
}

const input = path.resolve(option('--input'))
const output = path.resolve(option('--output'))
const sourceRoot = path.resolve(option('--source-root'))
const appRoot = path.resolve(option('--app-root', '/opt/h-platform/app'))
const stateRoot = path.resolve(option('--state-root', '/srv/h-platform'))
const guestHome = path.resolve(option('--guest-home', process.env.HOME || '/home/lima'))

if (!option('--input') || !option('--output') || !option('--source-root')) {
  throw new Error('usage: render-mini-b2-env.mjs --input FILE --output FILE --source-root DIR')
}

const text = await fs.readFile(input, 'utf8')
const lines = text.split('\n')
const entries = new Map()

for (const line of lines) {
  const match = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line)
  if (match) entries.set(match[1], match[2])
}

function unquote(value) {
  const source = String(value || '')
  if ((source.startsWith('"') && source.endsWith('"')) || (source.startsWith("'") && source.endsWith("'"))) {
    return source.slice(1, -1)
  }
  return source
}

function quoteLike(original, value) {
  const source = String(original || '')
  if (source.startsWith('"') && source.endsWith('"')) return `"${value}"`
  if (source.startsWith("'") && source.endsWith("'")) return `'${value}'`
  return value
}

function mapSourcePath(value) {
  const raw = unquote(value)
  if (!path.isAbsolute(raw) || (raw !== sourceRoot && !raw.startsWith(`${sourceRoot}${path.sep}`))) {
    return raw.replaceAll('127.0.0.1:10808', 'host.lima.internal:10808')
  }

  const relative = path.relative(sourceRoot, raw)
  const parts = relative.split(path.sep)
  let mapped
  if (relative === '') mapped = stateRoot
  else if (parts[0] === 'data' && parts[1] === 'users') mapped = path.join(stateRoot, 'users', ...parts.slice(2))
  else if (parts[0] === 'data') mapped = path.join(stateRoot, 'config', ...parts.slice(1))
  else if (parts[0] === 'workspace') mapped = path.join(stateRoot, 'workspace', ...parts.slice(1))
  else if (parts[0] === 'memory') mapped = path.join(stateRoot, 'memory', ...parts.slice(1))
  else if (parts[0] === 'shared') mapped = path.join(stateRoot, 'shared', ...parts.slice(1))
  else if (parts[0] === 'orgs') mapped = path.join(stateRoot, 'orgs', ...parts.slice(1))
  else mapped = path.join(stateRoot, relative)
  return mapped.replaceAll('127.0.0.1:10808', 'host.lima.internal:10808')
}

const overrides = new Map([
  ['H_EXECUTION_SITE', 'mini'],
  ['H_OWNER_EXECUTION_SITE', 'dev198'],
  ['H_APP_PLACEMENT_ENFORCE', '1'],
  ['H_USER_SANDBOX_MODE', 'bwrap'],
  ['H_INSTANCE_ID', 'mini-h-b2'],
  ['HEALTH_HOST', '127.0.0.1'],
  ['HEALTH_PORT', '18775'],
  ['H_USERS_FILE', path.join(stateRoot, 'config', 'users.json')],
  ['FEISHU_ACCOUNTS_FILE', path.join(stateRoot, 'config', 'accounts.json')],
  ['H_USERS_ROOT', path.join(stateRoot, 'users')],
  ['H_MEMORY_ROOT', path.join(stateRoot, 'memory')],
  ['H_MEMORY_LLM_URL', 'http://host.lima.internal:11434/v1'],
  ['H_MEMORY_EMBED_BASE_URL', 'http://host.lima.internal:11434/v1'],
  ['H_SHARED_ROOT', path.join(stateRoot, 'shared')],
  ['H_ORGS_ROOT', path.join(stateRoot, 'orgs')],
  ['H_OWNER_ROOT', path.join(stateRoot, 'owner-disabled')],
  ['H_RUNNER_WORKER_SOCKET', path.join(stateRoot, 'runtime', 'runner-worker.sock')],
  ['H_AI_MEMORY_BIN', path.join(guestHome, '.local', 'bin', 'ai-memory')],
  ['H_MEMORY_PROVISION_SCRIPT', path.join(appRoot, 'scripts', 'ai-memory-provision.sh')],
  ['GROK_BIN', path.join(guestHome, '.grok', 'bin', 'grok')],
  ['SANDBOX_GROK_BIN', path.join(guestHome, '.grok', 'bin', 'grok')],
  ['SANDBOX_NODE_DIR', path.join(guestHome, '.local', 'node')],
  ['H_PLATFORM_HOOKS_DIR', path.join(stateRoot, 'shared', 'hooks')],
  ['H_LARK_AUDIT_DIR', path.join(stateRoot, 'audit', 'lark-cli')],
  ['GROK_ALLOWED_ROOTS', stateRoot],
])

const rendered = []
const seen = new Set()
for (const line of lines) {
  const match = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line)
  if (!match) {
    rendered.push(line)
    continue
  }
  const [, key, original] = match
  seen.add(key)
  const next = overrides.has(key) ? overrides.get(key) : mapSourcePath(original)
  rendered.push(`${key}=${quoteLike(original, next)}`)
}

const missing = [...overrides.entries()].filter(([key]) => !seen.has(key))
if (missing.length) {
  rendered.push('', '# H Mini B2 · Lima managed overrides')
  for (const [key, value] of missing) rendered.push(`${key}=${value}`)
}

await fs.mkdir(path.dirname(output), { recursive: true, mode: 0o700 })
const temp = `${output}.tmp.${process.pid}`
await fs.writeFile(temp, `${rendered.join('\n').replace(/\n+$/, '')}\n`, { mode: 0o600 })
await fs.chmod(temp, 0o600)
await fs.rename(temp, output)
console.log(JSON.stringify({ ok: true, output, managedKeys: overrides.size }))
