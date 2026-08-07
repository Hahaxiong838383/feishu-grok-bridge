#!/usr/bin/env node
// 出口探针：回答「dev198 → 控制面这条直连，什么时候断的、断的时候机器什么状态」。
//
// 为什么存在（2026-08-07 事故）：dev198 出站断了 213 秒，11 个租户的飞书长连接被
// 拆掉重建，而事后**没有任何日志能说清那 213 秒是哪一跳断了**——bridge 只有一堆
// fetch failed（结果不是原因），内核零 link 事件，路由表是双默认路由（有线 metric 100
// / WiFi 600），上行不可达时不产生任何事件。出口类故障，服务器自己"事后自测"恒绿，
// 监控必须常驻在能看见断点的位置（见 memory feedback_user_side_outage_needs_user_side_monitor）。
//
// 为什么用 node 而不是 curl：bridge 调控制面走的是 node 内置 fetch（**不读 proxy
// 环境变量**，已实测：全套 proxy 变量指向死端口它照样 200，同组变量下 curl 退 7）。
// 探针必须复刻生产路径——用 curl 就是又一次「测的路径不是生产路径」。
//
// 输出策略（stdout → user journal，量控制在 ~300 行/天）：
//   - 状态翻转（OK↔FAIL）必记；FAIL 首次附路由/DNS 快照
//   - FAIL 持续期间每轮都记（故障窗口里每 5 秒一个点，就是我们要的时间线）
//   - OK 期间每 HEARTBEAT_EVERY 轮记一条心跳（默认 60 轮 = 5 分钟）
//
// 用法：
//   node ops/egress-probe.mjs            # 常驻（systemd 服务用这个）
//   node ops/egress-probe.mjs --once     # 探一次就退（退出码 0=OK 1=FAIL），验证/排障用

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

const TARGET = process.env.H_EGRESS_TARGET || 'https://ai.kidshub.cn/healthz'
const INTERVAL_MS = Math.max(1_000, Number(process.env.H_EGRESS_INTERVAL_MS || 5_000))
const TIMEOUT_MS = Math.max(500, Number(process.env.H_EGRESS_TIMEOUT_MS || 4_000))
const HEARTBEAT_EVERY = Math.max(1, Number(process.env.H_EGRESS_HEARTBEAT_EVERY || 60))
// 只用于 FAIL 时的路由快照（DNS 挂掉时 ip route get 还得有个 IP 可查）。
// 不参与探测本身——探测永远走域名，覆盖 DNS+TCP+TLS 全路径。
const ROUTE_IP = process.env.H_EGRESS_ROUTE_IP || '8.218.26.17'
const ONCE = process.argv.includes('--once')

const ts = () => new Date().toISOString()
const log = (line) => console.log(`[${ts()}] ${line}`)

async function probeOnce() {
  const t0 = Date.now()
  try {
    const res = await fetch(TARGET, {
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    // 消费掉 body，避免连接挂着
    await res.arrayBuffer().catch(() => {})
    return { ok: res.status === 200, detail: `http=${res.status}`, ms: Date.now() - t0 }
  } catch (error) {
    const name = error?.cause?.code || error?.name || 'Error'
    return { ok: false, detail: `${name}: ${String(error?.message || error).slice(0, 80)}`, ms: Date.now() - t0 }
  }
}

async function sh(cmd, args) {
  try {
    const { stdout } = await exec(cmd, args, { timeout: 3_000 })
    return stdout.trim().replace(/\s+/g, ' ').slice(0, 300)
  } catch (error) {
    return `(${cmd} failed: ${String(error?.message || error).slice(0, 60)})`
  }
}

// 故障那一刻的机器侧证据：走的哪条路由/哪块网卡、链路状态、DNS 是否还活着。
// 事后补拍没有意义——这正是 213 秒事故里缺的东西。
async function snapshot() {
  const [route, links, defaults, dns] = await Promise.all([
    sh('ip', ['route', 'get', ROUTE_IP]),
    sh('ip', ['-br', 'link']),
    sh('ip', ['route', 'show', 'default']),
    sh('getent', ['hosts', new URL(TARGET).hostname]),
  ])
  log(`snapshot route: ${route}`)
  log(`snapshot links: ${links}`)
  log(`snapshot default-routes: ${defaults}`)
  log(`snapshot dns: ${dns || '(no result)'}`)
}

if (ONCE) {
  const r = await probeOnce()
  log(`${r.ok ? 'OK' : 'FAIL'} ${r.detail} ${r.ms}ms target=${TARGET}`)
  if (!r.ok) await snapshot()
  process.exit(r.ok ? 0 : 1)
}

log(`egress probe start target=${TARGET} interval=${INTERVAL_MS}ms timeout=${TIMEOUT_MS}ms heartbeat-every=${HEARTBEAT_EVERY}`)

let lastOk = null // null=尚无读数；翻转判定用
let okStreak = 0
let failStartedAt = null

for (;;) {
  const r = await probeOnce()
  if (r.ok) {
    okStreak += 1
    if (lastOk === false) {
      const downMs = failStartedAt ? Date.now() - failStartedAt : 0
      log(`RECOVERED after ${downMs}ms down ${r.detail} ${r.ms}ms`)
      failStartedAt = null
    } else if (lastOk === null || okStreak % HEARTBEAT_EVERY === 0) {
      log(`OK ${r.detail} ${r.ms}ms streak=${okStreak}`)
    }
  } else {
    okStreak = 0
    if (lastOk !== false) {
      failStartedAt = Date.now()
      log(`FAIL(first) ${r.detail} ${r.ms}ms`)
      await snapshot()
    } else {
      log(`FAIL ${r.detail} ${r.ms}ms downMs=${failStartedAt ? Date.now() - failStartedAt : '?'}`)
    }
  }
  lastOk = r.ok
  await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS))
}
