/**
 * H · 反向隧道告警：探针发现运维通道断了 → 主动发卡片，而不是等人去查。
 *
 * ## 补的是探针的另一半
 *
 * 控制面已经有探针（`control-plane/lib/tunnel-probe.mjs`）并把状态挂在
 * `/internal/tunnel-status` 上。但**「能查」不等于「会告诉你」** ——
 * 2026-07-26 那次 frpc 静默失联两天，就算当时探针在跑，也仍然要有人想起来
 * 去打开那个页面才看得见。一个没人看的健康页和没有健康页，
 * 在故障当时的效果是一样的。
 *
 * ## 为什么发得出去
 *
 * 隧道断的是**控制面 → 执行机的入站 SSH**。执行面这边所有对外连接都是
 * 出站的：拉控制面 `/internal/*` 是出站 HTTPS，发飞书卡片是出站 HTTPS。
 * 飞书出站告警与 SSH 隧道分离，是否真正送达以发送回执为准，不由连接方向推断。
 * 控制面也不可达时，另报监测数据不可用，不把未知状态当作隧道断开或健康。
 *
 * ## 三条防打扰的规矩
 *
 * 1. 判定权在控制面探针（连续 N 次失败才算断），这里不重复判定；
 * 2. 同一次故障只报一次 —— 用探针给的 `since` 当故障标识，`since` 没变
 *    就是同一次；
 * 3. 一直不修就按冷却期重复提醒（默认 6 小时），**不是只报一次就闭嘴** ——
 *    静默两天正是我们要治的病。
 *
 * 恢复了也发一张，否则用户不知道「刚才那条还算不算数」。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { evolveRoot } from './evolve-log.mjs'
import { atomicWriteFile, enqueueFileMutation } from './file-mutation-queue.mjs'

export const DEFAULT_TUNNEL_ALERT_INTERVAL_MS = 60_000

function stateFile(bridgeRoot) {
  return path.join(evolveRoot(bridgeRoot), 'tunnel-alert.json')
}

async function loadState(bridgeRoot) {
  try {
    return JSON.parse(await fs.readFile(stateFile(bridgeRoot), 'utf8'))
  } catch {
    return { state: null, notifiedSince: null, notifiedAt: null, notifyCount: 0 }
  }
}

async function saveState(bridgeRoot, st) {
  const f = stateFile(bridgeRoot)
  await fs.mkdir(path.dirname(f), { recursive: true })
  await atomicWriteFile(f, `${JSON.stringify(st, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
}

/** ISO → 北京时间的「MM-DD HH:mm」。拿不到就原样回，不编。 */
function cn(iso) {
  if (!iso) return '未知'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return String(iso).slice(0, 16)
  const d = new Date(t + 8 * 3600_000)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`
}

/** 「断了多久」——说人话，比一串时间戳好用。 */
function since(iso, now = Date.now()) {
  const t = Date.parse(iso || '')
  if (!Number.isFinite(t)) return ''
  const m = Math.max(0, Math.round((now - t) / 60000))
  if (m < 60) return `${m} 分钟`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} 小时 ${m % 60} 分钟`
  return `${Math.floor(h / 24)} 天 ${h % 24} 小时`
}

function maintenanceGuidance() {
  return [
    '**独立运维入口（在管理员 Air 上使用）**',
    '- 首选：`ssh dev198-mesh`；本机 `ssh dev198` 已切到同一 Mesh 路径。',
    '- 第二入口：`ssh dev198-jump`（mini-mesh → 执行机有线地址）。',
    '- 公网旧入口：`ssh dev198-frp`；它不是独立备用。',
    '- 备用可用性：云端未实时核验；用 `ops/check-maintenance-access.mjs` 做真实登录检查。',
    '先检查连接与服务状态，不默认重启 FRP 或 Bot；共享 FRP 还承载语音和 LiveKit 转发。',
  ]
}

