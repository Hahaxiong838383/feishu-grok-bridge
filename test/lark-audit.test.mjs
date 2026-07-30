/**
 * lark-cli 审计（A 方案）测试。锁三类东西：
 *  ① 解析与读写判定（清单措辞的依据）
 *  ② 增量读取 + truncate 篡改检测
 *  ③ 沙箱挂载的**顺序**与**灰度开关关闭时的零影响** —— 这两条是 R1/R3 的护栏：
 *     wrapper 必须排在 nodeDir 整目录 ro-bind 之后（否则被盖回去，审计静默失效），
 *     setenv 必须排在 --clearenv 之后（否则被清掉，wrapper 找不到真二进制）。
 *
 * 跑：node --test test/lark-audit.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createLarkAudit, parseAuditLine } from '../lib/lark-audit.mjs'
import {
  buildBwrapArgs,
  larkAuditEnabledFor,
  resolveSandboxSpec,
  SANDBOX_LARK_AUDIT_LOG,
  SANDBOX_LARK_CLI_BIN,
  SANDBOX_LARK_REAL,
  SANDBOX_NODE_DIR,
} from '../lib/sandbox.mjs'

const LINE = (cmd, uid = 'u-1') =>
  `2026-07-30T06:51:07Z\tuid=${uid}\tpid=123\tcmd=${cmd}`

test('① parseAuditLine：结构与读写判定', () => {
  const w = parseAuditLine(LINE('sheets +cells-set --range --cells --as'))
  assert.equal(w.kind, 'write')
  assert.equal(w.head, 'sheets +cells-set')
  assert.equal(w.uid, 'u-1')

  assert.equal(parseAuditLine(LINE('sheets +cells-set-style --font-color')).kind, 'write')
  assert.equal(parseAuditLine(LINE('docs +update --doc --content')).kind, 'write')
  assert.equal(parseAuditLine(LINE('sheets spreadsheets create --data')).kind, 'write')
  assert.equal(parseAuditLine(LINE('im messages create --data')).kind, 'write')

  assert.equal(parseAuditLine(LINE('sheets +cells-get --range --include')).kind, 'read')
  assert.equal(parseAuditLine(LINE('wiki spaces get_node --params')).kind, 'read')
  assert.equal(parseAuditLine(LINE('sheets +changeset-get --start-revision')).kind, 'read')
  assert.equal(parseAuditLine(LINE('docs +fetch --doc')).kind, 'read')
  assert.equal(parseAuditLine(LINE('auth status')).kind, 'read')
  assert.equal(parseAuditLine(LINE('schema sheets.spreadsheets.create')).kind, 'read')

  assert.equal(parseAuditLine('garbage line'), null)
})

test('② 增量读取：只拿 offset 之后的行', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'audit-'))
  const p = path.join(dir, 'u.log')
  await fs.writeFile(p, LINE('sheets +cells-get') + '\n')
  const a = createLarkAudit()
  const h = await a.begin(p)
  assert.ok(h && h.offset > 0, 'begin 应记下当前尺寸')

  await fs.appendFile(p, LINE('sheets +cells-set') + '\n' + LINE('sheets +cells-get') + '\n')
  const r = await a.collect(h)
  assert.equal(r.calls.length, 2, '只应看到 begin 之后的两行')
  assert.equal(r.writes.length, 1)
  assert.equal(r.reads, 1)
  assert.equal(r.tampered, false)
})

test('③ truncate 篡改被抓到', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'audit-'))
  const p = path.join(dir, 'u.log')
  await fs.writeFile(p, LINE('sheets +cells-get') + '\n' + LINE('docs +update') + '\n')
  const a = createLarkAudit()
  const h = await a.begin(p)
  await fs.writeFile(p, '') // Bot 清空日志
  const r = await a.collect(h)
  assert.equal(r.tampered, true, '尺寸变小必须判为篡改')
  assert.match(a.formatFactLine(r), /异常|截断/)
})

test('④ 清单措辞：零调用 / 只读 / 含写入', async () => {
  const a = createLarkAudit()
  assert.match(a.formatFactLine({ calls: [], writes: [], reads: 0, others: 0, tampered: false }),
    /未调用任何飞书命令/)

  const readOnly = {
    calls: [parseAuditLine(LINE('wiki spaces get_node')), parseAuditLine(LINE('sheets +cells-get'))],
    writes: [], reads: 2, others: 0, tampered: false,
  }
  const s1 = a.formatFactLine(readOnly)
  assert.match(s1, /均无写入/)
  assert.match(s1, /sheets \+cells-get/)
  // 这正是 2026-07-30 事故的形状：只读却声称已写入
  assert.doesNotMatch(s1, /已验证|已写入成功/, '措辞不得暗示写入成功')

  const withWrite = {
    calls: [parseAuditLine(LINE('sheets +cells-set')), parseAuditLine(LINE('sheets +cells-get'))],
    writes: [parseAuditLine(LINE('sheets +cells-set'))], reads: 1, others: 0, tampered: false,
  }
  const s2 = a.formatFactLine(withWrite)
  assert.match(s2, /含写入 1 次/)
  assert.match(s2, /sheets \+cells-set/)
  assert.doesNotMatch(s2, /已验证/, '有写命令也不等于写成功，措辞不得越界')
})

test('⑤ 灰度开关：空/0/off 关，all/1 全开，否则按 uid 白名单', () => {
  assert.equal(larkAuditEnabledFor('u-1', {}), false)
  assert.equal(larkAuditEnabledFor('u-1', { H_LARK_AUDIT: '' }), false)
  assert.equal(larkAuditEnabledFor('u-1', { H_LARK_AUDIT: '0' }), false)
  assert.equal(larkAuditEnabledFor('u-1', { H_LARK_AUDIT: 'off' }), false)
  assert.equal(larkAuditEnabledFor('u-1', { H_LARK_AUDIT: 'all' }), true)
  assert.equal(larkAuditEnabledFor('u-1', { H_LARK_AUDIT: '1' }), true)
  assert.equal(larkAuditEnabledFor('rayman.chen', { H_LARK_AUDIT: 'rayman.chen' }), true)
  assert.equal(larkAuditEnabledFor('u-1', { H_LARK_AUDIT: 'rayman.chen' }), false)
  assert.equal(larkAuditEnabledFor('u-1', { H_LARK_AUDIT: 'rayman.chen, u-1 ' }), true)
  assert.equal(larkAuditEnabledFor(null, { H_LARK_AUDIT: 'rayman.chen' }), false)
})

/** buildSandboxSpec 要求 ctx 能推出 userRootHost（allowedRoots[0] 或 dirname(cwd)）。 */
const CTX = (uid = 'u-1') => ({
  kind: 'user',
  uid,
  cwd: `/srv/h-platform/users/${uid}/workspace`,
})
const OPTS = (env = {}) => ({
  env: { HOME: '/home/chuan', ...env },
  grokBinHost: '/home/chuan/.grok/bin/grok',
  nodeDirHost: '/home/chuan/.local/node',
  sharedHost: '/srv/h-platform/shared',
  bwrapBin: '/usr/bin/bwrap',
})

