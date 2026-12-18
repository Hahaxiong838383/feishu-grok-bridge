/**
 * H-P1.4 · execution-plane → control-plane client + BYOS credential writers.
 *
 * dev198 direct-connects to https://ai.kidshub.cn (verified 2026-07-24, no
 * proxy). Only ACCESS tokens ever cross the wire — the control plane never
 * ships refresh_token (rotation-war custody stays there).
 *
 * writeGrokAuth / writeKimiConfig materialize per-user credentials INSIDE the
 * user's sandbox tree (host side), so the bwrap mount exposes them at
 * /home/agent/.grok /home/agent/.kimi-code respectively.
 */
import fs from 'node:fs/promises'
import { fetchViaProxy, hostInNoProxy, pickProxyUrl } from './proxy-fetch.mjs'
import path from 'node:path'
import {
  KIMI_MAX_CONTEXT_SIZE,
  KIMI_MODEL_ALIAS,
  KIMI_MODEL_CAPABILITIES,
  KIMI_PROVIDER_MODEL,
} from './kimi-model.mjs'

const XAI_ISSUER = 'https://auth.x.ai'
const XAI_CLIENT_ID = 'b1a00492-073a-47ea-816f-4c329264a828'

/** 直连刚失败过之后，先走代理多久（省掉每次 15s 的直连超时；窗口过了再试直连）。 */
export const CONTROL_PROXY_STICKY_MS = 60_000

