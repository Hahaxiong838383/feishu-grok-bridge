import { createJsonServer, getJson } from './http.mjs'
import { createPolicyEngine } from './policy-engine.mjs'
import { createActionGateway } from './action-gateway.mjs'
import { createFakeToolStore } from './fake-tool-store.mjs'
import { createMiniAbAuditStore } from './audit-store.mjs'
import { createRouterCore } from './router-core.mjs'
import { createCellManager } from './cell-manager.mjs'
import { assignVariant } from './experiment-router.mjs'
import { verifyToken, TokenValidationError } from './token.mjs'

function health(name, extra = {}) {
  return { ok: true, service: name, ts: new Date().toISOString(), ...extra }
}

export function createPolicyService({ identityPublicKey, policyPrivateKey, log = () => {} } = {}) {
  const engine = createPolicyEngine({ identityPublicKey, policyPrivateKey })
  const server = createJsonServer({
    name: 'h-ab-policy',
    log,
    routes: {
      'GET /healthz': async () => health('h-ab-policy'),
      'POST /v1/plan/evaluate': async ({ body }) => engine.evaluate(body),
    },
  })
  return { server, snapshot: () => health('h-ab-policy') }
}

export function createAuditService({ gatewayPublicKey, file, log = () => {} } = {}) {
  let store
  const ready = createMiniAbAuditStore({ file, log }).then((value) => { store = value; return value })
  const server = createJsonServer({
    name: 'h-ab-audit',
    log,
    routes: {
      'GET /healthz': async () => health('h-ab-audit', { store: store?.snapshot() || { enabled: false } }),
      'POST /v1/audit': async ({ body }) => {
        await ready
        let claims
        try {
          claims = verifyToken(body.auditToken, {
            publicKey: gatewayPublicKey,
            audience: 'h-ab-audit',
            issuer: 'h-ab-gateway',
            type: 'H-AUDIT-GRANT',
          }).payload
        } catch (error) {
          if (error instanceof TokenValidationError) {
            return { statusCode: 401, body: { ok: false, code: error.code, error: error.message } }
          }
          throw error
        }
        const record = store.append(claims, body.event)
        return { ok: true, eventId: record.eventId, seq: record.seq }
      },
    },
  })
  return {
    server,
    ready,
    close: async () => { await ready; store.close() },
    snapshot: () => store?.snapshot() || { enabled: false },
  }
}

export function createFakeToolsService({ gatewayPublicKey, file, log = () => {} } = {}) {
  const store = createFakeToolStore({ file })
  const consumed = new Set()
  const server = createJsonServer({
    name: 'h-ab-fake-tools',
    log,
    routes: {
      'GET /healthz': async () => health('h-ab-fake-tools', { store: await store.snapshot() }),
      'POST /v1/execute': async ({ body }) => {
        let claims
        try {
          claims = verifyToken(body.toolGrant, {
            publicKey: gatewayPublicKey,
            audience: 'h-ab-fake-tools',
            issuer: 'h-ab-gateway',
            type: 'H-TOOL-GRANT',
          }).payload
        } catch (error) {
          if (error instanceof TokenValidationError) {
            return { statusCode: 401, body: { ok: false, code: error.code, error: error.message } }
          }
          throw error
        }
        const intent = body.intent || {}
        if (consumed.has(claims.jti)) {
          return { statusCode: 409, body: { ok: false, code: 'tool_grant_replay', error: 'tool grant replayed' } }
        }
        if (claims.actionId !== intent.actionId || claims.tool !== intent.tool || claims.action !== intent.action) {
          return { statusCode: 403, body: { ok: false, code: 'tool_grant_mismatch', error: 'tool grant does not match intent' } }
        }
        consumed.add(claims.jti)
        return store.execute(claims, intent)
      },
    },
  })
  return { server, snapshot: store.snapshot }
}

export function createGatewayService({
  identityPublicKey,
  policyPublicKey,
  gatewayPrivateKey,
  toolsUrl,
  auditUrl,
  log = () => {},
} = {}) {
  const gateway = createActionGateway({
    identityPublicKey,
    policyPublicKey,
    gatewayPrivateKey,
    toolsUrl,
    auditUrl,
  })
  const server = createJsonServer({
    name: 'h-ab-gateway',
    log,
    routes: {
      'GET /healthz': async () => health('h-ab-gateway', gateway.snapshot()),
      'POST /v1/actions/execute': async ({ body }) => gateway.execute(body),
    },
  })
  return { server, snapshot: gateway.snapshot }
}

export function createRouterService({
  identityPrivateKey,
  policyUrl,
  gatewayUrl,
  canaryPercent = 0,
  log = () => {},
} = {}) {
  const cellManager = createCellManager()
  const router = createRouterCore({ identityPrivateKey, policyUrl, gatewayUrl, cellManager })
  const server = createJsonServer({
    name: 'h-ab-router',
    log,
    routes: {
      'GET /healthz': async () => health('h-ab-router', { cells: cellManager.snapshot(), canaryPercent }),
      'POST /v1/assign': async ({ body }) => ({
        ok: true,
        variant: assignVariant({
          sessionId: body.sessionId,
          canaryPercent: body.canaryPercent ?? canaryPercent,
          forceVariant: body.forceVariant,
        }),
      }),
      'POST /v1/execute': async ({ body }) => router.execute(body),
    },
  })
  return { server, snapshot: () => ({ cells: cellManager.snapshot(), canaryPercent }) }
}

export function createMetricsService({ serviceUrls, log = () => {} } = {}) {
  const server = createJsonServer({
    name: 'h-ab-metrics',
    log,
    routes: {
      'GET /healthz': async () => {
        const services = {}
        await Promise.all(Object.entries(serviceUrls).map(async ([name, url]) => {
          try {
            services[name] = await getJson(`${url}/healthz`)
          } catch (error) {
            services[name] = { ok: false, error: String(error?.message || error).slice(0, 160) }
          }
        }))
        return health('h-ab-metrics', {
          allHealthy: Object.values(services).every((item) => item.ok),
          services,
        })
      },
    },
  })
  return { server }
}
