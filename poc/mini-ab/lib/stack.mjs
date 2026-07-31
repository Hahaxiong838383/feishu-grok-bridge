import fs from 'node:fs/promises'
import { buildConfig, ensureRuntime } from './config.mjs'
import { listen, closeServer } from './http.mjs'
import { loadPrivateKey, loadPublicKey } from './token.mjs'
import {
  createPolicyService,
  createAuditService,
  createFakeToolsService,
  createGatewayService,
  createRouterService,
  createMetricsService,
} from './services.mjs'

export async function startMiniAbStack({ runtimeRoot, ports = {}, log = () => {} } = {}) {
  const config = await ensureRuntime(buildConfig({ runtimeRoot, ports }))
  const identityPrivateKey = await loadPrivateKey(config.keys.identity.privateFile)
  const identityPublicKey = await loadPublicKey(config.keys.identity.publicFile)
  const policyPrivateKey = await loadPrivateKey(config.keys.policy.privateFile)
  const policyPublicKey = await loadPublicKey(config.keys.policy.publicFile)
  const gatewayPrivateKey = await loadPrivateKey(config.keys.gateway.privateFile)
  const gatewayPublicKey = await loadPublicKey(config.keys.gateway.publicFile)
  const started = []

  async function start(name, service, port = 0) {
    if (service.ready) await service.ready
    const url = await listen(service.server, { host: config.host, port })
    started.push({ name, service, url })
    return url
  }

  const auditService = createAuditService({ gatewayPublicKey, file: config.files.auditDb, log })
  const auditUrl = await start('audit', auditService, ports.audit || 0)
  const toolsService = createFakeToolsService({ gatewayPublicKey, file: config.files.fakeToolState, log })
  const toolsUrl = await start('tools', toolsService, ports.tools || 0)
  const policyService = createPolicyService({ identityPublicKey, policyPrivateKey, log })
  const policyUrl = await start('policy', policyService, ports.policy || 0)
  const gatewayService = createGatewayService({
    identityPublicKey,
    policyPublicKey,
    gatewayPrivateKey,
    toolsUrl,
    auditUrl,
    log,
  })
  const gatewayUrl = await start('gateway', gatewayService, ports.gateway || 0)
  const routerService = createRouterService({ identityPrivateKey, policyUrl, gatewayUrl, log })
  const routerUrl = await start('router', routerService, ports.router || 0)
  const metricsService = createMetricsService({
    serviceUrls: { router: routerUrl, policy: policyUrl, gateway: gatewayUrl, audit: auditUrl, tools: toolsUrl },
    log,
  })
  const metricsUrl = await start('metrics', metricsService, ports.metrics || 0)

  async function close() {
    for (const item of [...started].reverse()) await closeServer(item.service.server)
    for (const item of [...started].reverse()) await item.service.close?.()
  }

  return {
    config,
    urls: { router: routerUrl, policy: policyUrl, gateway: gatewayUrl, audit: auditUrl, tools: toolsUrl, metrics: metricsUrl },
    close,
    async cleanup() {
      await close()
      await fs.rm(config.runtimeRoot, { recursive: true, force: true })
    },
  }
}