export function createControlClient({
  baseUrl,
  token,
  site = '',
  log = () => {},
  // 2026-09-22 · 代理兜底（可注入，测试用）：直连传输层失败 → 经本机 HTTP 代理再试一次。
  // 默认取 HTTPS_PROXY/HTTP_PROXY（与 curl 同口径），控制面主机在 NO_PROXY 里则不兜底；
  // H_CONTROL_PROXY_FALLBACK=0 整个关掉。业务 4xx（控制面答复了）绝不走兜底。
  fetchImpl = (...args) => fetch(...args),
  proxyFetchImpl = fetchViaProxy,
  proxyUrl = process.env.H_CONTROL_PROXY_FALLBACK === '0' ? null : pickProxyUrl(),
  now = () => Date.now(),
} = {}) {
  const base = String(baseUrl || '').replace(/\/$/, '')
  const enabled = Boolean(base && token)
  const executionSite = String(site || '').trim()
  const controlHost = (() => {
    try {
      return new URL(base).hostname
    } catch {
      return ''
    }
  })()
  const proxyAllowed = Boolean(proxyUrl && controlHost && !hostInNoProxy(controlHost))
  let preferProxyUntil = 0

  async function transport(mode, url, init) {
    if (mode === 'proxy') {
      return proxyFetchImpl(url, {
        method: init.method,
        headers: init.headers,
        body: init.body,
        timeoutMs: 15_000,
        proxyUrl,
      })
    }
    return fetchImpl(url, { ...init, signal: AbortSignal.timeout(15_000) })
  }

  async function call(method, pathname, body) {
    const url = `${base}${pathname}`
    const init = {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    }
    const order = proxyAllowed && now() < preferProxyUntil ? ['proxy', 'direct'] : ['direct', 'proxy']
    let res = null
    let lastErr = null
    for (const mode of order) {
      if (mode === 'proxy' && !proxyAllowed) continue
      try {
        res = await transport(mode, url, init)
        if (mode === 'direct' && preferProxyUntil) {
          preferProxyUntil = 0
          log('control call direct recovered', pathname)
        }
        break
      } catch (err) {
        lastErr = err
        // 只有传输层失败才换路；业务错误（控制面答复了）原样抛
        if (!isControlTransportError(err?.message)) throw err
        if (mode === 'direct' && proxyAllowed && now() >= preferProxyUntil) {
          preferProxyUntil = now() + CONTROL_PROXY_STICKY_MS
          log('control call direct failed — 改走代理兜底', pathname, String(err?.message || err).slice(0, 80))
        }
      }
    }
    if (!res) throw lastErr
    let data = null
    try {
      data = await res.json()
    } catch {
      /* non-JSON */
    }
    if (!res.ok || !data?.ok) {
      const msg = data?.error || `HTTP ${res.status}`
      const err = new Error(`control ${pathname}: ${msg}`)
      err.status = res.status
      throw err
    }
    return data
  }

  async function issueMagicLink(uid, meta = {}) {
    return call('POST', '/internal/magic-link', { uid, ...meta })
  }

  async function fetchCreds(uid) {
    return call('GET', `/internal/creds/${encodeURIComponent(uid)}`)
  }

  // A1: 拉控制面「应启动的用户」列表（active + 已关联 appId）。控制面是 users
  // 的 source of truth，dev198 同步器据此维护本地 users.json（B1 热加载生效）。
  async function fetchUsers() {
    return call('GET', '/internal/users')
  }

  async function fetchReleaseAnnouncements() {
    return call('GET', `/internal/release-announcements/pending?site=${encodeURIComponent(executionSite)}`)
  }

  async function ackReleaseAnnouncement(input = {}) {
    return call('POST', '/internal/release-announcements/ack', input)
  }

  // 拉某 appId 的 Bot 凭据（与本地 accounts 同构的加密条目）。
  async function fetchBotCred(appId) {
    return call('GET', `/internal/bot-cred/${encodeURIComponent(appId)}`)
  }

  async function setAppPlacement(uid, site, expectedSite = '') {
    return call('POST', '/internal/app-placement/set', {
      uid,
      site,
      ...(expectedSite ? { expectedSite } : {}),
    })
  }

  async function claimAppPlacement(input) {
    return call('POST', '/internal/app-placement/claim', input)
  }

  async function renewAppPlacement(input) {
    return call('POST', '/internal/app-placement/renew', input)
  }

  async function releaseAppPlacement(input) {
    return call('POST', '/internal/app-placement/release', input)
  }

  async function fetchAppPlacement(appId) {
    return call('GET', `/internal/app-placement?appId=${encodeURIComponent(appId)}`)
  }

  // B2：拉需主动提醒重绑的用户 + 回报已推送。
  async function fetchRebindPending() {
    return call('GET', '/internal/rebind-pending')
  }
  async function markRebindNotified(uid, provider) {
    return call('POST', '/internal/rebind-notified', { uid, provider })
  }

  // H-P3.2：记忆摘要推送（**只有元数据，正文永不出 dev198**）。
  async function pushMemoryDigest(uid, digest) {
    return call('POST', '/internal/memory-digest', { uid, digest })
  }

  // H-P1（2026-07-25 产品目标升级）：全文镜像上行 + 记忆操作下行。
  // 镜像含正文（已 scrub）——隐私姿态变化见 memory-mirror.mjs 头注释。
  async function pushMemoryMirror(uid, mirror) {
    return call('POST', '/internal/memory-mirror', { uid, mirror })
  }
  // 上下文装配实况（管理员白盒 B 档）。只进管理台，不进用户后台。
  async function pushContextReport(uid, report) {
    return call('POST', '/internal/context-report', { uid, report })
  }
  // H-0051：dev198 整机与任务负载聚合。报告只含数值和服务布尔值，
  // 不含 appId、uid、进程参数、路径或任何凭据。
  async function pushRuntimeReport(report) {
    return call('POST', '/internal/runtime-report', { report })
  }
  async function fetchRuntimeStatus() {
    const result = await call('GET', '/internal/runtime-status')
    return result.status
  }
  async function fetchMemoryOps(uid) {
    return call('GET', `/internal/memory-ops?uid=${encodeURIComponent(uid)}`)
  }
  async function reportMemoryOpResults(uid, results) {
    return call('POST', '/internal/memory-ops-result', { uid, results })
  }

  async function pushOrphanReport(report) {
    return call('POST', '/internal/orphan-report', { site: executionSite, report })
  }
  async function fetchOrphanOps() {
    return call('GET', `/internal/orphan-ops?site=${encodeURIComponent(executionSite)}`)
  }
  async function reportOrphanOpResults(results) {
    return call('POST', '/internal/orphan-ops-result', { site: executionSite, results })
  }

  // union_id 接力第 2 棒：控制面出题（谁还缺姓名/部门），执行面用 owner 凭据
  // 解题后回填。控制面**不碰 owner 凭据**（既有铁律），故必须分两边。
  async function fetchIdentityPending() {
    return call('GET', '/internal/identity-pending')
  }
  async function reportIdentity(uid, { name = '', deptName = '' } = {}) {
    return call('POST', '/internal/identity-resolved', { uid, name, deptName })
  }

  // 卡片按钮用的免登链接（7 天可重复点）。magic link 是一次性 10 分钟的，
  // 躺在聊天记录里的卡片按钮不能用它。
  async function issueAutoLogin(uid) {
    return call('POST', '/internal/autologin', { uid })
  }

  // H-P6：平台加了权限/事件订阅后，谁还没重扫确认。判定在控制面（比 addons
  // 指纹），这里只负责推卡片和回报，**不自己判断该不该推**。
  async function fetchUpgradePending() {
    return call('GET', '/internal/upgrade-pending')
  }
  async function markUpgradeNotified(uid) {
    return call('POST', '/internal/upgrade-notified', { uid })
  }

  // 授权刚生效、还没告诉用户的（推「已生效」确认卡，让用户不用回来问）。
  async function fetchUpgradeConfirmPending() {
    return call('GET', '/internal/upgrade-confirm-pending')
  }
  async function markUpgradeConfirmed(uid) {
    return call('POST', '/internal/upgrade-confirmed', { uid })
  }

  // 「授权好了吗」的真值。助手在沙箱里看不到这些字段，必须网关层代答。
  async function fetchAuthStatus(uid) {
    return call('GET', `/internal/auth-status?uid=${encodeURIComponent(uid)}`)
  }

  // v1.51.0 · owner 端点绑定的非敏感元数据（host/model/窗口，不含 key）。
  // 「什么模型」卡片对 owner 现查这个——owner 不走 /internal/users 下发，
  // ctx 上没有 endpointMode 那组字段。
  async function fetchOwnerEndpoint() {
    return call('GET', '/internal/owner-endpoint')
  }

  // 需求 2：控制面在开通/补齐时发现缺飞书权限 → 这里拉去推授权卡片。
  // applyUrl 是飞书自己在错误报文里给的官方申请链接，不是我们拼的。
  async function fetchPermPending() {
    return call('GET', '/internal/perm-pending')
  }
  async function markPermNotified(uid) {
    return call('POST', '/internal/perm-notified', { uid })
  }

  // H-0086：H-0028 分享创建后接收方 Bot 主动提醒。控制面出待提醒清单
  // （已过滤到可送达用户），这里只负责发卡与回报，不自己判断该不该提醒。
  async function fetchSharePending() {
    return call('GET', '/internal/share-pending')
  }
  async function markShareNotified(id) {
    return call('POST', '/internal/share-notified', { id })
  }

  /**
   * 权限导入助手（2026-08-11）：把缺口 JSON 暂存到控制面，换回网页 URL
   * 放进引导卡按钮。网页 clipboard 是唯一复制 100% 可靠的通道——飞书消息里
   * 的 JSON 受 sendText 3500 切块 / 卡片框选 / 文件下载摩擦之苦。
   */
  async function createScopeImportHelper({ uid, appId, importJson, consoleUrl, summary, missingCount }) {
    return call('POST', '/internal/scope-import', { uid, appId, importJson, consoleUrl, summary, missingCount })
  }

  // A2：上报一次使用（user app 任务完成）。best-effort，失败静默。
  async function reportUsage(uid, ok = true) {
    return call('POST', '/internal/usage', { uid, ok })
  }

  // 反向隧道健康态。判定在控制面探针（连续 N 次失败才算断），这里只取结论。
  // **隧道断的时候这个调用照样通** —— 它是出站 HTTPS，与断掉的入站 SSH 无关。
  async function fetchTunnelStatus() {
    return call('GET', '/internal/tunnel-status')
  }

  // 租户标识。飞书 v2 事件的 header 里自带 tenant_key，SDK 会把 header 展开进
  // handler 的 data（实测 lib/index.js parse()）——零额外权限即可拿到。
  // 用户库里原本没有租户维度，跨租户去重/合并身份都无从谈起，先把它收下来。
  async function reportTenant(uid, tenantKey) {
    return call('POST', '/internal/tenant-key', { uid, tenantKey })
  }

  // D2：skills 市场同步（元数据列表 / 单个正文 / 回报已下发）。key 是跨层唯一
  // 句柄（user 层含 uid 命名空间，故走 query 传参不走路径段）。
  async function fetchSkills() {
    return call('GET', '/internal/skills')
  }
  async function fetchSkillContent(key) {
    return call('GET', `/internal/skill?key=${encodeURIComponent(key)}`)
  }
  async function fetchSkillStatus(key) {
    return call('GET', `/internal/skill-status?key=${encodeURIComponent(key)}`)
  }
  async function reportSkillInstalled(key, sha256) {
    return call('POST', '/internal/skills-installed', { key, sha256 })
  }
  async function skillAction(uid, input = {}) {
    return call('POST', '/internal/skill-action', { uid, ...input })
  }
  // E3：skill 附件（references/templates/scripts 子树）清单与单文件（base64）。
  async function fetchSkillRefs(key) {
    return call('GET', `/internal/skill-refs?key=${encodeURIComponent(key)}`)
  }
  async function fetchSkillRef(key, refPath) {
    return call('GET', `/internal/skill-ref?key=${encodeURIComponent(key)}&path=${encodeURIComponent(refPath)}`)
  }

  // F3：定时任务定义（声明式意图；运行状态归执行面 schedule-runner 记账）
  async function fetchSchedules() {
    return call('GET', '/internal/schedules')
  }
  async function scheduleAction(uid, action, input = {}) {
    return call('POST', '/internal/schedule-action', { uid, action, ...input })
  }
  async function reportScheduleResult(uid, id, result = {}) {
    return call('POST', '/internal/schedule-result', { uid, id, ...result })
  }

  return {
    enabled,
    issueMagicLink,
    fetchCreds,
    fetchUsers,
    fetchReleaseAnnouncements,
    ackReleaseAnnouncement,
    fetchBotCred,
    setAppPlacement,
    claimAppPlacement,
    renewAppPlacement,
    releaseAppPlacement,
    fetchAppPlacement,
    fetchRebindPending,
    markRebindNotified,
    issueAutoLogin,
    fetchUpgradePending,
    markUpgradeNotified,
    fetchUpgradeConfirmPending,
    markUpgradeConfirmed,
    fetchAuthStatus,
    fetchOwnerEndpoint,
    fetchPermPending,
    markPermNotified,
    fetchSharePending,
    markShareNotified,
    createScopeImportHelper,
    fetchIdentityPending,
    reportIdentity,
    pushMemoryDigest,
    pushMemoryMirror,
    pushContextReport,
    pushRuntimeReport,
    fetchRuntimeStatus,
    fetchMemoryOps,
    reportMemoryOpResults,
    pushOrphanReport,
    fetchOrphanOps,
    reportOrphanOpResults,
    reportUsage,
    fetchTunnelStatus,
    reportTenant,
    fetchSkills,
    fetchSkillRefs,
    fetchSkillRef,
    fetchSchedules,
    grokMode: input => call('POST', '/internal/grok/mode', input),
    antigravityEngine: input => call('POST', '/internal/antigravity/engine', input),
    scheduleAction,
    reportScheduleResult,
    fetchSkillContent,
    fetchSkillStatus,
    reportSkillInstalled,
    skillAction,
  }
}

