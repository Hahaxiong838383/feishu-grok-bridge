import crypto from 'node:crypto'

import { createCompanyAgentCoreClient } from '../lib/company-agent-core-client.mjs'
import { createCompanyFeishuDirectory } from '../lib/company-feishu-directory.mjs'

const directory = createCompanyFeishuDirectory({
  appId: process.env.FEISHU_APP_ID,
  appSecret: process.env.FEISHU_APP_SECRET,
})
const client = createCompanyAgentCoreClient({
  baseUrl: process.env.H_AGENT_CORE_URL,
  secret: process.env.H_AGENT_CORE_SECRET,
  timeoutMs: Number(process.env.H_AGENT_CORE_TIMEOUT_MS || 30_000),
})

const discovered = await directory.listPeople({
  maxDepartments: Number(process.env.H_DIRECTORY_MAX_DEPARTMENTS || 1000),
  maxPeople: Number(process.env.H_DIRECTORY_MAX_PEOPLE || 1000),
})
const requestId = `directory-sync-${crypto.randomUUID()}`
const result = await client.syncDirectory({
  tenantId: process.env.FUTURUS_TENANT_ID,
  personId: 'company-directory-sync',
  requestId,
  idempotencyKey: requestId,
  people: discovered.people,
})

console.log(JSON.stringify({
  ok: true,
  status: result.status,
  scopeDepartmentCount: discovered.scopeDepartmentCount,
  departmentCount: discovered.departmentCount,
  discoveredPeople: discovered.people.length,
  syncedPeople: result.syncedPeople,
  createdPeople: result.createdPeople,
  updatedPeople: result.updatedPeople,
}))
