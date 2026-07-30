/**
 * 动作门（action gates）测试。锁四类东西：
 *  ① 托管块注入幂等，且不碰用户其余配置（与 ai-memory MCP 块共存）
 *  ② 灰度开关语义与 lark-audit 一致
 *  ③ 日志解析与统计口径（违规率 / 误拒率的分子分母不能搞反）
 *  ④ 沙箱挂载：门日志可写、config.toml 只读绑自己、关闭时零残留
 *
 * 跑：node --test test/grok-gates.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  collectGateStats,
  ensureGateLog,
  ensureGrokGates,
  gateLogPathFor,
  gatesEnabledFor,
  parseGateLine,
  judgeReadback,
  appendGateEvent,
  SANDBOX_GATE_LOG,
} from '../lib/grok-gates.mjs'
import { buildBwrapArgs, resolveSandboxSpec, SANDBOX_GROK_HOME } from '../lib/sandbox.mjs'

test('① 托管块：首次注入 + 重复调用幂等 + 不碰用户其余配置', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gates-cfg-'))
  const grokHome = path.join(dir, '.grok')
  await fs.mkdir(grokHome, { recursive: true })
  const cfg = path.join(grokHome, 'config.toml')
  const USER_PART = '[models]\ndefault = "grok-code-fast-1"\n\n[ui]\nscreen_mode = "minimal"\n'
  await fs.writeFile(cfg, USER_PART)

  const spec = { grokHomeHost: grokHome, uid: 'u-1' }
  assert.equal(await ensureGrokGates(spec), true, '首次应写入')
  const after1 = await fs.readFile(cfg, 'utf8')
  assert.match(after1, /\[\[hooks\.PreToolUse\]\]/)
  assert.match(after1, /matcher = "run_terminal_command"/, 'matcher 必须是实测确认的工具名')
  assert.ok(after1.startsWith(USER_PART.trimEnd()), '用户原有配置必须原样保留在前面')

  assert.equal(await ensureGrokGates(spec), false, '重复调用不该再写')
  assert.equal(await fs.readFile(cfg, 'utf8'), after1, '内容必须逐字节不变')
})

test('② 托管块与 ai-memory MCP 块共存，各自替换不互相破坏', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gates-coexist-'))
  const grokHome = path.join(dir, '.grok')
  await fs.mkdir(grokHome, { recursive: true })
  const cfg = path.join(grokHome, 'config.toml')
  await fs.writeFile(
    cfg,
    [
      '[models]',
      'default = "grok-code-fast-1"',
      '',
      '# >>> h-platform ai-memory (managed, do not edit) >>>',
      '[mcp_servers.ai-memory]',
      'url = "http://127.0.0.1:9001/mcp"',
      'enabled = true',
      '# <<< h-platform ai-memory <<<',
      '',
    ].join('\n'),
  )
  await ensureGrokGates({ grokHomeHost: grokHome, uid: 'u-1' })
  const txt = await fs.readFile(cfg, 'utf8')
  assert.match(txt, /mcp_servers\.ai-memory/, 'MCP 块必须还在')
  assert.match(txt, /\[\[hooks\.PreToolUse\]\]/, 'gates 块必须写进去了')
  assert.ok(
    txt.indexOf('ai-memory <<<') < txt.indexOf('[[hooks.PreToolUse]]'),
    'gates 块应追加在 MCP 块之后（TOML 表头明确，先后不影响解析，但顺序要稳定）',
  )
})

test('③ 灰度开关语义与 lark-audit 一致', () => {
  assert.equal(gatesEnabledFor('u-1', {}), false)
  assert.equal(gatesEnabledFor('u-1', { H_ACTION_GATES: 'off' }), false)
  assert.equal(gatesEnabledFor('u-1', { H_ACTION_GATES: 'all' }), true)
  assert.equal(gatesEnabledFor('u-1', { H_ACTION_GATES: '1' }), true)
  assert.equal(gatesEnabledFor('u-1', { H_ACTION_GATES: 'u-2, u-1' }), true)
  assert.equal(gatesEnabledFor('u-1', { H_ACTION_GATES: 'u-2' }), false)
  // 与 larkAuditEnabledFor 完全同序：'all' 在 uid 检查之前返回，所以 uid=null 也是 true。
  // 这不构成风险——uid 为空时 gateLogPathFor 返回 null，降级门会把 gates 关掉。
  assert.equal(gatesEnabledFor(null, { H_ACTION_GATES: 'all' }), true)
  assert.equal(gatesEnabledFor(null, { H_ACTION_GATES: 'u-1' }), false, '白名单模式下无 uid 必须关')
})

test('④ 日志解析：格式对得上，垃圾行返回 null', () => {
  const l = '2026-07-31T00:41:02Z\tuid=u-1\tgate=format\tverdict=would_deny\treason=missing_skeleton\tsid=abcd1234'
  const e = parseGateLine(l)
  assert.equal(e.gate, 'format')
  assert.equal(e.verdict, 'would_deny')
  assert.equal(e.reason, 'missing_skeleton')
  assert.equal(parseGateLine('garbage'), null)
})

test('⑤ 统计口径：违规率分母是触发数，误拒率分母是违规数', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gates-stats-'))
  const now = Date.parse('2026-07-31T12:00:00Z')
  const T = (h) => new Date(now - h * 3600_000).toISOString().replace(/\.\d+Z$/, 'Z')
  const line = (gate, verdict, reason, h) =>
    `${T(h)}\tuid=u-1\tgate=${gate}\tverdict=${verdict}\treason=${reason}\tsid=abcd1234`
  await fs.writeFile(
    path.join(dir, 'u-1.log'),
    [
      line('format', 'allow', 'ok', 1),
      line('format', 'allow', 'ok', 2),
      line('format', 'would_deny', 'missing_skeleton', 3),
      line('format', 'bypassed', 'missing_skeleton', 4),
      line('bypass', 'would_deny', 'real_binary', 5),
      line('format', 'allow', 'ok', 24 * 30), // 超出窗口，必须被排除
      '',
    ].join('\n'),
  )
  const s = await collectGateStats({ days: 7, dir, now })
  assert.equal(s.ok, true)
  assert.equal(s.gates.format.triggered, 4, '窗口外那条必须被排除')
  assert.equal(s.gates.format.violations, 2, 'would_deny + bypassed 都算违规')
  assert.equal(s.gates.format.bypassed, 1)
  assert.equal(s.gates.format.violationRate, 50, '2/4')
  assert.equal(s.gates.format.falseDenyRate, 50, '1/2 —— 分母是违规数不是触发数')
  assert.equal(s.gates.bypass.violationRate, 100)
  assert.equal(s.tenantsSeen, 1)
})

test('⑥ 统计：日志目录不存在时不抛错，如实报 no_log_dir', async () => {
  const s = await collectGateStats({ dir: '/definitely/missing-gate-dir' })
  assert.equal(s.ok, false)
  assert.equal(s.reason, 'no_log_dir')
})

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

test('⑦ 沙箱挂载：门日志可写、config.toml 只读绑自己、顺序在用户根之后', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gates-mount-'))
  const logPath = path.join(dir, 'gate', 'u-1.log')
  const spec = await resolveSandboxSpec(CTX(), {
    ...OPTS({ H_ACTION_GATES: 'all', H_LARK_AUDIT: '0' }),
    gateLogHost: logPath,
  })
  assert.equal(spec.gates, true, '日志能补建出来就不该降级')
  assert.equal((await fs.stat(logPath)).size, 0)

  const args = buildBwrapArgs(spec)
  const i = (x) => args.indexOf(x)
  assert.ok(i(SANDBOX_GATE_LOG) > 0, '门日志挂载缺失')
  assert.equal(args[i(SANDBOX_GATE_LOG) - 2], '--bind', '门日志必须可写')
  assert.ok(
    i(spec.home) < i(SANDBOX_GATE_LOG),
    '门日志必须挂在用户根 --bind 之后，否则被整目录挂载盖回去',
  )
  const cfgIn = path.join(SANDBOX_GROK_HOME, 'config.toml')
  assert.ok(i(cfgIn) > 0, 'config.toml 自绑缺失')
  assert.equal(args[i(cfgIn) - 2], '--ro-bind-try', 'config.toml 必须只读绑，且用 try 版本')
  const ce = i('--clearenv')
  assert.ok(i('H_GATE_LOG') > ce && i('H_GATE_MODE') > ce, 'setenv 必须在 clearenv 之后')
})

test('⑧ 关闭时对 bwrap 参数零影响', async () => {
  const spec = await resolveSandboxSpec(CTX(), OPTS({ H_ACTION_GATES: '0', H_LARK_AUDIT: '0' }))
  assert.equal(spec.gates, false)
  const joined = buildBwrapArgs(spec).join(' ')
  assert.doesNotMatch(joined, /gate-audit|H_GATE_/, '关闭时不得出现任何门相关参数')
})

test('⑨ 日志建不出来时降级，绝不让 bwrap 起不来', async () => {
  const spec = await resolveSandboxSpec(CTX(), {
    ...OPTS({ H_ACTION_GATES: 'all', H_LARK_AUDIT: '0' }),
    gateLogHost: '/definitely/missing-root/gate/u-1.log',
  })
  assert.equal(spec.gates, false)
  assert.equal(spec.gateSkipReason, 'log_unavailable')
  assert.doesNotMatch(buildBwrapArgs(spec).join(' '), /gate-audit/)
})

test('⑩ gateLogPathFor：按 uid 分文件，无 uid 返回 null', () => {
  assert.equal(gateLogPathFor(null), null)
  assert.match(String(gateLogPathFor('u-1')), /\/u-1\.log$/)
  assert.match(
    String(gateLogPathFor('u-1', { H_GATE_LOG_DIR: '/tmp/g' })),
    /^\/tmp\/g\/u-1\.log$/,
  )
})

test('⑪ ensureGateLog：不截断已有日志', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gates-keep-'))
  const p = path.join(dir, 'u-1.log')
  await fs.writeFile(p, 'existing\n')
  assert.equal(await ensureGateLog(p), true)
  assert.equal(await fs.readFile(p, 'utf8'), 'existing\n', '已有内容必须原样保留')
})

const C = (...kinds) => ({ calls: kinds.map((k) => ({ kind: k })), tampered: false })

test('⑫ 回读门：判据是「最后一次写之后有没有读」，不是数总数', () => {
  // 写完回读 → 合规
  assert.equal(judgeReadback(C('write', 'read')).verdict, 'allow')
  assert.equal(judgeReadback(C('read', 'write', 'read')).verdict, 'allow')
  // 写完没读 → 违规
  assert.equal(judgeReadback(C('write')).verdict, 'would_deny')
  assert.equal(judgeReadback(C('write', 'other')).verdict, 'would_deny')
  // ⚠️ 只数总数会把这条误判成合规：读在写之前不算回读
  const r = judgeReadback(C('read', 'write'))
  assert.equal(r.verdict, 'would_deny', '先读后写不算回读')
  assert.equal(r.reason, 'no_readback_after_write')
  // 多次写，只看最后一次写之后
  assert.equal(judgeReadback(C('write', 'read', 'write')).verdict, 'would_deny')
})

test('⑬ 回读门：纯读 / 零调用不参与统计（skip，不该污染分母）', () => {
  assert.equal(judgeReadback(C('read', 'read')).verdict, 'skip')
  assert.equal(judgeReadback(C()).verdict, 'skip')
  assert.equal(judgeReadback(null).verdict, 'skip')
})

test('⑭ 回读门：审计日志被截断时直接判违规（不能当没看见）', () => {
  const v = judgeReadback({ calls: [{ kind: 'write' }, { kind: 'read' }], tampered: true })
  assert.equal(v.verdict, 'would_deny')
  assert.equal(v.reason, 'audit_tampered')
})

test('⑮ appendGateEvent：写出的行能被自己的解析器读回来（格式自洽）', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gates-append-'))
  const env = { H_GATE_LOG_DIR: dir }
  assert.equal(
    await appendGateEvent('u-1', { gate: 'readback', verdict: 'would_deny', reason: 'x' }, env),
    true,
  )
  const line = (await fs.readFile(path.join(dir, 'u-1.log'), 'utf8')).trim()
  const e = parseGateLine(line)
  assert.ok(e, '写出来的行必须能被 parseGateLine 解析（两边格式必须自洽）')
  assert.equal(e.gate, 'readback')
  assert.equal(e.verdict, 'would_deny')
})