/**
 * owner-format auth.json —— **v1.68.0 起真正启用**（此前是 never shipped 的半成品）。
 *
 * 当初没发的理由写在下面 makeCredentialSync 里：「grok 校验 refresh_token 非空
 * + 一堆 profile 字段」。2026-09-04 用**真发一次推理请求**做判据重验（grok 1.0.13）：
 * - `refresh_token` **可以为空** —— 旧论断不成立。而且平台不持有 refresh 反而是
 *   好事：控制面是唯一刷新方（token-manager），不会和用户本机 CLI 抢着刷。
 * - 「一堆 profile 字段」实际只缺 **`create_time`** 一个：7 个候选字段逐个加回，
 *   只有它让鉴权转绿；缺它报 `Not signed in`。且可用当下时间自造。
 *
 * ⚠️ 判据教训：最初用 `grok models` 的自述行（"You are logged in"）判断，
 * **把 key 改坏它照样说已登录** —— 那行只反映本地解析、不打服务器。必须用
 * 真实请求，负锚（坏 key → 401）能翻红才算数。
 */
export function buildGrokAuthRecord(xai) {
  if (!xai?.access) throw new Error('grok creds: no access token')
  return {
    [`${XAI_ISSUER}::${XAI_CLIENT_ID}`]: {
      key: xai.access,
      auth_mode: 'oidc',
      user_id: xai.user_id || '',
      email: xai.email || '',
      refresh_token: '',
      expires_at: xai.expires_at,
      oidc_issuer: XAI_ISSUER,
      oidc_client_id: XAI_CLIENT_ID,
      principal_type: 'User',
      // 实测唯一必需的 profile 字段。控制面不下发它，用当下时间自造即可。
      create_time: xai.create_time || new Date().toISOString(),
    },
  }
}

