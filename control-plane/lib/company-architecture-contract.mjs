export const COMPANY_ARCHITECTURE_CONTRACT_VERSION = '1.0.0'

export const ARCHITECTURE_VIEW_MODES = Object.freeze([
  Object.freeze({ id: 'overview-2d', label: '总体架构', renderer: 'dom-2d', availability: 'active', fallback: null }),
  Object.freeze({ id: 'diagnostic-2.5d', label: '2.5D 纵深诊断', renderer: 'dom-2.5d', availability: 'active', fallback: 'overview-2d' }),
  Object.freeze({ id: 'topology-3d', label: '真 3D 拓扑', renderer: 'webgl-3d', availability: 'contract_only', fallback: 'diagnostic-2.5d' }),
])

export const ARCHITECTURE_CAMERA_PRESETS = Object.freeze(['front', 'top', 'side', 'reset', 'follow-work-case'])

export const ARCHITECTURE_CONTRACT_TYPES = Object.freeze({
  ArchitectureNode: Object.freeze(['id', 'label', 'ontologyObjectType', 'runtimeComponent', 'layerId', 'zDepth', 'positionHint', 'status', 'buildState', 'authorityVisibility', 'incomingRelationIds', 'outgoingRelationIds', 'workCaseStage', 'verificationState', 'focusState', 'cameraPreset', 'dataVersion']),
  ArchitectureEdge: Object.freeze(['id', 'from', 'to', 'relationType', 'status', 'authorityVisibility', 'dataVersion']),
  ArchitectureLayer: Object.freeze(['id', 'label', 'zDepth', 'description', 'visibility']),
  ArchitectureGroup: Object.freeze(['id', 'label', 'nodeIds', 'collapsed']),
  ArchitectureFocus: Object.freeze(['nodeId', 'locked', 'policy']),
  ArchitectureSelection: Object.freeze(['nodeIds', 'primaryNodeId']),
  ArchitectureCameraState: Object.freeze(['preset', 'position', 'target', 'zoom', 'layerSpacing']),
  ArchitectureFilter: Object.freeze(['layerIds', 'statuses', 'authorityVisibility', 'query', 'showAdjacentLayers']),
  ArchitectureTrace: Object.freeze(['workCaseId', 'activeStage', 'stageNodeIds', 'updatedAt']),
  ArchitectureViewMode: Object.freeze(['id', 'renderer', 'availability', 'fallback']),
})

function requireFields(value, fields, label, errors) {
  for (const field of fields) {
    if (!(field in (value || {}))) errors.push(`${label} missing ${field}`)
  }
}

function referencesOnly(values, allowed, label, errors) {
  for (const value of Array.isArray(values) ? values : []) {
    if (!allowed.has(value)) errors.push(`${label} references unknown id: ${value}`)
  }
}

