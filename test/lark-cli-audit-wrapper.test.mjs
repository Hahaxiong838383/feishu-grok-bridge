/**
 * lark-cli-audit wrapper（P2 · 契约 2026-08-03.5）端到端单测：真实 spawn sh 脚本，
 * 用 stub 冒充真 CLI（$H_LARK_REAL），断言四件事：
 *   ① 身份硬约束：--as bot / config strict-mode 修改被拦（exit 1 + 结构化提示），
 *      查看类（无参 strict-mode、--help）放行；
 *   ② --as 值进审计（as=user|bot），拦截行带 (blocked:…) 标记；
 *   ③ 读取覆盖捕获：markdown `Meta:` 尾行 / JSON has_more → 补 meta= 审计行，
 *      has_more=true 时 stderr 出平台提示，stdout 原样透传、exit code 保真；
 *   ④ 既有行为回归：auth login fail-fast、非业务命令不捕获。
 *
 * 另附 ensureLarkStrictMode 单测（注入 run 记录器，不真起 CLI）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { ensureLarkStrictMode } from '../lib/sandbox.mjs'

const WRAPPER = new URL('../ops/lark-cli-audit', import.meta.url).pathname

async function makeStub(dir, { stdout = '', exit = 0 } = {}) {
  const stubOut = path.join(dir, 'stub-stdout.txt')
  const calls = path.join(dir, 'calls.log')
  await fs.writeFile(stubOut, stdout)
  const stub = path.join(dir, 'real-cli')
  await fs.writeFile(
    stub,
    `#!/bin/sh\necho "invoked:$@" >> "${calls}"\ncat "${stubOut}"\nexit ${exit}\n`,
    { mode: 0o755 },
  )
  return { stub, calls }
}

async function runWrapper(args, { stdout = '', exit = 0 } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'larkwrap-'))
  const { stub, calls } = await makeStub(dir, { stdout, exit })
  const logPath = path.join(dir, 'audit.log')
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', [WRAPPER, ...args], {
      env: {
        ...process.env,
        H_LARK_REAL: stub,
        H_LARK_AUDIT_LOG: logPath,
        H_AUDIT_UID: 'u-test',
        TMPDIR: dir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => {
      out += d
    })
    child.stderr.on('data', (d) => {
      err += d
    })
    child.on('error', reject)
    child.on('close', async (code) => {
      let log = ''
      let invoked = ''
      try {
        log = await fs.readFile(logPath, 'utf8')
      } catch {}
      try {
        invoked = await fs.readFile(calls, 'utf8')
      } catch {}
      resolve({ code, out, err, log, invoked })
    })
  })
}

test('--as bot 任意命令被拦：exit1 + json 提示 + 审计标记 + 真 CLI 未被调', async () => {
  const r = await runWrapper(['base', '+record-update', '--record-id', 'r1', '--as', 'bot', '--json'])
  assert.equal(r.code, 1)
  assert.match(r.out, /identity_policy/)
  assert.match(r.out, /用户本人身份/)
  assert.match(r.log, /\(blocked:identity-bot\)/)
  assert.match(r.log, /\tas=bot/)
  assert.equal(r.invoked, '', '被拦命令绝不能透传给真 CLI')
})

test('--as=bot 等号形式同样被拦；非 json 时提示走 stderr', async () => {
  const r = await runWrapper(['base', '+record-list', '--as=bot'])
  assert.equal(r.code, 1)
  assert.match(r.err, /用户本人身份/)
  assert.equal(r.invoked, '')
})

test('--as user 放行且值入审计', async () => {
  const r = await runWrapper(['base', '+record-get', '--record-id', 'r1', '--as', 'user'], {
    stdout: '{"ok":true}\n',
  })
  assert.equal(r.code, 0)
  assert.match(r.log, /\tas=user/)
  assert.match(r.invoked, /invoked:base \+record-get/)
})

test('config strict-mode 修改被拦、无参查看放行', async () => {
  const blocked = await runWrapper(['config', 'strict-mode', 'off'])
  assert.equal(blocked.code, 1)
  assert.match(blocked.err, /平台统一管理/)
  assert.match(blocked.log, /\(blocked:policy-config\)/)
  assert.equal(blocked.invoked, '')

  const view = await runWrapper(['config', 'strict-mode'], { stdout: 'strict-mode: user\n' })
  assert.equal(view.code, 0)
  assert.match(view.invoked, /invoked:config strict-mode/)

  const help = await runWrapper(['config', 'default-as', 'bot', '--help'], { stdout: 'help\n' })
  assert.equal(help.code, 0, '--help 是查帮助不是执行，必须放行')
})

test('markdown Meta 尾行捕获：meta 审计行 + stderr 平台提示 + stdout 透传', async () => {
  const md = '| a | b |\n| 1 | 2 |\n\nMeta: count=10; has_more=true; record_scope=all_records\n'
  const r = await runWrapper(['base', '+record-list', '--base-token', 'x', '--limit', '10'], { stdout: md })
  assert.equal(r.code, 0)
  assert.equal(r.out, md, 'stdout 必须原样透传')
  assert.match(r.log, /\tmeta=has_more:true,count:10,total:-/)
  assert.match(r.err, /未到末尾/)
})

test('json has_more:false 捕获：meta 行落账、无 stderr 提示', async () => {
  const js = '{\n  "data": {\n    "has_more": false,\n    "total": 38\n  }\n}\n'
  const r = await runWrapper(['base', '+record-list', '--base-token', 'x', '--format', 'json'], { stdout: js })
  assert.equal(r.code, 0)
  assert.match(r.log, /\tmeta=has_more:false,count:-,total:38/)
  assert.ok(!/未到末尾/.test(r.err), 'has_more=false 不该出提示')
})

test('捕获路径下真 CLI 退出码保真', async () => {
  const r = await runWrapper(['sheets', '+cells-get', '--range', 'A1'], { stdout: 'boom\n', exit: 3 })
  assert.equal(r.code, 3)
  assert.equal(r.out, 'boom\n')
})

test('无分页语义的输出不落 meta 行', async () => {
  const r = await runWrapper(['base', '+record-get', '--record-id', 'r1'], { stdout: '{"ok":true}\n' })
  assert.equal(r.code, 0)
  assert.ok(!/\tmeta=/.test(r.log))
})

test('管理类命令不进捕获路径（schema 直接 exec）', async () => {
  const r = await runWrapper(['schema', 'base.app.table.record.list'], { stdout: 'schema-out\n' })
  assert.equal(r.code, 0)
  assert.equal(r.out, 'schema-out\n')
  assert.ok(!/\tmeta=/.test(r.log))
})

test('回归：auth login fail-fast 仍生效且记 authreq', async () => {
  const r = await runWrapper(['auth', 'login', '--json'])
  assert.equal(r.code, 1)
  assert.match(r.out, /auth_delegated/)
  assert.match(r.log, /\(failfast:platform-takeover\)/)
  assert.match(r.log, /authreq=recommend/)
  assert.equal(r.invoked, '')
})

// ── ensureLarkStrictMode ────────────────────────────────────────────────

test('ensureLarkStrictMode：已是 user 直接短路，不起 CLI', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'strict-'))
  await fs.mkdir(path.join(dir, '.lark-cli'), { recursive: true })
  await fs.writeFile(path.join(dir, '.lark-cli', 'config.json'), JSON.stringify({ apps: [], strictMode: 'user' }))
  const runs = []
  const ok = await ensureLarkStrictMode({ userRootHost: dir, uid: 'u-t' }, { run: async (...a) => runs.push(a) })
  assert.equal(ok, true)
  assert.equal(runs.length, 0)
})

test('ensureLarkStrictMode：未钉死时走 CLI 设置（HOME 指向用户树）', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'strict-'))
  await fs.mkdir(path.join(dir, '.lark-cli'), { recursive: true })
  await fs.writeFile(path.join(dir, '.lark-cli', 'config.json'), JSON.stringify({ apps: [] }))
  const runs = []
  const ok = await ensureLarkStrictMode(
    { userRootHost: dir, uid: 'u-t' },
    {
      run: async (bin, args, env) => {
        runs.push({ args, home: env.HOME })
      },
    },
  )
  assert.equal(ok, true)
  assert.equal(runs.length, 1)
  assert.deepEqual(runs[0].args, ['config', 'strict-mode', 'user', '--global'])
  assert.equal(runs[0].home, dir)
})

test('ensureLarkStrictMode：没绑定 lark-cli（无 config）→ 无操作返回 false', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'strict-'))
  const runs = []
  const ok = await ensureLarkStrictMode({ userRootHost: dir, uid: 'u-t' }, { run: async (...a) => runs.push(a) })
  assert.equal(ok, false)
  assert.equal(runs.length, 0)
})

test('ensureLarkStrictMode：CLI 失败 fail-open 返回 false 不抛', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'strict-'))
  await fs.mkdir(path.join(dir, '.lark-cli'), { recursive: true })
  await fs.writeFile(path.join(dir, '.lark-cli', 'config.json'), JSON.stringify({ apps: [] }))
  const ok = await ensureLarkStrictMode(
    { userRootHost: dir, uid: 'u-t' },
    {
      run: async () => {
        throw new Error('cli exploded')
      },
    },
  )
  assert.equal(ok, false)
})

// ── P0a（契约 .7）：退出码入审计（rc= 行） ──────────────────────────────

test('业务命令成功 → 补 rc=0 行（与 cmd 行同 pid）', async () => {
  const r = await runWrapper(['base', '+record-list', '--base-token', 'x'], { stdout: 'row\n', exit: 0 })
  assert.equal(r.code, 0)
  const cmdPid = r.log.match(/pid=(\d+)\tcmd=/)?.[1]
  const rcPid = r.log.match(/pid=(\d+)\trc=0/)?.[1]
  assert.ok(cmdPid, '必须有 cmd 行')
  assert.equal(rcPid, cmdPid, 'rc 行必须与 cmd 行同 pid')
})

test('业务命令失败（权限类 rc=3）→ rc=3 入审计且 exit 保真', async () => {
  const r = await runWrapper(['okr', '+cycle-list', '--user-id', 'ou_x'], {
    stdout: '',
    exit: 3,
  })
  assert.equal(r.code, 3, 'wrapper 必须透传真实退出码')
  assert.match(r.log, /\trc=3\n/)
})

test('管理类命令（auth status）走 exec，无 rc 行', async () => {
  const r = await runWrapper(['auth', 'status'], { stdout: 'ok\n', exit: 0 })
  assert.equal(r.code, 0)
  assert.ok(!/\trc=/.test(r.log), '管理类不捕获，不该有 rc 行')
})

// ── tenant-only 只读白名单（2026-08-11 · 杨平绩效案）──────────────────
// 绩效族仅支持 tenant_access_token；user 身份必败且触发授权死循环。
// 放行=三重条件全中；其余 --as bot 一律照拦。

test('绩效 query 类 api --as bot 放行：POST review_templates/query', async () => {
  const r = await runWrapper(['api', 'POST', '/open-apis/performance/v2/review_templates/query', '--as', 'bot', '--json'], { stdout: '{"ok":true}\n' })
  assert.equal(r.code, 0)
  assert.match(r.invoked, /performance\/v2\/review_templates\/query/, '真 CLI 必须被调到')
})

test('绩效 query 类 api --as bot 放行：GET activity/query 带 query string', async () => {
  const r = await runWrapper(['api', 'GET', '/open-apis/performance/v2/activity/query?page_size=5', '--as', 'bot', '--json'], { stdout: '{"ok":true}\n' })
  assert.equal(r.code, 0)
  assert.ok(r.invoked.length > 0)
})

test('绩效写类路径 --as bot 仍拦：路径含 write', async () => {
  const r = await runWrapper(['api', 'POST', '/open-apis/performance/v2/review_datas/write', '--as', 'bot', '--json'])
  assert.equal(r.code, 1)
  assert.match(r.log, /\(blocked:identity-bot\)/)
  assert.equal(r.invoked, '', '写类绝不能透传')
})

test('非 performance 域 api --as bot 仍拦', async () => {
  const r = await runWrapper(['api', 'GET', '/open-apis/im/v1/messages', '--as', 'bot', '--json'])
  assert.equal(r.code, 1)
  assert.equal(r.invoked, '')
})

test('非 api 子命令 --as bot 仍拦：auth scopes', async () => {
  const r = await runWrapper(['auth', 'scopes', '--as', 'bot', '--json'])
  assert.equal(r.code, 1)
  assert.equal(r.invoked, '')
})

test('performance 末段非查询动词仍拦：semesters（无动词裸资源）', async () => {
  const r = await runWrapper(['api', 'GET', '/open-apis/performance/v2/semesters', '--as', 'bot', '--json'])
  assert.equal(r.code, 1)
  assert.equal(r.invoked, '')
})
