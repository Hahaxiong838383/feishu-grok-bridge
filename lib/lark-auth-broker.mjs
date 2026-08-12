import path from 'node:path'
import { buildGuidance, narrowToRequest } from './lark-scope-guidance.mjs'
import { spawn } from 'node:child_process'
import { boundedErrorText } from './error-tail.mjs'

const TRUSTED_VERIFICATION_PATHS = new Map([
  ['accounts.feishu.cn', '/oauth/v1/device/verify'],
  ['accounts.larksuite.com', '/oauth/v1/device/verify'],
])

function isTrustedVerificationUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:'
      && !url.username
      && !url.password
      && !url.port
      && TRUSTED_VERIFICATION_PATHS.get(url.hostname) === url.pathname
      && url.searchParams.has('user_code')
      && url.searchParams.has('flow_id')
  } catch {
    return false
  }
}

export function parseLarkAuthStart(raw) {
  let data
  try {
    data = JSON.parse(String(raw || '').trim())
  } catch {
    throw new Error('lark auth start returned invalid JSON')
  }
  const deviceCode = String(data.device_code || '')
  const url = String(data.verification_url || data.verification_uri_complete || '')
  const expiresIn = Math.max(60, Number(data.expires_in || 600))
  if (!deviceCode || !isTrustedVerificationUrl(url)) {
    throw new Error('lark auth start missing device code or verification URL')
  }
  return { deviceCode, url, expiresIn }
}

function cliEnv(userRoot) {
  const nodeBin = path.join(process.env.HOME || '/home/chuan', '.local', 'node', 'bin')
  return {
    HOME: userRoot,
    PATH: `${nodeBin}:/usr/bin:/bin`,
    LANG: 'C.UTF-8',
    LARK_CLI_NO_PROXY: '1',
  }
}

function runCli({ cliBin, userRoot, args, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(cliBin, args, {
      env: cliEnv(userRoot),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(value)
    }
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8')
      if (stdout.length > 64_000) stdout = stdout.slice(-64_000)
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
      if (stderr.length > 16_000) stderr = stderr.slice(-16_000)
    })
    child.on('error', (err) => finish(reject, err))
    child.on('close', (code) => {
      if (code === 0) finish(resolve, stdout)
      // 保头限长：presentTaskFailure 的 feishu_cli_auth 判据认的关键词
      // （lark-cli / 用户身份 / device flow）在报错头部，只留尾巴会切成
      // `uthorization flow."` 这种既判不出也读不懂的碎片（2026-08-12 journal 实例）
      else finish(reject, new Error(`lark auth CLI exit ${code}: ${boundedErrorText(stderr, 240)}`))
    })
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 2000).unref?.()
      finish(reject, new Error('lark auth CLI timeout'))
    }, timeoutMs)
    timer.unref?.()
  })
}