export async function writeGrokAuth(grokHomeHost, xai) {
  const record = buildGrokAuthRecord(xai)
  await fs.mkdir(grokHomeHost, { recursive: true })
  const file = path.join(grokHomeHost, 'auth.json')
  const tmp = `${file}.tmp.${process.pid}`
  await fs.writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
  await fs.rename(tmp, file)
}

/**
 * Managed Kimi Code provider via API-key mode (kimi-code source branch 2.5:
 * type:'kimi' + managed baseUrl + apiKey → verified supported). The OAuth
 * access_token is the bearer credential against api.kimi.com/coding/v1.
 * Rewritten each run with the freshest access token from the token-manager.
 */
export async function writeKimiConfig(kimiHomeHost, kimi) {
  if (!kimi?.access_token) throw new Error('kimi creds: no access token')
  await fs.mkdir(kimiHomeHost, { recursive: true })
  const toml = `# Auto-generated by feishu-grok-bridge (H-P1.4). Direct-connect, no proxy.
default_model = "${KIMI_MODEL_ALIAS}"
default_permission_mode = "auto"
telemetry = false

[providers."managed:kimi-code"]
type = "kimi"
base_url = "https://api.kimi.com/coding/v1"
api_key = "${kimi.access_token}"

[models."${KIMI_MODEL_ALIAS}"]
provider = "managed:kimi-code"
model = "${KIMI_PROVIDER_MODEL}"
max_context_size = ${KIMI_MAX_CONTEXT_SIZE}
capabilities = ${JSON.stringify(KIMI_MODEL_CAPABILITIES)}
`
  const file = path.join(kimiHomeHost, 'config.toml')
  const tmp = `${file}.tmp.${process.pid}`
  await fs.writeFile(tmp, toml, { mode: 0o600 })
  await fs.rename(tmp, file)
}