export function buildDownCard(t, { repeat = false, now = Date.now() } = {}) {
  const dur = since(t.since, now)
  const lines = [
    '**香港 FRP 公网运维入口异常；独立 Mesh 入口需另外核验。**',
    '',
    '已确认的是香港侧 SSH 反向通道异常。Bot 业务、模型调用和其他 FRP 转发的影响尚未核实，不能由这条探针推断。',
    '',
    `- 目标：\`${t.target || '?'}\``,
    `- 判定断开：${cn(t.since)}${dur ? `（已 ${dur}）` : ''}`,
    `- 首次观测失败：${cn(t.firstFailureAt)}`,
    `- 最新采样：${cn(t.lastProbeAt)}`,
    `- 最后一次通：${cn(t.lastOkAt)}`,
    `- 现象：${t.lastError || '未知'}`,
    `- 连续失败：${t.consecutiveFails ?? '?'} 次`,
    `- 本次确认断开时的失败数：${t.confirmedFailureCount ?? '未核实'} 次`,
    '',
    ...maintenanceGuidance(),
  ]
  if (repeat) lines.push('', `（这是重复提醒，第 ${t._notifyCount || 2} 次 —— 还没恢复。）`)
  return { title: '⚠️ 公网运维通道断开', template: 'red', body: lines.join('\n') }
}