export function createLarkAuthBroker({
  cliBin = process.env.LARK_CLI_BIN || path.join(process.env.HOME || '/home/chuan', '.local', 'node', 'bin', 'lark-cli'),
  run = runCli,
  now = () => Date.now(),
  log = () => {},
  // 可选：探这个租户应用侧到底配了哪些 scope，用来判断「这张授权卡发出去有没有用」。
  // 不注入就退回原行为（只发卡）。签名 (uid, userRoot) => {appId, missingInApp[]} | null
  probeScopes = null,
  // 基线的 tenant 档，附在引导 JSON 里——lark-cli 只能查 user 档，
  // 平台无从得知用户 tenant 侧缺什么，宁可多给也别让他再跑一趟后台。
  tenantScopes = [],
} = {}) {
  const active = new Map()

  async function notify(record, result) {
    await Promise.allSettled(
      [...record.listeners].map((listener) => Promise.resolve().then(() => listener(result))),
    )
  }

  async function start({
    uid,
    userRoot,
    domains = [],
    scopes = [],
    recommend = false,
    onComplete = () => {},
  }) {
    if (!uid || !userRoot) throw new Error('lark auth broker requires uid and userRoot')
    const normalizedDomains = [...new Set(domains.map(String).filter(Boolean))].sort()
    const normalizedScopes = [...new Set(scopes.map(String).filter(Boolean))].sort()
    const useRecommend = Boolean(recommend || (!normalizedDomains.length && !normalizedScopes.length))
    const flowKey = `${uid}:${normalizedDomains.join(',')}:${normalizedScopes.join(',')}:${useRecommend ? 'recommend' : 'exact'}`
    // 发卡请求落盘：三个调用点（异常分类 / proactive / 任务路径）都汇到这里，
    // 记在唯一入口而不是各自加，免得将来多一处又漏。
    // 2026-07-31 排某租户 calendar 死循环时，平台侧完全答不出"这张卡到底申请了
    // 什么权限"——只能靠猜。mode=recommend 表示清洗结果为空、退回飞书推荐集合，
    // 这正是"scope 丢了"的直接证据。
    // ⚠️ 只记白名单字段，绝不记 flow.url / deviceCode（含 token）。
    log(
      'lark auth request',
      `uid=${uid}`,
      `domains=${normalizedDomains.join(',') || '-'}`,
      `scopes=${normalizedScopes.join(',') || '-'}`,
      `mode=${useRecommend ? 'recommend' : 'exact'}`,
    )
    // 「这张卡发出去有没有用」——应用侧没配的权限，用户点多少次都拿不到。
    // 2026-07-31 某租户就这么连点三轮、每轮 flow completed 却始终缺 calendar。
    //
    // 刻意**不拦截发卡**：探测失败、判定失误都不该让用户连卡都收不到。
    // 卡照发，只是额外把「为什么点了也没用 + 怎么修」一并带上。
    let guidance = null
    let probed = null
    if (probeScopes) {
      try {
        const probe = await probeScopes(uid, userRoot)
        probed = probe || null
        const relevant = narrowToRequest(probe?.missingInApp || [], {
          domains: normalizedDomains,
          scopes: normalizedScopes,
        })
        // 探测被元权限挡住时 missingInApp 必然为空——此时更要出引导，
        // 否则用户只会看到「查不到」，连从哪下手都不知道（2026-08-01 实测形态）
        const blocked = probe?.blockedByScopes || []
        if (relevant.length || blocked.length) {
          guidance = buildGuidance({
            uid,
            appId: probe?.appId,
            missingInApp: relevant,
            tenantScopes,
            feishuConsoleUrl: probe?.consoleUrl || null,
            blockedByScopes: blocked,
          })
          log(
            'lark auth needs console',
            `uid=${uid}`,
            `missing=${relevant.length}`,
            `blocked=${blocked.length}`,
            `src=${probe?.consoleUrl ? 'feishu' : 'derived'}`,
          )
        }
      } catch (err) {
        // 探测挂了就退回原行为。宁可少一段引导，不可少一张卡。
        log('lark scope probe failed', `uid=${uid}`, String(err?.message || err).slice(0, 100))
      }
    }

    // 纯 console 缺口分流（2026-08-11）：token 有效 + 没有任何「重新授权就能拿到」
    // 的 scope + 应用侧确有未开通缺口 + 调用方没点名 scope（recommend 兜底模式）
    // ——此时 device flow 授权改变不了任何东西：测试 bot 一下午三轮
    // flow completed、missing=272 纹丝不动；用户被反复要求授权已授权过的东西。
    // 不再起流、不给授权 URL（权限卡对空 URL 自动不渲染授权按钮），只回引导。
    // 探测失败（probed=null）时不进此分支——fail-open 照旧发卡，保留 2026-07-31
    // 「宁可多发一张卡，不可让用户连卡都收不到」的原始决策。
    if (
      useRecommend &&
      probed &&
      probed.tokenStatus === 'valid' &&
      !(probed.grantableByReauth || []).length &&
      (probed.missingInApp || []).length
    ) {
      log('lark auth console-only', `uid=${uid}`, `missing=${probed.missingInApp.length}`)
      return { url: '', expiresAt: 0, reused: false, consoleOnly: true, guidance }
    }

    const existing = active.get(flowKey)
    if (existing && existing.expiresAt > now() + 30_000) {
      existing.listeners.add(onComplete)
      // 复用不记就会出现「用户点了三次卡、日志只有一条请求」的盲区。
      // 事件名刻意不叫 "lark auth request reused"——那样两条日志前缀重叠，
      // grep 'lark auth request' 统计发卡次数会把复用也算进去（写测试时真踩到）。
      log('lark auth reuse', `uid=${uid}`, `expiresInMs=${existing.expiresAt - now()}`)
      return { url: existing.url, expiresAt: existing.expiresAt, reused: true, guidance }
    }

    const output = await run({
      cliBin,
      userRoot,
      args: [
        'auth',
        'login',
        ...(normalizedDomains.length ? ['--domain', normalizedDomains.join(',')] : []),
        ...(normalizedScopes.length ? ['--scope', normalizedScopes.join(',')] : []),
        ...(useRecommend ? ['--recommend'] : []),
        '--no-wait',
        '--json',
      ],
      timeoutMs: 20_000,
    })
    const flow = parseLarkAuthStart(output)
    const record = {
      url: flow.url,
      expiresAt: now() + flow.expiresIn * 1000,
      listeners: new Set([onComplete]),
    }
    active.set(flowKey, record)
    log('lark auth flow started', `uid=${uid}`, `expires=${flow.expiresIn}s`)

    void run({
      cliBin,
      userRoot,
      args: ['auth', 'login', '--device-code', flow.deviceCode, '--json'],
      timeoutMs: (flow.expiresIn + 30) * 1000,
    })
      .then(async () => {
        if (active.get(flowKey) === record) active.delete(flowKey)
        log('lark auth flow completed', `uid=${uid}`)
        await notify(record, { ok: true })
      })
      .catch(async (err) => {
        if (active.get(flowKey) === record) active.delete(flowKey)
        log('lark auth flow failed', `uid=${uid}`, String(err.message || err).slice(0, 120))
        await notify(record, { ok: false })
      })
      .catch(() => {})

    return { url: flow.url, expiresAt: record.expiresAt, reused: false, guidance }
  }

  /**
   * 只探测、不发卡。给「Bot 声称已发授权卡、平台却没发」的对账用——
   * 那条判断必须以平台自己的观测为准，不能信 Bot 的措辞。
   * 探测器没注入时返回 null，调用方据此保守处理（宁可发一张多余的卡，
   * 也别让真卡在授权墙前的人永远等下去）。
   */
  async function probe(uid, userRoot) {
    if (!probeScopes) return null
    return probeScopes(uid, userRoot)
  }

  return { start, probe }
}
