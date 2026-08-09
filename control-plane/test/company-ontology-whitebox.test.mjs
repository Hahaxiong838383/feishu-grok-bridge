import assert from 'node:assert/strict'
import test from 'node:test'

import {
  COMPANY_WHITEBOX_EDGES,
  companyOntologyWhiteboxRegistry,
  companyOntologyWhiteboxScript,
} from '../lib/company-ontology-whitebox.mjs'

test('capability governance is visible but remains contract-only', () => {
  const registry = companyOntologyWhiteboxRegistry()
  const capability = registry.nodes.find((node) => node.id === 'capability-governance')
  assert.ok(capability)
  assert.equal(capability.buildState, 'planned')
  assert.equal(capability.verificationState, 'contract_only')
  assert.equal(capability.ontologyObjectType, 'system.capability.CapabilityDefinition')
  assert.ok(COMPANY_WHITEBOX_EDGES.some(([from, to]) => from === 'capability-governance' && to === 'architecture-contract'))
})

test('whitebox client exposes capability governance search, planned status and click target', () => {
  const script = companyOntologyWhiteboxScript()
  assert.match(script, /capability-governance/)
  assert.match(script, /契约就绪，待部署/)
  assert.match(script, /核心能力遮蔽/)
  assert.match(script, /data-wb-node="'\+wbEsc\(id\)\+'"/)
})