test('⑥ 关闭时对 bwrap 参数零影响（R1 护栏）', async () => {
  const spec = await resolveSandboxSpec(CTX(), OPTS({ H_LARK_AUDIT: '0' }))
  const args = buildBwrapArgs(spec)
  const joined = args.join(' ')
  assert.equal(spec.larkAudit, false)
  assert.doesNotMatch(joined, /lark-cli-real|lark-audit|H_AUDIT_UID/, '关闭时不得出现任何审计参数')
})

test('⑦ 开启时挂载顺序正确：wrapper 必须在 nodeDir 之后，setenv 在 clearenv 之后', () => {
  // 直接构造 spec，绕开文件存在性检查（那条在 resolveSandboxSpec，见 ⑧）
  const spec = {
    kind: 'user', uid: 'u-1', engine: 'grok',
    userRootHost: '/srv/h-platform/users/u-1', home: '/home/agent',
    cwd: '/home/agent/workspace', cwdHost: '/x',
    grokBinHost: '/g', nodeDirHost: '/n', sharedHost: '/s', orgHost: null,
    larkAudit: true,
    larkCliRealHost: '/n/lib/node_modules/@larksuite/cli/bin/lark-cli',
    larkAuditWrapperHost: '/s/bin/lark-cli-audit',
    larkAuditLogHost: '/srv/h-platform/audit/lark-cli/u-1.log',
    grokBin: '/opt/grok',
  }
  const args = buildBwrapArgs(spec)
  const idx = (s) => args.indexOf(s)

  // 三个挂载都在
  assert.ok(idx(SANDBOX_LARK_REAL) > 0, '真二进制换挂点缺失')
  assert.ok(idx(SANDBOX_LARK_CLI_BIN) > 0, 'wrapper 覆盖挂载缺失')
  assert.ok(idx(SANDBOX_LARK_AUDIT_LOG) > 0, '审计日志挂载缺失')

  // 顺序：nodeDir 整目录 ro-bind 必须早于 wrapper 覆盖，否则审计静默失效
  assert.ok(
    idx(SANDBOX_NODE_DIR) < idx(SANDBOX_LARK_CLI_BIN),
    'wrapper 必须挂在 nodeDir 之后，否则整目录挂载会把它盖回去',
  )
  // 日志用 --bind（可写），二进制用 --ro-bind
  assert.equal(args[idx(SANDBOX_LARK_AUDIT_LOG) - 2], '--bind')
  assert.equal(args[idx(SANDBOX_LARK_CLI_BIN) - 2], '--ro-bind')
  assert.equal(args[idx(SANDBOX_LARK_REAL) - 2], '--ro-bind')

  // setenv 必须在 --clearenv 之后，否则被清空 → wrapper 找不到 REAL → 全挂
  const ce = idx('--clearenv')
  assert.ok(ce > 0, '--clearenv 应存在')
  assert.ok(idx('H_LARK_REAL') > ce, 'H_LARK_REAL 的 setenv 必须在 clearenv 之后')
  assert.ok(idx('H_AUDIT_UID') > ce, 'H_AUDIT_UID 的 setenv 必须在 clearenv 之后')
  assert.ok(idx('H_LARK_AUDIT_LOG') > ce, 'H_LARK_AUDIT_LOG 的 setenv 必须在 clearenv 之后')
})

