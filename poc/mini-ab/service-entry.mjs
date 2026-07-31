#!/usr/bin/env node
import { buildConfig, ensureRuntime } from './lib/config.mjs'
import { listen, closeServer } from './lib/http.mjs'
import { loadPrivateKey, loadPublicKey } from './lib/token.mjs'
import {
  createPolicyService,
  createAuditService,
  createFakeToolsService,
  createGatewayService,
  createRouterService,
  createMetricsService,
} from './lib/services.mjs'

const name = String(process.env.H_AB_SERVICE || process.argv[2] || '').trim()
const config = await ensureRuntime(buildConfig())
const log = (...args) => process.stderr.write(`${new Date().toISOString()} ${args.map(String).join(' ')}\n`)
const identityPrivateKey = await loadPrivateKey(config.keys.identity.privateFile)
const identityPublicKey = await loadPublicKey(config.keys.identity.publicFile)
const policyPrivateKey = await loadPrivateKey(config.keys.policy.privateFile)
const policyPublicKey = await loadPublicKey(config.keys.policy.publicFile)
const gatewayPrivateKey = await loadPrivateKey(config.keys.gateway.privateFile)
const gatewayPublicKey = await loadPublicKey(config.keys.gateway.publicFile)

let service
if (name === 'policy') service = createPolicyService({ identityPublicKey, policyPrivateKey, log })
else if (name === 'audit') service = createAuditService({ gatewayPublicKey, file: config.files.auditDb, log })
else if (name === 'tools') service = createFakeToolsService({ gatewayPublicKey, file: config.files.fakeToolState, log })
else if (name === 'gateway') {
  service = createGatewayService({
    identityPublicKey,
    policyPublicKey,
    gatewayPrivateKey,
    toolsUrl: config.urls.tools,
    auditUrl: config.urls.audit,
    log,
  })
} else if (name === 'router') {
  service = createRouterService({
    identityPrivateKey,
    policyUrl: config.urls.policy,
    gatewayUrl: config.urls.gateway,
    canaryPercent: Number(process.env.H_AB_CANARY_PERCENT) || 0,
    log,
  })
} else if (name === 'metrics') {
  service = createMetricsService({
    serviceUrls: {
      router: config.urls.router,
      policy: config.urls.policy,
      gateway: config.urls.gateway,
      audit: config.urls.audit,
      tools: config.urls.tools,
    },
    log,
  })
} else {
  throw new Error(`unknown H_AB_SERVICE ${name}`)
}

if (service.ready) await service.ready
const url = await listen(service.server, { host: config.host, port: config.ports[name] })
process.stdout.write(`${JSON.stringify({ ok: true, service: name, url, pid: process.pid })}\n`)

async function shutdown(signal) {
  log(name, 'shutdown', signal)
  await closeServer(service.server)
  await service.close?.()
  process.exit(0)
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
