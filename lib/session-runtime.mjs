/**
 * Track per-session grok child processes for /stop and queue depth UX.
 */
export function createSessionRuntime() {
  /** @type {Map<string, {
   *   children: Set<import('node:child_process').ChildProcess>,
   *   running: number,
   *   queued: number,
   *   generation: number,
   *   stopRequested: boolean,
   * }>} */
  const map = new Map()

  function ensure(key) {
    const k = String(key || 'default')
    let s = map.get(k)
    if (!s) {
      s = {
        children: new Set(),
        running: 0,
        queued: 0,
        generation: 0,
        stopRequested: false,
      }
      map.set(k, s)
    }
    return s
  }

  function markQueued(key) {
    const s = ensure(key)
    s.queued += 1
    return s.queued
  }

  function unmarkQueued(key) {
    const s = ensure(key)
    s.queued = Math.max(0, s.queued - 1)
    return s.queued
  }

  /**
   * @param {string} key
   * @param {import('node:child_process').ChildProcess} child
   */
  function registerChild(key, child) {
    const s = ensure(key)
    s.children.add(child)
    s.running += 1
    s.stopRequested = false
    const onDone = () => {
      // F5：已移交后台注册表的 child 计数在 detach 时就扣过了，
      // 这里再扣会把**新前台任务**的 running 多扣一次
      if (child.hDetachedFromSession) return
      s.children.delete(child)
      s.running = Math.max(0, s.running - 1)
    }
    child.once('close', onDone)
    child.once('error', onDone)
    return s
  }

  /**
   * F5：把该会话当前全部 child 从会话计数/停止域移交出去（后台句柄接管）。
   * 之后本会话的「停」/isBusy 都不再涉及它们——停新任务绝不误杀后台任务。
   * @returns {import('node:child_process').ChildProcess[]}
   */
  function detachChildren(key) {
    const s = map.get(String(key || 'default'))
    if (!s) return []
    const moved = [...s.children]
    for (const child of moved) {
      child.hDetachedFromSession = true
      s.children.delete(child)
      s.running = Math.max(0, s.running - 1)
    }
    return moved
  }

  function isBusy(key) {
    const s = map.get(String(key || 'default'))
    if (!s) return false
    return s.running > 0 || s.queued > 0 || s.children.size > 0
  }

  function depth(key) {
    const s = map.get(String(key || 'default'))
    if (!s) return { running: 0, queued: 0, children: 0 }
    return {
      running: s.running,
      queued: s.queued,
      children: s.children.size,
    }
  }

  /**
   * Kill all children for session. Returns true if anything was killed.
   */
  function stop(key) {
    const s = map.get(String(key || 'default'))
    if (!s) return false
    s.stopRequested = true
    s.generation += 1
    let killed = false
    for (const child of [...s.children]) {
      killed = true
      // F5-2：child 级停止标记——runner 的 close 判定认它而不是 key 级 flag。
      // 否则「停」新任务时，已转后台的旧任务在 close 时读到 key 级 flag
      // 会被误标 stopped、结果整个丢掉（对抗 review 预演出的时序窗口）。
      child.hStopRequested = true
      try {
        child.kill('SIGTERM')
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          /* ignore */
        }
      }, 2000)
    }
    return killed
  }

  function wasStopRequested(key) {
    return Boolean(map.get(String(key || 'default'))?.stopRequested)
  }

  function clearStop(key) {
    const s = map.get(String(key || 'default'))
    if (s) s.stopRequested = false
  }

  function bumpGeneration(key) {
    const s = ensure(key)
    s.generation += 1
    return s.generation
  }

  function generation(key) {
    return map.get(String(key || 'default'))?.generation || 0
  }

  function listKeys() {
    return [...map.keys()]
  }

  function snapshot() {
    const sessions = {}
    for (const [k, s] of map) {
      sessions[k] = {
        running: s.running,
        queued: s.queued,
        children: s.children.size,
        stopRequested: s.stopRequested,
        generation: s.generation,
      }
    }
    return { keys: map.size, sessions }
  }

  return {
    markQueued,
    unmarkQueued,
    registerChild,
    detachChildren,
    isBusy,
    depth,
    stop,
    wasStopRequested,
    clearStop,
    bumpGeneration,
    generation,
    listKeys,
    snapshot,
  }
}