export function validateCompanyArchitectureModel(model) {
  const errors = []
  if (model?.contractVersion !== COMPANY_ARCHITECTURE_CONTRACT_VERSION) errors.push('contractVersion mismatch')
  const layers = Array.isArray(model?.layers) ? model.layers : []
  const layerIds = new Set()
  const layerDepths = new Set()
  for (const layer of layers) {
    requireFields(layer, ARCHITECTURE_CONTRACT_TYPES.ArchitectureLayer, `layer ${layer?.id || '?'}`, errors)
    if (!layer?.id || layerIds.has(layer.id)) errors.push(`invalid or duplicate layer: ${layer?.id || ''}`)
    if (layerDepths.has(layer?.zDepth)) errors.push(`duplicate layer depth: ${layer?.zDepth}`)
    layerIds.add(layer?.id)
    layerDepths.add(layer?.zDepth)
  }
  for (const depth of [0, 1, 2, 3, 4]) if (!layerDepths.has(depth)) errors.push(`missing layer depth: ${depth}`)

  const viewModes = Array.isArray(model?.viewModes) ? model.viewModes : []
  const modeIds = new Set()
  for (const mode of viewModes) {
    requireFields(mode, ARCHITECTURE_CONTRACT_TYPES.ArchitectureViewMode, `view mode ${mode?.id || '?'}`, errors)
    if (!mode?.id || modeIds.has(mode.id)) errors.push(`invalid or duplicate view mode: ${mode?.id || ''}`)
    modeIds.add(mode?.id)
  }
  for (const required of ARCHITECTURE_VIEW_MODES) {
    const mode = viewModes.find((item) => item.id === required.id)
    if (!mode) errors.push(`missing view mode: ${required.id}`)
    else if (mode.renderer !== required.renderer || mode.availability !== required.availability || mode.fallback !== required.fallback) errors.push(`view mode contract mismatch: ${required.id}`)
  }

  const nodes = Array.isArray(model?.nodes) ? model.nodes : []
  const nodeIds = new Set()
  for (const node of nodes) {
    if (!node?.id || nodeIds.has(node.id)) errors.push(`invalid or duplicate node: ${node?.id || ''}`)
    nodeIds.add(node?.id)
    requireFields(node, ARCHITECTURE_CONTRACT_TYPES.ArchitectureNode, `node ${node?.id || '?'}`, errors)
    if (!layerIds.has(node?.layerId)) errors.push(`node ${node?.id || '?'} references unknown layer: ${node?.layerId || ''}`)
    const layer = layers.find((item) => item.id === node?.layerId)
    if (layer && layer.zDepth !== node.zDepth) errors.push(`node ${node.id} zDepth mismatches layer`)
    if (!ARCHITECTURE_CAMERA_PRESETS.includes(node?.cameraPreset)) errors.push(`node ${node?.id || '?'} has invalid camera preset`)
  }

  const edgeIds = new Set()
  for (const edge of Array.isArray(model?.edges) ? model.edges : []) {
    requireFields(edge, ARCHITECTURE_CONTRACT_TYPES.ArchitectureEdge, `edge ${edge?.id || '?'}`, errors)
    if (!edge?.id || edgeIds.has(edge.id)) errors.push(`invalid or duplicate edge: ${edge?.id || ''}`)
    edgeIds.add(edge?.id)
    if (!nodeIds.has(edge?.from) || !nodeIds.has(edge?.to)) errors.push(`dangling edge: ${edge?.id || ''}`)
  }
  for (const node of nodes) {
    referencesOnly(node?.incomingRelationIds, edgeIds, `node ${node?.id || '?'} incoming relations`, errors)
    referencesOnly(node?.outgoingRelationIds, edgeIds, `node ${node?.id || '?'} outgoing relations`, errors)
  }

  const groupIds = new Set()
  for (const group of Array.isArray(model?.groups) ? model.groups : []) {
    requireFields(group, ARCHITECTURE_CONTRACT_TYPES.ArchitectureGroup, `group ${group?.id || '?'}`, errors)
    if (!group?.id || groupIds.has(group.id)) errors.push(`invalid or duplicate group: ${group?.id || ''}`)
    groupIds.add(group?.id)
    referencesOnly(group?.nodeIds, nodeIds, `group ${group?.id || '?'}`, errors)
  }

  requireFields(model?.focus, ARCHITECTURE_CONTRACT_TYPES.ArchitectureFocus, 'focus', errors)
  requireFields(model?.selection, ARCHITECTURE_CONTRACT_TYPES.ArchitectureSelection, 'selection', errors)
  requireFields(model?.cameraState, ARCHITECTURE_CONTRACT_TYPES.ArchitectureCameraState, 'cameraState', errors)
  requireFields(model?.filter, ARCHITECTURE_CONTRACT_TYPES.ArchitectureFilter, 'filter', errors)
  requireFields(model?.trace, ARCHITECTURE_CONTRACT_TYPES.ArchitectureTrace, 'trace', errors)
  if (model?.focus?.nodeId && !nodeIds.has(model.focus.nodeId)) errors.push('focus references unknown node')
  referencesOnly(model?.selection?.nodeIds, nodeIds, 'selection', errors)
  if (model?.selection?.primaryNodeId && !nodeIds.has(model.selection.primaryNodeId)) errors.push('selection primary node is unknown')
  if (!ARCHITECTURE_CAMERA_PRESETS.includes(model?.cameraState?.preset)) errors.push('cameraState has invalid preset')
  referencesOnly(model?.filter?.layerIds, layerIds, 'filter layers', errors)
  referencesOnly(model?.trace?.stageNodeIds, nodeIds, 'trace', errors)
  return { ok: errors.length === 0, errors }
}
