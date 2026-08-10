import assert from 'node:assert/strict'
import test from 'node:test'

import {
  COMPANY_WHITEBOX_EDGES,
  COMPANY_WHITEBOX_OVERVIEW_LAYOUT,
  COMPANY_WHITEBOX_OVERVIEW_ROUTES,
  companyOntologyWhiteboxRegistry,
  companyOntologyWhiteboxScript,
} from '../lib/company-ontology-whitebox.mjs'

function pointIsOnBoundary([x, y], box) {
  const withinX = x >= box.x && x <= box.x + box.w
  const withinY = y >= box.y && y <= box.y + box.h
  return (withinX && (y === box.y || y === box.y + box.h))
    || (withinY && (x === box.x || x === box.x + box.w))
}

function segmentIntersectsBox([startX, startY], [endX, endY], box, margin = 4) {
  const left = box.x - margin
  const right = box.x + box.w + margin
  const top = box.y - margin
  const bottom = box.y + box.h + margin
  if (startX === endX) {
    return startX > left && startX < right
      && Math.max(Math.min(startY, endY), top) < Math.min(Math.max(startY, endY), bottom)
  }
  if (startY === endY) {
    return startY > top && startY < bottom
      && Math.max(Math.min(startX, endX), left) < Math.min(Math.max(startX, endX), right)
  }
  return true
}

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

test('overview routes use card-edge ports and avoid every unrelated card', () => {
  const semanticEdges = new Set(COMPANY_WHITEBOX_EDGES.map(([from, to]) => `${from}:${to}`))
  const routedEdges = new Set(COMPANY_WHITEBOX_OVERVIEW_ROUTES.map(({ from, to }) => `${from}:${to}`))
  assert.deepEqual(routedEdges, semanticEdges)

  for (const edge of COMPANY_WHITEBOX_OVERVIEW_ROUTES) {
    const source = COMPANY_WHITEBOX_OVERVIEW_LAYOUT[edge.from]
    const target = COMPANY_WHITEBOX_OVERVIEW_LAYOUT[edge.to]
    assert.ok(source, `missing source layout for ${edge.from}`)
    assert.ok(target, `missing target layout for ${edge.to}`)
    assert.ok(pointIsOnBoundary(edge.points[0], source), `${edge.from}:${edge.to} source port is not on card boundary`)
    assert.ok(pointIsOnBoundary(edge.points.at(-1), target), `${edge.from}:${edge.to} target port is not on card boundary`)

    for (let index = 1; index < edge.points.length; index += 1) {
      const start = edge.points[index - 1]
      const end = edge.points[index]
      assert.ok(start[0] === end[0] || start[1] === end[1], `${edge.from}:${edge.to} contains a diagonal segment`)
      for (const [nodeId, box] of Object.entries(COMPANY_WHITEBOX_OVERVIEW_LAYOUT)) {
        if (nodeId === edge.from || nodeId === edge.to) continue
        assert.equal(
          segmentIntersectsBox(start, end, box),
          false,
          `${edge.from}:${edge.to} crosses ${nodeId}`,
        )
      }
    }
  }
})

test('overview cards retain a readable safety gap', () => {
  const cards = Object.entries(COMPANY_WHITEBOX_OVERVIEW_LAYOUT)
  for (let leftIndex = 0; leftIndex < cards.length; leftIndex += 1) {
    const [leftId, left] = cards[leftIndex]
    for (let rightIndex = leftIndex + 1; rightIndex < cards.length; rightIndex += 1) {
      const [rightId, right] = cards[rightIndex]
      const horizontalGap = Math.max(left.x, right.x) - Math.min(left.x + left.w, right.x + right.w)
      const verticalGap = Math.max(left.y, right.y) - Math.min(left.y + left.h, right.y + right.h)
      assert.ok(horizontalGap >= 12 || verticalGap >= 12, `${leftId} and ${rightId} are too close`)
    }
  }
})

test('overview routes do not reuse the same visible corridor', () => {
  const segments = COMPANY_WHITEBOX_OVERVIEW_ROUTES.flatMap((edge) => edge.points.slice(1).map((end, index) => {
    const start = edge.points[index]
    const vertical = start[0] === end[0]
    return {
      edge: `${edge.from}:${edge.to}`,
      orientation: vertical ? 'vertical' : 'horizontal',
      fixed: vertical ? start[0] : start[1],
      start: vertical ? Math.min(start[1], end[1]) : Math.min(start[0], end[0]),
      end: vertical ? Math.max(start[1], end[1]) : Math.max(start[0], end[0]),
    }
  }))
  for (let leftIndex = 0; leftIndex < segments.length; leftIndex += 1) {
    const left = segments[leftIndex]
    for (let rightIndex = leftIndex + 1; rightIndex < segments.length; rightIndex += 1) {
      const right = segments[rightIndex]
      if (left.edge === right.edge || left.orientation !== right.orientation || left.fixed !== right.fixed) continue
      const overlap = Math.min(left.end, right.end) - Math.max(left.start, right.start)
      assert.ok(overlap <= 2, `${left.edge} and ${right.edge} share ${overlap}px of one corridor`)
    }
  }
})

test('overview routes keep parallel lanes visually separated', () => {
  const segments = COMPANY_WHITEBOX_OVERVIEW_ROUTES.flatMap((edge) => edge.points.slice(1).map((end, index) => {
    const start = edge.points[index]
    const vertical = start[0] === end[0]
    return {
      edge: `${edge.from}:${edge.to}`,
      orientation: vertical ? 'vertical' : 'horizontal',
      fixed: vertical ? start[0] : start[1],
      start: vertical ? Math.min(start[1], end[1]) : Math.min(start[0], end[0]),
      end: vertical ? Math.max(start[1], end[1]) : Math.max(start[0], end[0]),
    }
  }))
  for (let leftIndex = 0; leftIndex < segments.length; leftIndex += 1) {
    const left = segments[leftIndex]
    for (let rightIndex = leftIndex + 1; rightIndex < segments.length; rightIndex += 1) {
      const right = segments[rightIndex]
      if (left.edge === right.edge || left.orientation !== right.orientation) continue
      const overlap = Math.min(left.end, right.end) - Math.max(left.start, right.start)
      if (overlap <= 24) continue
      assert.ok(
        Math.abs(left.fixed - right.fixed) >= 12,
        `${left.edge} and ${right.edge} run only ${Math.abs(left.fixed - right.fixed)}px apart for ${overlap}px`,
      )
    }
  }
})

test('overview renders all halos below all colored lines so crossings stay visible', () => {
  const script = companyOntologyWhiteboxScript()
  assert.match(script, /function wbInstallEdgeHalos\(root\)/)
  assert.match(script, /svg\.insertBefore\(halos,defs\?defs\.nextSibling:svg\.firstChild\)/)
  assert.match(script, /function wbBindNodes\(root\)\{wbInstallEdgeHalos\(root\)/)
  assert.doesNotMatch(script, /class="wb-edge-group"[^\n]+class="wb-edge-halo"/)
  assert.match(script, /\.wb-edge-group,\.wb-edge-halo/)
})
