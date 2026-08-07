// 公告发布管道（P1，2026-08-07）。
//
// 从 ops/announce-release.mjs 里原样拆出来的一棒：**只管「把一条公告交给控制面」**，
// 完全不管「什么事件触发了它」。拆的原因是接下来有两个新触发器要共用它——
// 事故恢复通报（H-0080）和新手引导（H-0049）——而原来这段逻辑焊死在
// 「读 healthz 契约版本 → 查清单文件」的流程里，不拆就得抄两遍。
//
// 受众模型**刻意不动**：控制面的 matchesAudience 本来就是在 pending() 时
// 对实时用户表求值的，新触发器只要自己算出 uid 列表、用现有的 audience.uids
// 静态过滤发布即可。对事故通报这甚至是更正确的语义——它的受众由**过去发生的事**
// 定义，本就该在发布时刻冻结，而不是发卡时再按当前状态算。
//
// 两条不变量，都有测试钉着：
//   ① 错误信息绝不回显响应体或 token（控制面错误对象可能把请求头原样带回来）
//   ② publishAll 中途失败立即停——半截广播比不广播更糟

const PUBLISH_PATH = '/internal/release-announcements/publish'
const DEFAULT_TIMEOUT_MS = 15_000
const MIN_TOKEN_LENGTH = 32

function briefly(value, max = 200) {
  return String(value ?? '').slice(0, max)
}

export function createAnnouncementPublisher({
  baseUrl,
  token,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  dryRun = false,
} = {}) {
  const base = String(baseUrl || '').replace(/\/+$/, '')
  if (!base) throw new Error('announcement publisher: baseUrl is required')
  const auth = String(token || '')
  if (auth.length < MIN_TOKEN_LENGTH) {
    throw new Error(`announcement publisher: token is missing or too short (<${MIN_TOKEN_LENGTH})`)
  }

  async function publish(payload) {
    const id = String(payload?.announcementId || '(no id)')
    if (dryRun) return { announcementId: id, dryRun: true, created: false }

    let response
    try {
      response = await fetchImpl(`${base}${PUBLISH_PATH}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      // 传输层失败：连响应都没有，只能报原因；仍要带上 id，否则批量发布时不知道断在哪条
      throw new Error(`publish ${id} failed: ${briefly(error?.message || error, 120)}`)
    }

    let body = null
    let parsed = true
    try {
      body = await response.json()
    } catch {
      parsed = false
    }

    if (!response.ok || !parsed || !body?.ok) {
      // 只取 error 字段这一个白名单键，绝不整体 dump body——
      // 黑名单过滤挡不住未来新增的字段（见 [[feedback_privacy_dump_third_party_error]] 同型）
      const reason = parsed ? briefly(body?.error) : 'response was not JSON'
      throw new Error(`publish ${id} failed: ${reason || `HTTP ${response.status}`}`)
    }
    return { announcementId: id, created: Boolean(body.created) }
  }

  // 串行。并发发布同一批公告没有收益（控制面按 id 幂等），
  // 却会让「第几条断的」变得不确定，事故通报场景下尤其不该这样。
  async function publishAll(payloads) {
    const results = []
    for (const payload of payloads || []) {
      results.push(await publish(payload))
    }
    return results
  }

  return { publish, publishAll, baseUrl: base, dryRun: Boolean(dryRun) }
}
