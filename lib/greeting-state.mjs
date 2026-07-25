/**
 * 开场白冷却状态（文件落盘）。
 *
 * 为什么必须有：`im.chat.access_event.bot_p2p_chat_entered_v1` 是**每次用户打开
 * 与 Bot 的会话都会触发**，不是"第一次进"。不做冷却就等于用户每点一次会话就被
 * 推一张卡 —— 那不是欢迎，是刷屏。
 *
 * 磁盘出错一律 fail-open（当作"可以打招呼"）？**不行**，反了：磁盘读不出来时
 * 宁可**不打招呼**（fail-closed），因为误静默只是少一张卡，误重复就是刷屏。
 */
import fs from 'node:fs/promises'
import path from 'node:path'

const DEFAULT_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000
const MAX_ENTRIES = 5000

export class GreetingState {
  /**
   * @param {string} filePath
   * @param {{cooldownMs?:number, log?:Function}} [opts]
   */
  constructor(filePath, opts = {}) {
    this.filePath = filePath
    this.cooldownMs = opts.cooldownMs ?? DEFAULT_COOLDOWN_MS
    this.log = opts.log || (() => {})
    /** @type {Map<string, number>} key -> lastGreetedAt(ms) */
    this.mem = new Map()
    this._loaded = false
    this._saveChain = Promise.resolve()
    this._loadFailed = false
  }

  static key(appId, openId) {
    return `${appId}:${openId}`
  }

  async _ensureLoaded() {
    if (this._loaded) return
    this._loaded = true
    try {
      const data = JSON.parse(await fs.readFile(this.filePath, 'utf8'))
      for (const [k, at] of Object.entries(data?.entries || {})) {
        const n = Number(at)
        if (k && n > 0) this.mem.set(k, n)
      }
    } catch (err) {
      // 文件不存在 = 全新部署，正常；其它错误（权限/损坏）要留痕并转 fail-closed
      if (err?.code !== 'ENOENT') {
        this._loadFailed = true
        this.log('greeting state load failed', String(err.message || err).slice(0, 120))
      }
    }
  }

  /**
   * 是否该打招呼。**有副作用**：返回 true 的同时就记下时间戳，
   * 保证并发进入事件只会有一个拿到 true（同进程内 Map 是同步的）。
   */
  async claim(appId, openId, now = Date.now()) {
    await this._ensureLoaded()
    if (this._loadFailed) return false // fail-closed：宁可不打招呼，也不刷屏
    if (!appId || !openId) return false
    const k = GreetingState.key(appId, openId)
    const last = this.mem.get(k) || 0
    if (last && now - last < this.cooldownMs) return false
    this.mem.set(k, now)
    void this._save()
    return true
  }

  /** 首次见到该用户（用于区分"欢迎"和"回来了"两种文案）。 */
  async isFirstTime(appId, openId) {
    await this._ensureLoaded()
    return !this.mem.has(GreetingState.key(appId, openId))
  }

  _save() {
    this._saveChain = this._saveChain.then(async () => {
      try {
        // 超量时丢最旧的，避免文件无限长
        if (this.mem.size > MAX_ENTRIES) {
          const sorted = [...this.mem.entries()].sort((a, b) => b[1] - a[1])
          this.mem = new Map(sorted.slice(0, MAX_ENTRIES))
        }
        await fs.mkdir(path.dirname(this.filePath), { recursive: true })
        const tmp = `${this.filePath}.tmp`
        await fs.writeFile(tmp, JSON.stringify({ entries: Object.fromEntries(this.mem) }), 'utf8')
        await fs.rename(tmp, this.filePath) // 原子替换，别让崩溃留下半个 JSON
      } catch (err) {
        this.log('greeting state save failed', String(err.message || err).slice(0, 120))
      }
    })
    return this._saveChain
  }
}
