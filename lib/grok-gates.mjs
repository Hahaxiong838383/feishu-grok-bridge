/**
 * H 平台 · 动作门（action gates）接线与统计。
 *
 * 背景：平台的强制规则此前只存在于 prompt / skill / 托管块里——全是**概率性**载体。
 * 2026-07-31 Spike B 实测证明 grok 自带的 PreToolUse hook 在
 * `--permission-mode bypassPermissions --always-approve` 下**照样求值**，
 * 且退出码 2 能真正拦住命令（payload 里 `"permissionMode":"bypassPermissions"` 为证）。
 * 于是把「格式」「旁路」两类规则落成沙箱内的确定性门。
 *
 * ## 为什么 hooks 声明能钉住（Spike A 实测）
 * 平台每次 App 连接都会重写用户的 `.grok/config.toml`（注入 ai-memory MCP 托管块），
 * 所以**不能**把它换成一份平台静态文件。改用 `--ro-bind` 把它**绑在自己身上**：
 *   - 沙箱内写入失败（内核层，agent 删不掉 hooks 声明）
 *   - host 侧照常写（同一 inode，平台的托管块注入不受影响；已验证平台用的是
 *     in-place writeFile 而非原子 rename，换 inode 会让这条失效）
 *
 * ## 边界（必须如实说，不能当铁证用）
 * 1. **hooks fail-open**：grok 内嵌文档明写——脚本崩溃/超时/缺失则调用照常放行。
 *    所以门挡的是**疏忽型不遵守**，不是对抗型绕过。真正的对抗需要凭据外移 + 网络隔离。
 * 2. 「没有 deny 日志」≠「没有违规」，也可能是**门没在跑**。巡检必须断言门活着。
 * 3. audit 模式下**测不出误拒率**——不拒则 Bot 不会改，永远不会有第 2、3 次。
 *    audit 期只能测「首判不合规率」；误拒率要等 enforce 才有分母。
 */
import fs from 'node:fs/promises'
import path from 'node:path'

/** 沙箱内的固定路径（与 install-gates.sh / sandbox.mjs 必须一致） */
export const SANDBOX_GATE_BIN = '/shared/bin/h-gate-pretool'
export const SANDBOX_GATE_LOG = '/var/gate-audit'
export const GATE_LOG_DIR = '/srv/h-platform/audit/gate'

const BEGIN = '# >>> h-platform action gates (managed, do not edit) >>>'
const END = '# <<< h-platform action gates <<<'

/** 该用户的门事件日志（host 侧路径）。 */
export function gateLogPathFor(uid, env = process.env) {
  if (!uid) return null
  return path.join(env.H_GATE_LOG_DIR || GATE_LOG_DIR, `${uid}.log`)
}

/** 门是否对该 uid 启用（与 lark-audit 同款灰度语义：空/0/off 关，all/1 全开，否则白名单）。 */
export function gatesEnabledFor(uid, env = process.env) {
  const raw = String(env.H_ACTION_GATES || '').trim()
  if (!raw || raw === '0' || raw === 'off') return false
  if (raw === 'all' || raw === '1') return true
  if (!uid) return false
  return raw.split(',').map((s) => s.trim()).filter(Boolean).includes(uid)
}

function block(timeout = 5) {
  return [
    BEGIN,
    '[[hooks.PreToolUse]]',
    'matcher = "run_terminal_command"',
    '',
    '[[hooks.PreToolUse.hooks]]',
    'type = "command"',
    `command = "${SANDBOX_GATE_BIN}"`,
    `timeout = ${timeout}`,
    END,
  ].join('\n')
}

/**
 * 把 hooks 托管块注入用户的 config.toml（幂等；只动标记之间，用户其余配置永不覆盖）。
 * 与 ensureUserMemoryMcp 同款做法——两个托管块各自有标记，互不干扰，
 * 且都追加在文件末尾（TOML 表头明确，先后顺序不影响解析）。
 * @returns {Promise<boolean>} 是否发生了写入
 */
export async function ensureGrokGates(spec, { timeout = 5, log = () => {} } = {}) {
  if (!spec?.grokHomeHost) return false
  const cfgPath = path.join(spec.grokHomeHost, 'config.toml')
  let cur = ''
  try {
    cur = await fs.readFile(cfgPath, 'utf8')
  } catch {
    return false // scaffold 还没建，等下一轮
  }
  const b = block(timeout)
  const i = cur.indexOf(BEGIN)
  const j = cur.indexOf(END)
  const next =
    i >= 0 && j > i
      ? cur.slice(0, i) + b + cur.slice(j + END.length)
      : `${cur.replace(/\s*$/, '')}\n\n${b}\n`
  if (next === cur) return false
  await fs.writeFile(cfgPath, next, { mode: 0o600 })
  log('gates', `config.toml 托管块已更新 uid=${spec.uid || '?'}`)
  return true
}

/** 确保该用户的门日志文件存在（bwrap `--bind` 的挂载源必须先存在）。 */
export async function ensureGateLog(logPath) {
  if (!logPath) return false
  try {
    await fs.mkdir(path.dirname(logPath), { recursive: true })
    const fh = await fs.open(logPath, 'a')
    await fh.close()
    return true
  } catch {
    return false
  }
}

