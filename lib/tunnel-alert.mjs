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
 * 所以隧道断的时候，这条告警路径**恰恰是通的**。
 * 反过来讲：如果连控制面都拉不到，那是另一种故障，这里只记日志不猜测。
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

/** 还没修好时隔多久再提醒一次。 */
const REPEAT_MS = Number(process.env.H_TUNNEL_ALERT_REPEAT_MS || 6 * 60 * 60 * 1000)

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
  await fs.writeFile(f, `${JSON.stringify(st, null, 2)}\n`, 'utf8')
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
function since(iso) {
  const t = Date.parse(iso || '')
  if (!Number.isFinite(t)) return ''
  const m = Math.max(0, Math.round((Date.now() - t) / 60000))
  if (m < 60) return `${m} 分钟`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} 小时 ${m % 60} 分钟`
  return `${Math.floor(h / 24)} 天 ${h % 24} 小时`
}

export function buildDownCard(t, { repeat = false } = {}) {
  const dur = since(t.since)
  const lines = [
    '**执行机的运维通道进不去了。**',
    '',
    '用户侧不受影响 —— Bot 走的是出站连接，照常收发消息。断的是我们自己 ssh 进去排查的那条路。',
    '',
    `- 目标：\`${t.target || '?'}\``,
    `- 判定断开：${cn(t.since)}${dur ? `（已 ${dur}）` : ''}`,
    `- 最后一次通：${cn(t.lastOkAt)}`,
    `- 现象：${t.lastError || '未知'}`,
    `- 连续失败：${t.consecutiveFails ?? '?'} 次`,
    '',
    '**怎么修**（主路已经断了，得走 mini-pub 中转那条）：',
    '```',
    "ssh -t dev198-jump 'sudo systemctl restart frpc'",
    '```',
    '注意 `-t` 不能少，否则 sudo 报「A terminal is required」。',
  ]
  if (repeat) lines.push('', `（这是重复提醒，第 ${t._notifyCount || 2} 次 —— 还没恢复。）`)
  return { title: '⚠️ 运维通道断开', template: 'red', body: lines.join('\n') }
}

export function buildUpCard(t, downSince) {
  const dur = since(downSince)
  return {
    title: '✅ 运维通道已恢复',
    template: 'green',
    body: [
      '执行机的 ssh 又进得去了。',
      '',
      `- 目标：\`${t.target || '?'}\``,
      `- 恢复时间：${cn(t.lastOkAt || t.since)}`,
      dur ? `- 本次中断约 ${dur}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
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
export function createTunnelAlert({ controlClient, root, send, log = () => {} }) {
  async function runOnce() {
    if (!controlClient?.enabled) return { skipped: 'no-control' }
    let data
    try {
      data = await controlClient.fetchTunnelStatus()
    } catch (e) {
      // 控制面拉不到是另一种故障，这里不猜、不告警，只留痕
      log('tunnel-alert fetch fail', String(e.message || e).slice(0, 100))
      return { skipped: 'fetch-fail' }
    }
    const t = data?.tunnel
    if (!t) return { skipped: 'no-data' }
    // ok === null 意味着探针还没出结果（刚重启）。**未知不是故障**，不报。
    if (t.ok == null) return { skipped: 'unknown' }

    const st = await loadState(root)

    if (t.down) {
      const isNewIncident = st.notifiedSince !== t.since
      const cooled =
        st.notifiedAt && Date.now() - Date.parse(st.notifiedAt) >= REPEAT_MS
      if (!isNewIncident && !cooled) return { skipped: 'cooldown' }
      const count = isNewIncident ? 1 : (st.notifyCount || 1) + 1
      await send(buildDownCard({ ...t, _notifyCount: count }, { repeat: !isNewIncident }))
      await saveState(root, {
        state: 'down',
        notifiedSince: t.since,
        notifiedAt: new Date().toISOString(),
        notifyCount: count,
      })
      log('tunnel-alert sent', isNewIncident ? 'new' : `repeat#${count}`, t.lastError || '')
      return { sent: 'down', repeat: !isNewIncident }
    }

    // 通了：只有「之前报过断」才需要发恢复卡，否则天天开机都发一张
    if (st.state === 'down') {
      await send(buildUpCard(t, st.notifiedSince))
      await saveState(root, { state: 'ok', notifiedSince: null, notifiedAt: null, notifyCount: 0 })
      log('tunnel-alert sent', 'recovered')
      return { sent: 'up' }
    }
    if (st.state !== 'ok') await saveState(root, { ...st, state: 'ok' })
    return { skipped: 'healthy' }
  }

  return { runOnce }
}