/** 控制面凭据缓存 TTL（内存内），默认 2h。 */
export function credsStaleTtlMs() {
  const n = Number(process.env.H_CREDS_STALE_TTL_MS)
  return Number.isFinite(n) && n > 0 ? n : 2 * 60 * 60_000
}

/**
 * 「控制面不可达」类错误：连接层失败 / 超时 / 5xx。用于 runner 起模型前 fail-fast——
 * 与「控制面明确说没绑定」（业务 4xx）区分开，后者要走各自的引导文案。
 */
export function isControlTransportError(message) {
  return /fetch failed|aborted due to timeout|ECONN|ETIMEDOUT|EAI_AGAIN|socket hang up|: HTTP 5\d\d\b/i.test(
    String(message || ''),
  )
}

/**
 * Build a credential-sync closure for one user app. Called before each engine
 * spawn: pulls fresh access token(s) and writes the engine's auth file into the
 * sandbox tree. Best-effort — on control-plane failure the last-good on-disk
 * credential is left in place (engine fails loudly only if none exists yet).
 *
 * @returns {{ ok: boolean, error?: string, wrote?: string }}
 */
export function makeCredentialSync({ client, spec, engine, uid, log = () => {}, now = null }) {
  // 2026-09-21 · 内存内 last-good 兜底（川哥拍板）。控制面短断（公司出口封 HK 356s）时
  // 沿用上一次拿到的凭据，**只在本进程内存里、不落盘**——与「key 不落盘」不冲突：
  // key 本来就要经这个进程的内存再进 FD。TTL 默认 2h（H_CREDS_STALE_TTL_MS 可调）；
  // device 型令牌自带 expires_at，过期的缓存不用（拿过期 token 去打只会 401）。
  // 事故形态：11:38:05 creds fetch failed → 无 key 起 grok → 用户看到「Not signed in」。
  let lastGood = null
  const nowFn = typeof now === 'function' ? now : Date.now
  return async function syncCredentials() {
    if (!client?.enabled) return { ok: false, error: 'control client disabled' }
    let data
    let stale = false
    try {
      data = await client.fetchCreds(uid)
      lastGood = { data, at: nowFn() }
    } catch (err) {
      const message = String(err.message || err).slice(0, 160)
      log('creds sync fetch fail', uid, message)
      const ageMs = lastGood ? nowFn() - lastGood.at : Infinity
      if (!lastGood || ageMs > credsStaleTtlMs()) {
        return { ok: false, error: message, transport: isControlTransportError(message) }
      }
      const cachedExpiry = Date.parse(String(lastGood.data?.xai?.expires_at || ''))
      if (Number.isFinite(cachedExpiry) && cachedExpiry <= nowFn()) {
        log('creds sync stale-expired', uid, `age=${Math.round(ageMs / 1000)}s`)
        return { ok: false, error: message, transport: isControlTransportError(message) }
      }
      data = lastGood.data
      stale = true
      log('creds sync stale-fallback', uid, `age=${Math.round(ageMs / 1000)}s`)
    }
    try {
      if (engine === 'kimi') {
        if (!data.kimi?.access_token) {
          return { ok: false, error: data.kimiNeedRebind ? 'need_rebind_kimi' : 'no_kimi_binding' }
        }
        await writeKimiConfig(spec.kimiHomeHost, data.kimi)
        return { ok: true, wrote: 'kimi', stale }
      }
      // Phase B：apikey 型订阅（智谱/MiniMax，omp runner）。key **不落盘**——
      // runner 每次 spawn 经 bwrap `--args FD` 把 <envVar>=<key> 注进沙箱
      // （与 XAI_API_KEY 同一条安全路径，argv / env 快照 / 磁盘上都没有它）。
      // 兜底只在本进程内存（见上方 lastGood），磁盘上仍然没有它。
      if (engine === 'zhipu' || engine === 'minimax') {
        const sub = data[engine]
        if (!sub?.api_key) {
          return {
            ok: false,
            error: data[`${engine}NeedRebind`] ? `need_rebind_${engine}` : `no_${engine}_binding`,
          }
        }
        if (!sub.envVar || !sub.model) {
          return { ok: false, error: `${engine} creds incomplete (envVar/model missing)` }
        }
        return {
          ok: true,
          stale,
          wrote: engine,
          apiKey: sub.api_key,
          envVar: sub.envVar,
          model: sub.model,
          // v1.19.0 动态模型：候选（厂商列表新→旧）+ 兜底。runner 与本机
          // omp catalog 求交集后定稿（omp 拒跑 catalog 外模型，实测）。
          candidates: Array.isArray(sub.candidates) ? sub.candidates : [],
          ompProvider: sub.ompProvider || String(sub.model).split('/')[0],
          fallbackModel: sub.fallbackModel || '',
        }
      }
      // v1.48.0：端点模式绑了 key 但还没选模型 —— 控制面刻意不下发凭据，
      // 这里给一个能直说的错误码。放行到「grok 自己挑默认」会挑到图像模型
      // （真机实测 gpt-image-2），那种失败表现为答非所问，比报错难查得多。
      if (data.xaiNeedsModel) {
        return { ok: false, error: 'no_xai_model_selected' }
      }
      if (!data.xai?.access) {
        return { ok: false, error: data.xaiNeedRebind ? 'need_rebind_xai' : 'no_xai_binding' }
      }
      // grok：不写 auth.json（grok 校验 refresh_token 非空 + 一堆 profile 字段，
      // 我们既不下发 refresh 又不想拼完整格式）。改注入 XAI_API_KEY——SuperGrok
      // OAuth access token 对 api.x.ai 原生有效（omp 同理），grok 认，且天然只带
      // access、无 refresh。runner 每次 spawn 前把它 --setenv 进沙箱。
      //
      // v1.48.0 · 两种绑定模式在这里已经汇流：device（OAuth）与 endpoint
      // （用户自填 URL + key）的 key 都在 `access`，上面那行一个字不用改。
      // 端点模式额外带 base_url（注入 GROK_MODELS_BASE_URL，grok 据此切成
      // API key 鉴权并从该地址拉模型表）和 model（`-m` 用）。
      return {
        ok: true,
        stale,
        wrote: 'grok',
        xaiNeedRebind: typeof data.xaiNeedRebind === 'boolean' ? data.xaiNeedRebind : null,
        xaiApiKey: data.xai.access,
        xaiBaseUrl: data.xai.mode === 'endpoint' ? data.xai.base_url || '' : '',
        xaiModel: data.xai.mode === 'endpoint' ? data.xai.model || '' : '',
        // v1.68.0 · 订阅登录要的身份字段。控制面**本来就下发**了这几项
        // （mode/expires_at/email/user_id），此前这一层没往上传，执行面就以为
        // 只能拿到一个裸 token —— 于是差点走成「从 owner 本机读 auth.json」
        // 那条不可推广的歪路。**这是本条链上第 N 个逐字段白名单：加字段必须
        // 在这里显式列出，漏一个就是静默断链、全程零报错。**
        xaiMode: String(data.xai.mode || ''),
        xaiExpiresAt: String(data.xai.expires_at || ''),
        xaiEmail: String(data.xai.email || ''),
        xaiUserId: String(data.xai.user_id || ''),
        // 0 = 用户没设，执行面不写覆盖块（不是「设成 0」）
        xaiContextWindow: data.xai.mode === 'endpoint' ? Number(data.xai.context_window) || 0 : 0,
      }
    } catch (err) {
      log('creds sync write fail', uid, String(err.message || err).slice(0, 160))
      return { ok: false, error: String(err.message || err).slice(0, 160) }
    }
  }
}