/** 解析一行门日志。格式：<ts>\tuid=..\tgate=..\tverdict=..\treason=..\tsid=.. */
export function parseGateLine(line) {
  const m = String(line).match(
    /^(\S+)\tuid=([^\t]*)\tgate=([^\t]*)\tverdict=([^\t]*)\treason=([^\t]*)\tsid=([^\t]*)$/,
  )
  if (!m) return null
  return { ts: m[1], uid: m[2], gate: m[3], verdict: m[4], reason: m[5], sid: m[6] }
}

const GATE_IDS = ['format', 'bypass', 'readback']

/**
 * 聚合全平台门统计。给 healthz 与管理台「动作门」面板用。
 *
 * 隐私：**不按 uid 输出**——门统计是平台级运维指标，不需要点名到人；
 * 需要定位到具体租户时另走运维通道（日志本身按 uid 分文件）。
 * @param {{days?:number, dir?:string, now?:number}} opts
 */
export async function collectGateStats({
  days = 7,
  dir = GATE_LOG_DIR,
  now = Date.now(),
  env = process.env,
} = {}) {
  const since = now - days * 86_400_000
  const stats = {}
  for (const g of GATE_IDS) {
    stats[g] = { triggered: 0, violations: 0, bypassed: 0, exempt: 0, allowed: 0, reasons: {} }
  }
  let files = []
  try {
    files = (await fs.readdir(dir)).filter((f) => f.endsWith('.log'))
  } catch {
    return {
      ok: false,
      reason: 'no_log_dir',
      mode: String(env.H_GATE_MODE || 'audit'),
      days,
      gates: stats,
      tenantsSeen: 0,
      lastEventAt: null,
    }
  }
  let tenantsSeen = 0
  let lastEventAt = null
  for (const f of files) {
    let text = ''
    try {
      text = await fs.readFile(path.join(dir, f), 'utf8')
    } catch {
      continue
    }
    let sawAny = false
    for (const line of text.split('\n')) {
      const e = parseGateLine(line.trim())
      if (!e) continue
      const t = Date.parse(e.ts)
      if (!Number.isFinite(t) || t < since) continue
      const s = stats[e.gate]
      if (!s) continue
      sawAny = true
      if (!lastEventAt || t > Date.parse(lastEventAt)) lastEventAt = e.ts
      s.triggered++
      if (e.verdict === 'would_deny' || e.verdict === 'deny') {
        s.violations++
        s.reasons[e.reason] = (s.reasons[e.reason] || 0) + 1
      } else if (e.verdict === 'bypassed') {
        s.bypassed++
        s.violations++
        s.reasons[e.reason] = (s.reasons[e.reason] || 0) + 1
      } else if (e.verdict === 'exempt') s.exempt++
      else s.allowed++
    }
    if (sawAny) tenantsSeen++
  }
  for (const g of GATE_IDS) {
    const s = stats[g]
    s.violationRate = s.triggered ? Math.round((s.violations / s.triggered) * 1000) / 10 : null
    s.falseDenyRate = s.violations ? Math.round((s.bypassed / s.violations) * 1000) / 10 : null
  }
  return { ok: true, mode: String(env.H_GATE_MODE || 'audit'), days, gates: stats, tenantsSeen, lastEventAt }
}

/**
 * 出口侧写一行门事件（host 进程用；沙箱内的门自己写沙箱里的挂载点）。
 * 失败只吞不抛——门是旁路，绝不能影响送达。
 */
export async function appendGateEvent(uid, { gate, verdict, reason, sid = '?' }, env = process.env) {
  const p = gateLogPathFor(uid, env)
  if (!p) return false
  try {
    await ensureGateLog(p)
    const ts = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
    await fs.appendFile(p, `${ts}\tuid=${uid}\tgate=${gate}\tverdict=${verdict}\treason=${reason}\tsid=${sid}\n`)
    return true
  } catch {
    return false
  }
}

/**
 * ③号门：写后回读。判据是**最后一次写之后有没有读**——「写完要回读拿证据」
 * 的语义就是时序上的「写 → 读」，只数总数会把「先读后写」误判成合规。
 *
 * @param {{calls:Array<{kind:string}>}|null} audited lark-audit 的本轮增量
 * @returns {{verdict:'allow'|'would_deny'|'skip', reason:string}}
 */
export function judgeReadback(audited) {
  if (!audited || !Array.isArray(audited.calls) || audited.calls.length === 0) {
    return { verdict: 'skip', reason: 'no_calls' }
  }
  if (audited.tampered) return { verdict: 'would_deny', reason: 'audit_tampered' }
  let lastWrite = -1
  for (let i = 0; i < audited.calls.length; i++) {
    if (audited.calls[i]?.kind === 'write') lastWrite = i
  }
  if (lastWrite < 0) return { verdict: 'skip', reason: 'no_write' }
  for (let i = lastWrite + 1; i < audited.calls.length; i++) {
    if (audited.calls[i]?.kind === 'read') return { verdict: 'allow', reason: 'ok' }
  }
  return { verdict: 'would_deny', reason: 'no_readback_after_write' }
}