test('⑧ 降级门：挂载源缺失时自动关掉审计（绝不让 bwrap 起不来）', async () => {
  const spec = await resolveSandboxSpec(CTX(), {
    ...OPTS({ H_LARK_AUDIT: 'all' }),
    larkAuditWrapperHost: '/definitely/missing/wrapper',
    larkAuditLogHost: '/definitely/missing/u-1.log',
  })
  assert.equal(spec.larkAudit, false, '文件缺失必须降级')
  assert.match(String(spec.larkAuditSkipReason), /^missing:/)
  const joined = buildBwrapArgs(spec).join(' ')
  assert.doesNotMatch(joined, /lark-cli-real|lark-audit/, '降级后不得留下任何审计挂载')
})

test('⑨ 审计日志缺失时自动补建：新租户不再静默漏审计', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-audit-prov-'))
  const nodeDir = path.join(dir, 'node')
  const realBin = path.join(nodeDir, 'lib/node_modules/@larksuite/cli/bin')
  await fs.mkdir(realBin, { recursive: true })
  await fs.writeFile(path.join(realBin, 'lark-cli'), '#!/bin/sh\n')
  const wrapper = path.join(dir, 'lark-cli-audit')
  await fs.writeFile(wrapper, '#!/bin/sh\n')
  // 日志连所在目录都不存在——这正是新租户的真实状态
  const logPath = path.join(dir, 'audit', 'u-new.log')

  const spec = await resolveSandboxSpec(CTX(), {
    ...OPTS({ H_LARK_AUDIT: 'all' }),
    nodeDirHost: nodeDir,
    larkAuditWrapperHost: wrapper,
    larkAuditLogHost: logPath,
  })

  assert.equal(spec.larkAudit, true, '日志能补建出来就不该降级')
  assert.equal((await fs.stat(logPath)).size, 0, '补建的必须是空文件（不能截断已有日志）')
  assert.ok(
    buildBwrapArgs(spec).join(' ').includes(SANDBOX_LARK_AUDIT_LOG),
    '补建后审计挂载必须出现在 bwrap 参数里',
  )
})

