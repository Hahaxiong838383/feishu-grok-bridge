function required(value, name) {
  const text = String(value || '').trim()
  if (!text) throw new Error(`${name} is required`)
  return text
}

export function createCompanyActionGatewayClient({ baseUrl, token, timeoutMs = 30_000, fetchImpl = fetch } = {}) {
  const url = new URL(required(baseUrl, 'baseUrl'))
  const controlToken = required(token, 'token')
  if (controlToken.length < 32) throw new Error('action gateway token must contain at least 32 characters')

  async function post(pathname, payload) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()
    try {
      const response = await fetchImpl(new URL(pathname, url), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-action-gateway-token': controlToken },
        body: JSON.stringify(payload),
        signal: controller.signal,
      })
      const result = await response.json()
      if (!response.ok) {
        const error = new Error(String(result?.message || result?.status || `action gateway HTTP ${response.status}`))
        error.status = response.status
        error.code = String(result?.status || 'ACTION_GATEWAY_REQUEST_FAILED')
        error.result = result
        throw error
      }
      return result
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    dryRun: (intentId) => post('/v1/actions/dry-run', { intentId }),
    approve: (intentId, actorPersonId) => post('/v1/actions/approve', { intentId, actorPersonId }),
    execute: (intentId) => post('/v1/actions/execute', { intentId }),
    rollback: (intentId, actorPersonId) => post('/v1/actions/rollback', { intentId, actorPersonId }),
    get: (intentId) => post('/v1/actions/get', { intentId }),
  }
}
