/**
 * 记忆机制生效仪表（2026-09-06，评估文档 §3.6）。
 *
 * 进程内计数，bridge 把快照挂在 /health.memory。只有数字没有 uid（匿名，控制面可
 * 直接聚合展示）。它回答的是一个上线 5 周没人能一眼答出来的问题：
 * **这套记忆机制到底有没有在干活**——此前只能翻 7 天日志 grep 才知道
 * 召回 0 次、网关捕获只落了 2 条、冲突检测天天在炸。
 *
 * 判读口径（跟数字一起交付，不然极端值会冒充故障）：
 *   - 计数从 startedAt 起算，重启归零；分母用同窗口的 grok 任务数
 *   - recall.inject 为 0 不一定坏：H_MEMORY_RECALL_INJECT_UIDS 没开时 skip.gate 会等量涨
 *   - capture.skipped.* 是「判过了没写」，是正常路径不是失败；fail 才是异常
 */
export function createMemoryGauge({ now = Date.now } = {}) {
  const startedAt = new Date(now()).toISOString()
  const recall = { inject: 0, none: 0, error: 0, items: 0, skip: {}, errorBy: {}, lastInjectAt: null }
  const capture = { exchanges: 0, written: 0, fail: 0, skipped: {}, lastWrittenAt: null }
  const mirror = { pushed: 0, lastPushedAt: null }
  const stamp = () => new Date(now()).toISOString()
  const bump = (obj, key) => {
    const k = String(key || 'unknown').slice(0, 32)
    obj[k] = (obj[k] || 0) + 1
  }

  return {
    /**
     * 吃 recallForTask 的返回 {reason, items}：
     * ok 且 items>0 = 真注入；ok 零条 / no-hits / all-deduped = 查了没可用的；
     * fetch:* / error / timeout = 异常（errorBy 按原因分桶）；其余 reason（gate/group/not-sandbox/empty-query）= 没查，归 skip。
     */
    recall(r) {
      const reason = String(r?.reason || 'none')
      const items = Number(r?.items || 0)
      if (reason === 'ok' && items > 0) {
        recall.inject++
        recall.items += items
        recall.lastInjectAt = stamp()
      } else if (reason === 'ok' || reason === 'none' || reason === 'no-hits' || reason === 'all-deduped') {
        recall.none++
      } else if (reason.startsWith('fetch:') || reason === 'error' || reason === 'timeout') {
        recall.error++
        bump(recall.errorBy, reason)
      } else {
        bump(recall.skip, reason)
      }
    },
    /** 吃 captureExchange 的返回 {written, skipped}。 */
    capture(result) {
      capture.exchanges++
      if (Number(result?.written) > 0) {
        capture.written += Number(result.written)
        capture.lastWrittenAt = stamp()
      } else {
        bump(capture.skipped, result?.skipped || 'none')
      }
    },
    captureFail() {
      capture.exchanges++
      capture.fail++
    },
    mirrorPushed() {
      mirror.pushed++
      mirror.lastPushedAt = stamp()
    },
    /** 深拷贝快照；extra 原样并入（bridge 用它挂 conflict 计数与 mirror 告警摘要）。 */
    snapshot(extra = {}) {
      return {
        startedAt,
        recall: { ...recall, skip: { ...recall.skip }, errorBy: { ...recall.errorBy } },
        capture: { ...capture, skipped: { ...capture.skipped } },
        mirror: { ...mirror },
        ...extra,
      }
    },
  }
}