export function buildUpCard(t, downSince, { now = Date.now() } = {}) {
  const dur = since(downSince, now)
  return {
    title: '✅ 公网运维通道已恢复',
    template: 'green',
    body: [
      '香港侧 SSH 反向通道已达到连续成功确认条件。这个判据是 SSH 协议握手，不代表管理员公网登录或备用路径已验收。',
      '',
      `- 目标：\`${t.target || '?'}\``,
      `- 恢复时间：${cn(t.lastOkAt || t.since)}`,
      `- 连续成功：${Number.isInteger(t.consecutiveSuccesses) ? t.consecutiveSuccesses : '未核实'} 次；要求 ${Number.isInteger(t.recoveryThreshold) ? t.recoveryThreshold : '未核实'} 次。`,
      dur ? `- 本次中断约 ${dur}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  }
}

export function classifyTunnelObservation(snapshot, now = Date.now()) {
  const required = ['schemaVersion', 'target', 'ok', 'down', 'status', 'fresh', 'lastProbeOk', 'lastProbeAt', 'intervalMs', 'staleAfterMs', 'consecutiveFails', 'consecutiveSuccesses', 'confirmedFailureCount', 'failThreshold', 'recoveryThreshold']
  const missing = required.filter((key) => !snapshot || !Object.hasOwn(snapshot, key))
  if (missing.length) return { kind: 'unavailable', reason: `SNAPSHOT_SCHEMA_MISSING(${missing.join(',')})` }
  if (snapshot.schemaVersion !== 2 || typeof snapshot.down !== 'boolean' || typeof snapshot.fresh !== 'boolean') return { kind: 'unavailable', reason: 'SNAPSHOT_SCHEMA_INVALID' }
  if (snapshot.status === 'retired') {
    if (snapshot.enabled !== false || snapshot.maintenanceTransport !== 'mesh' || snapshot.monitorPurpose !== 'legacy-frp-ssh' || snapshot.retirementReason !== 'maintenance_uses_independent_mesh' || snapshot.ok !== null || snapshot.down || snapshot.fresh || snapshot.lastProbeOk !== null || snapshot.lastProbeAt !== null) {
      return { kind: 'unavailable', reason: 'SNAPSHOT_RETIREMENT_INVALID' }
    }
    return { kind: 'retired' }
  }
  if (snapshot.ok !== null && typeof snapshot.ok !== 'boolean') return { kind: 'unavailable', reason: 'SNAPSHOT_SCHEMA_INVALID' }
  if (![snapshot.intervalMs, snapshot.staleAfterMs, snapshot.failThreshold, snapshot.recoveryThreshold].every((value) => Number.isSafeInteger(value) && value > 0) || snapshot.recoveryThreshold < 2) return { kind: 'unavailable', reason: 'SNAPSHOT_CONFIGURATION_INVALID' }
  if (![snapshot.consecutiveFails, snapshot.consecutiveSuccesses, snapshot.confirmedFailureCount].every((value) => Number.isSafeInteger(value) && value >= 0)) return { kind: 'unavailable', reason: 'SNAPSHOT_COUNTER_INVALID' }
  if (snapshot.probeError === 'INVALID_PROBE_CONFIGURATION') return { kind: 'unavailable', reason: 'INVALID_PROBE_CONFIGURATION' }
  if (snapshot.lastProbeAt === null) return { kind: 'unavailable', reason: 'PROBE_NOT_YET_EXECUTED' }
  const age = now - Date.parse(snapshot.lastProbeAt)
  if (!Number.isFinite(age) || age < -30_000 || age > snapshot.staleAfterMs || !snapshot.fresh) return { kind: 'unavailable', reason: 'SNAPSHOT_STALE' }
  if (snapshot.lastProbeOk === null || snapshot.probeError || snapshot.status === 'unknown') return { kind: 'unavailable', reason: ['INVALID_PROBE_CONFIGURATION', 'PROBE_EXECUTION_FAILED'].includes(snapshot.probeError) ? snapshot.probeError : 'PROBE_RESULT_UNAVAILABLE' }
  if (typeof snapshot.lastProbeOk !== 'boolean') return { kind: 'unavailable', reason: 'PROBE_RESULT_INVALID' }
  if (snapshot.status === 'down' && snapshot.down && snapshot.ok === false && !snapshot.lastProbeOk && snapshot.confirmedFailureCount >= snapshot.failThreshold && snapshot.consecutiveFails > 0 && Number.isFinite(Date.parse(snapshot.since))) return { kind: 'down' }
  if (snapshot.status === 'healthy' && !snapshot.down && snapshot.ok === true && snapshot.lastProbeOk && snapshot.consecutiveSuccesses >= snapshot.recoveryThreshold) return { kind: 'healthy' }
  if (snapshot.status === 'checking' && snapshot.ok === null && !snapshot.down) return { kind: 'pending' }
  if (snapshot.status === 'degraded' && snapshot.ok === true && !snapshot.down && !snapshot.lastProbeOk && snapshot.consecutiveFails > 0 && snapshot.consecutiveFails < snapshot.failThreshold) return { kind: 'pending' }
  if (snapshot.status === 'recovering' && snapshot.lastProbeOk && snapshot.consecutiveSuccesses > 0 && snapshot.consecutiveSuccesses < snapshot.recoveryThreshold && ((snapshot.ok === false && snapshot.down) || (snapshot.ok === true && !snapshot.down))) return { kind: 'pending' }
  return { kind: 'unavailable', reason: 'SNAPSHOT_STATE_INCONSISTENT' }
}

export function buildUnavailableCard(reason, { recovered = false } = {}) {
  return {
    title: recovered ? '✅ 运维监测数据已恢复' : '⚠️ 运维监测暂不可用',
    template: recovered ? 'green' : 'orange',
    body: [
      recovered ? '已重新取得新鲜监测数据。这里确认的是监测数据恢复，不是全部业务链路恢复。' : '当前没有取得可靠的最新监测结果，SSH 通道和业务影响均未核实；这与已确认通道断开是两种不同情况。',
      `- 监测原因：${reason}`,
      '',
      ...maintenanceGuidance(),
    ].join('\n'),
  }
}

/**
 * @param {object} p
 * @param {{fetchTunnelStatus:Function}} p.controlClient
 * @param {string} p.root  bridge 根目录
 * @param {(card:{title:string,body:string,template:string})=>Promise<any>} p.send
 *        发送函数由调用方注入（它才知道该用哪个 App 的 client、发给谁）。
 *        本模块因此可以脱离飞书单测。
 * @param {Function} [p.log]
 */
export function createTunnelAlert({
  controlClient, root, send, log = () => {}, now = () => Date.now(),
  repeatMs = Number(process.env.H_TUNNEL_ALERT_REPEAT_MS || 6 * 60 * 60 * 1000),
  unavailableThreshold = Number(process.env.H_TUNNEL_ALERT_UNAVAILABLE_FAILS || 3),
  maintenanceTransport = process.env.H_MAINTENANCE_TRANSPORT || 'frp',
}) {
  const transport = String(maintenanceTransport).trim()
  const repeatInterval = Number.isSafeInteger(repeatMs) && repeatMs > 0 ? repeatMs : 6 * 60 * 60 * 1000
  const threshold = Number.isSafeInteger(unavailableThreshold) && unavailableThreshold > 0 ? unavailableThreshold : 3
  async function observe() {
    const st = await loadState(root)
    if (transport === 'mesh') {
      await saveState(root, { ...st, state: 'retired', retirementReason: 'maintenance_uses_independent_mesh' })
      return { skipped: 'legacy-frp-retired', maintenanceTransport: transport, meshVerified: false }
    }
    let data
    let observation
    if (transport !== 'frp') observation = { kind: 'unavailable', reason: 'INVALID_MAINTENANCE_TRANSPORT' }
    try {
      if (!observation) data = await controlClient.fetchTunnelStatus()
    } catch (e) {
      // 控制面拉不到与真实 SSH 故障分流，连续取不到才通知管理员。
      observation = { kind: 'unavailable', reason: Number.isInteger(e?.status) ? `CONTROL_HTTP_${e.status}` : 'CONTROL_FETCH_UNAVAILABLE' }
    }
    const t = data?.tunnel
    if (!observation && data?.ok !== true) observation = { kind: 'unavailable', reason: 'CONTROL_RESPONSE_REJECTED' }
    observation ||= classifyTunnelObservation(t, now())
    if (observation.kind === 'retired') {
      await saveState(root, { ...st, state: 'retired', retirementReason: t.retirementReason })
      return { skipped: 'legacy-frp-retired', maintenanceTransport: t.maintenanceTransport, meshVerified: false }
    }
    if (observation.kind === 'unavailable') {
      st.unavailableCount = (Number(st.unavailableCount) || 0) + 1
      st.unavailableReason = observation.reason
      const cooled = st.unavailableNotifiedAt && now() - Date.parse(st.unavailableNotifiedAt) >= repeatInterval
      if (st.unavailableCount >= threshold && (!st.unavailableNotifiedAt || cooled)) {
        await send(buildUnavailableCard(observation.reason))
        st.unavailableNotifiedAt = new Date(now()).toISOString()
        await saveState(root, st)
        log('tunnel-alert monitoring unavailable', observation.reason, `count=${st.unavailableCount}`)
        return { sent: 'unavailable', reason: observation.reason }
      }
      await saveState(root, st)
      return { pending: 'unavailable', reason: observation.reason, consecutiveUnavailable: st.unavailableCount }
    }
    st.unavailableCount = 0
    if (observation.kind === 'pending') {
      await saveState(root, st)
      return { pending: t.status }
    }

    if (observation.kind === 'down') {
      const isNewIncident = st.notifiedSince !== t.since
      const cooled =
        st.notifiedAt && now() - Date.parse(st.notifiedAt) >= repeatInterval
      if (!isNewIncident && !cooled) {
        await saveState(root, st)
        return { skipped: 'cooldown' }
      }
      const count = isNewIncident ? 1 : (st.notifyCount || 1) + 1
      await send(buildDownCard({ ...t, _notifyCount: count }, { repeat: !isNewIncident, now: now() }))
      await saveState(root, {
        ...st,
        state: 'down',
        notifiedSince: t.since,
        notifiedAt: new Date(now()).toISOString(),
        notifyCount: count,
        unavailableNotifiedAt: null,
      })
      log('tunnel-alert sent', isNewIncident ? 'new' : `repeat#${count}`, t.lastError || '')
      return { sent: 'down', repeat: !isNewIncident }
    }

    // 通了：只有「之前报过断」才需要发恢复卡，否则天天开机都发一张
    if (st.state === 'down') {
      await send(buildUpCard(t, st.notifiedSince, { now: now() }))
      await saveState(root, { ...st, state: 'ok', notifiedSince: null, notifiedAt: null, notifyCount: 0, unavailableNotifiedAt: null })
      log('tunnel-alert sent', 'recovered')
      return { sent: 'up' }
    }
    if (st.unavailableNotifiedAt) {
      await send(buildUnavailableCard('CURRENT_MONITOR_DATA_VERIFIED', { recovered: true }))
      await saveState(root, { ...st, state: 'ok', unavailableNotifiedAt: null })
      return { sent: 'monitor-recovered' }
    }
    await saveState(root, { ...st, state: 'ok' })
    return { skipped: 'healthy' }
  }

  async function runOnce() {
    if (!controlClient?.enabled) return { skipped: 'no-control' }
    return enqueueFileMutation(stateFile(root), observe)
  }

  return { runOnce }
}
