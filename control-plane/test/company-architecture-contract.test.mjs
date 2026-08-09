import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ARCHITECTURE_CONTRACT_TYPES,
  ARCHITECTURE_VIEW_MODES,
  COMPANY_ARCHITECTURE_CONTRACT_VERSION,
  validateCompanyArchitectureModel,
} from '../lib/company-architecture-contract.mjs'
import { companyOntologyWhiteboxRegistry } from '../lib/company-ontology-whitebox.mjs'

test('3D-ready contract exposes the unified DTOs and view-mode fallback', () => {
  assert.equal(COMPANY_ARCHITECTURE_CONTRACT_VERSION, '1.0.0')
  assert.deepEqual(ARCHITECTURE_VIEW_MODES.map((item) => item.id), ['overview-2d', 'diagnostic-2.5d', 'topology-3d'])
  assert.equal(ARCHITECTURE_VIEW_MODES.at(-1).availability, 'contract_only')
  assert.equal(ARCHITECTURE_VIEW_MODES.at(-1).fallback, 'diagnostic-2.5d')
  for (const typeName of ['ArchitectureNode', 'ArchitectureEdge', 'ArchitectureLayer', 'ArchitectureGroup', 'ArchitectureFocus', 'ArchitectureSelection', 'ArchitectureCameraState', 'ArchitectureFilter', 'ArchitectureTrace', 'ArchitectureViewMode']) {
    assert.ok(Array.isArray(ARCHITECTURE_CONTRACT_TYPES[typeName]), `missing ${typeName}`)
  }
})

test('whitebox registry is a valid 3D-ready architecture model', () => {
  const registry = companyOntologyWhiteboxRegistry()
  assert.deepEqual(validateCompanyArchitectureModel(registry), { ok: true, errors: [] })
  assert.ok(registry.nodes.some((node) => node.id === 'domain-connector' && node.runtimeComponent === 'domain'))
  assert.ok(registry.nodes.some((node) => node.id === 'architecture-contract' && node.buildState === 'accepted'))
  assert.ok(registry.nodes.some((node) => node.id === 'capability-governance' && node.runtimeComponent === 'capabilityGovernance' && node.buildState === 'planned'))
  assert.equal(registry.cameraState.preset, 'front')
  assert.equal('camera' in registry, false)
  for (const node of registry.nodes) {
    const layer = registry.layers.find((item) => item.id === node.layerId)
    assert.ok(layer, `node ${node.id} must reference an ArchitectureLayer`)
    assert.equal(node.zDepth, layer.zDepth)
  }
})

test('architecture validator rejects incompatible future renderers and dangling references', () => {
  const registry = structuredClone(companyOntologyWhiteboxRegistry())
  registry.viewModes.find((mode) => mode.id === 'topology-3d').availability = 'active'
  registry.nodes[0].layerId = 'missing-layer'
  registry.groups[0].nodeIds.push('missing-node')
  delete registry.cameraState.layerSpacing
  const result = validateCompanyArchitectureModel(registry)
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((error) => error === 'view mode contract mismatch: topology-3d'))
  assert.ok(result.errors.some((error) => error.includes('references unknown layer')))
  assert.ok(result.errors.some((error) => error.includes('references unknown id: missing-node')))
  assert.ok(result.errors.some((error) => error === 'cameraState missing layerSpacing'))
})
