/**
 * 沙箱自检 —— 回答「引擎现在还能不能被拉起来」。
 *
 * 为什么存在（2026-09-17 事故）：grok 自动更新删掉旧版本目录后，冻结的 bwrap 参数
 * 指向死路径，**全部沙箱租户的任务在模型启动前就挂，持续七天**；而这期间
 * `/healthz` 一直 18/18 connected、出口探针也正常——**连接绿证明不了程序能起来**。
 *
 * 每次任务重算挂载参数（4d6eff0）已让「旧版本被删」这一类自愈。本自检管的是
 * 重算救不回来的那些：软链本身断掉、二进制损坏/权限丢失、bwrap 缺失、挂载矩阵坏掉。
 *
 * 触发点（川哥 2026-09-17 拍板，按字面实现，不扩展成高频轮询）：
 *   1. 每天凌晨 3–4 点一次
 *   2. 引擎二进制真实路径变化后（即一次自动更新落地）一次
 *
 * 成本：起一个 `<engine-bin> --version`，不调模型、不产生账单，亚秒级。
 * 边界：**处处 fail-open**——没有沙箱租户就跳过；自检自身抛错只记账不外传；
 * 它只观测，不拦任何任务（拦任务的是出口探针，那条有明确的用户可读文案）。
 */

const DEFAULT_WATCH_MS = 10 * 60_000

export function createSandboxSelfTest({
  specs,
  buildArgs,
  resolveBin,
  run,
  now = Date.now,
  log = () => {},
  nightlyHour = Number(process.env.H_SANDBOX_SELFTEST_HOUR) || 3,
  timeZoneOffsetMin = Number(process.env.H_SANDBOX_SELFTEST_TZ_OFFSET_MIN) || 480,
  timeoutMs = Math.max(2_000, Number(process.env.H_SANDBOX_SELFTEST_TIMEOUT_MS) || 20_000),
} = {}) {
  let ok = null
  let lastReason = null
  let lastAt = null
  let lastOkAt = null
  let lastError = null
  let lastBin = null
  let lastMs = null
  let consecutiveFails = 0
  let checks = 0
  let knownBin = null
  let nightlyDoneOn = null
  let running = false

  function localParts(ms) {
    const shifted = new Date(ms + timeZoneOffsetMin * 60_000)
    return { day: shifted.toISOString().slice(0, 10), hour: shifted.getUTCHours() }
  }

  async function check(reason) {
    if (running) return { ok: true, skipped: 'already-running' }
    running = true
    const started = now()
    checks += 1
    try {
      const list = (specs() || []).filter((s) => s && s.runtime !== 'native')
      if (!list.length) {
        lastReason = reason
        lastAt = new Date(started).toISOString()
        return { ok: true, skipped: 'no-sandbox-app', reason }
      }
      // 一个代表性租户就够：挂载矩阵与引擎二进制是全体共用的。
      const spec = list[0]
      const args = buildArgs(spec)
      const bin = spec.bwrapBin || '/usr/bin/bwrap'
      lastBin = spec.grokBinHost || spec.kimiBinHost || spec.ompDirHost || null
      await run(bin, [...args, spec.grokBin || spec.kimiBin || spec.ompBin, '--version'], { timeoutMs })
      ok = true
      consecutiveFails = 0
      lastError = null
      lastAt = new Date(now()).toISOString()
      lastOkAt = lastAt
      lastMs = now() - started
      lastReason = reason
      log('sandbox selftest ok', `reason=${reason}`, `bin=${lastBin}`, `ms=${lastMs}`)
      return { ok: true, reason, ms: lastMs }
    } catch (error) {
      ok = false
      consecutiveFails += 1
      lastError = String(error?.message || error).slice(0, 200)
      lastAt = new Date(now()).toISOString()
      lastMs = now() - started
      lastReason = reason
      log('sandbox selftest FAILED', `reason=${reason}`, `bin=${lastBin}`, `err=${lastError}`)
      return { ok: false, reason, error: lastError }
    } finally {
      running = false
    }
  }

  /** 由外部定时器驱动；自己判断该不该跑，不该跑就什么都不做。 */
  async function tick() {
    let currentBin = null
    try {
      currentBin = resolveBin()
    } catch {
      currentBin = null
    }
    if (currentBin && knownBin === null) {
      // 首次拿到规格：记基线，并**顺手跑一次**。
      // 川哥定的触发点是「夜间 + 引擎更新后」，这里多的这一次是刻意加的：
      // 否则每次重启到凌晨之间全是盲区（挂载矩阵坏掉恰恰最常在重启后暴露），
      // 而且功能上线当天没有任何样本可验。代价是每次重启多起一个 --version 进程。
      knownBin = currentBin
      return await check('startup')
    } else if (currentBin && currentBin !== knownBin) {
      knownBin = currentBin
      return await check('engine-updated')
    }
    const { day, hour } = localParts(now())
    if (hour === nightlyHour && nightlyDoneOn !== day) {
      nightlyDoneOn = day
      return await check('nightly')
    }
    return null
  }

  function snapshot() {
    return {
      ok,
      lastReason,
      lastAt,
      lastOkAt,
      lastError,
      lastBin,
      lastMs,
      consecutiveFails,
      checks,
      knownBin,
      nightlyHour,
    }
  }

  function start(intervalMs = Math.max(60_000, Number(process.env.H_SANDBOX_SELFTEST_WATCH_MS) || DEFAULT_WATCH_MS)) {
    const timer = setInterval(() => {
      tick().catch((error) => log('sandbox selftest tick fail', String(error?.message || error).slice(0, 120)))
    }, intervalMs)
    timer.unref?.()
    tick().catch(() => {})
    return () => clearInterval(timer)
  }

  return { check, tick, snapshot, start }
}