test('⑩ 补建也失败时仍走降级门（挂载源不可创建）', async () => {
  const spec = await resolveSandboxSpec(CTX(), {
    ...OPTS({ H_LARK_AUDIT: 'all' }),
    larkAuditLogHost: '/definitely/missing-root/u-1.log',
  })
  assert.equal(spec.larkAudit, false, '建不出来必须降级，绝不能让 bwrap 起不来')
  assert.match(String(spec.larkAuditSkipReason), /^missing:/)
})

test('⑪ 已有日志不被补建动作截断（追加模式）', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-audit-keep-'))
  const nodeDir = path.join(dir, 'node')
  const realBin = path.join(nodeDir, 'lib/node_modules/@larksuite/cli/bin')
  await fs.mkdir(realBin, { recursive: true })
  await fs.writeFile(path.join(realBin, 'lark-cli'), '#!/bin/sh\n')
  const wrapper = path.join(dir, 'lark-cli-audit')
  await fs.writeFile(wrapper, '#!/bin/sh\n')
  const logPath = path.join(dir, 'u-old.log')
  await fs.writeFile(logPath, LINE('sheets +cells-get') + '\n')
  const before = (await fs.stat(logPath)).size

  const spec = await resolveSandboxSpec(CTX(), {
    ...OPTS({ H_LARK_AUDIT: 'all' }),
    nodeDirHost: nodeDir,
    larkAuditWrapperHost: wrapper,
    larkAuditLogHost: logPath,
  })

  assert.equal(spec.larkAudit, true)
  assert.equal((await fs.stat(logPath)).size, before, '已有日志尺寸必须不变（否则偏移检测会误判 tampered）')
})

test('⑫ 回归：日程类读命令必须判 read（漏了就会变成回读门的误拒）', () => {
  // 2026-07-31 真机误判：AI 专家建完日程确实跑了 calendar +get，
  // 但 READ_RE 没收 +get → 落 other → 回读门判「写完没回读」。
  // 对「事实清单」漏报只是少说一句话，对**门**漏报就是冤枉合规的 Bot。
  for (const cmd of [
    'calendar +get --as --calendar-id --event-id',
    'calendar +search-event --as --query --start --end',
    'calendar +room-find --as --min-capacity --slot',
    'calendar +attendee-list --as --event-id',
    'calendar +agenda --as',
  ]) {
    assert.equal(parseAuditLine(LINE(cmd)).kind, 'read', cmd)
  }
  // 写命令不能被误伤
  for (const cmd of ['calendar +create --as --summary', 'sheets +cells-set --range']) {
    assert.equal(parseAuditLine(LINE(cmd)).kind, 'write', cmd)
  }
})

test('⑬ 回放 2026-07-31 真实序列：回读门不再误判', async () => {
  const { judgeReadback } = await import('../lib/grok-gates.mjs')
  // AI 专家 17:05 那一轮的真实调用（取自 /srv/h-platform/audit/gate 同期审计日志）
  const real = ['calendar +create --as --summary --start --end', 'calendar +get --as --calendar-id --event-id']
  const audited = { calls: real.map((c) => parseAuditLine(LINE(c))), tampered: false }
  assert.equal(audited.calls[0].kind, 'write')
  assert.equal(audited.calls[1].kind, 'read')
  assert.equal(judgeReadback(audited).verdict, 'allow', '真实的写后回读必须判合规')
})
