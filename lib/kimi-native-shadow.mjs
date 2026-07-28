import crypto from 'node:crypto'

function ratioSample(taskId, rate) {
  const digest = crypto.createHash('sha256').update(String(taskId || '')).digest()
  return digest.readUInt32BE(0) / 0xffffffff < rate
}

function tokenize(text) {
  return new Set(String(text || '').toLowerCase().match(/[\p{L}\p{N}_-]+/gu) || [])
}

function lexicalSimilarity(left, right) {
  const a = tokenize(left)
  const b = tokenize(right)
  if (!a.size && !b.size) return 1
  let intersection = 0
  for (const token of a) if (b.has(token)) intersection += 1
  return intersection / Math.max(1, a.size + b.size - intersection)
}

export function createNativeKimiShadow({
  enabled = process.env.H_KIMI_NATIVE_SHADOW === '1',
  apiKey = process.env.H_KIMI_SHADOW_API_KEY || '',
  baseUrl = process.env.H_KIMI_SHADOW_BASE_URL || 'https://api.moonshot.cn/v1',
  model = process.env.H_KIMI_SHADOW_MODEL || 'kimi-k2.6',
  sampleRate = Number(process.env.H_KIMI_SHADOW_SAMPLE_RATE || 0.05),
  timeoutMs = Number(process.env.H_KIMI_SHADOW_TIMEOUT_MS || 120_000),
  fetchImpl = globalThis.fetch,
  eventStore = null,
  log = () => {},
} = {}) {
  const metrics = { attempted: 0, succeeded: 0, failed: 0, skipped: 0, totalDurationMs: 0 }
  const safeRate = Math.min(1, Math.max(0, Number(sampleRate) || 0))

  async function run({ scope, taskId, prompt, sourceEngine, primaryText = '', primaryDurationMs = 0 } = {}) {
    if (!enabled || !apiKey || typeof fetchImpl !== 'function' || sourceEngine !== 'kimi') {
      metrics.skipped += 1
      return { skipped: true, reason: !enabled ? 'disabled' : sourceEngine !== 'kimi' ? 'engine' : 'unconfigured' }
    }
    if (!ratioSample(taskId, safeRate)) {
      metrics.skipped += 1
      return { skipped: true, reason: 'sample' }
    }
    const durableScope = String(scope || 'shadow')
    const eventId = `kimi-shadow:${String(taskId || crypto.randomUUID()).slice(0, 128)}`
    if (eventStore?.read('kimi-shadow', durableScope).some((event) => event.eventId === eventId)) {
      metrics.skipped += 1
      return { skipped: true, reason: 'duplicate' }
    }
    metrics.attempted += 1
    const startedAt = Date.now()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetchImpl(`${String(baseUrl).replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: String(prompt || '').slice(0, 24000) }],
          stream: false,
        }),
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(`native kimi shadow http ${response.status}`)
      const data = await response.json()
      const shadowText = String(data?.choices?.[0]?.message?.content || '')
      const durationMs = Date.now() - startedAt
      metrics.succeeded += 1
      metrics.totalDurationMs += durationMs
      const result = {
        skipped: false,
        ok: true,
        model: String(data?.model || model).slice(0, 80),
        durationMs,
        primaryDurationMs: Math.max(0, Number(primaryDurationMs) || 0),
        outputChars: shadowText.length,
        lexicalSimilarity: Number(lexicalSimilarity(primaryText, shadowText).toFixed(4)),
        usage: {
          promptTokens: Number(data?.usage?.prompt_tokens || 0),
          completionTokens: Number(data?.usage?.completion_tokens || 0),
          totalTokens: Number(data?.usage?.total_tokens || 0),
        },
      }
      eventStore?.append('kimi-shadow', durableScope, { eventId, type: 'shadow_completed', ...result })
      return result
    } catch (err) {
      metrics.failed += 1
      const result = {
        skipped: false,
        ok: false,
        durationMs: Date.now() - startedAt,
        errorCode: String(err?.name === 'AbortError' ? 'timeout' : err?.code || 'request_failed').slice(0, 80),
      }
      eventStore?.append('kimi-shadow', durableScope, { eventId, type: 'shadow_failed', ...result })
      log('native kimi shadow failed', result.errorCode)
      return result
    } finally {
      clearTimeout(timer)
    }
  }

  function snapshot() {
    return {
      enabled: Boolean(enabled && apiKey),
      model,
      sampleRate: safeRate,
      ...metrics,
      averageDurationMs: metrics.succeeded ? Math.round(metrics.totalDurationMs / metrics.succeeded) : 0,
    }
  }

  return { run, snapshot }
}
