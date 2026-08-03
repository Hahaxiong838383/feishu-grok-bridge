const DEFAULT_HEIGHT = 118
const SITE_HEIGHT = 118
const COMPACT_HEIGHT = 90

const SIDE_VECTOR = Object.freeze({
  left: [-1, 0],
  right: [1, 0],
  top: [0, -1],
  bottom: [0, 1],
})

function heightOf(node = {}) {
  if (Number(node.h) > 0) return Number(node.h)
  if (node.kind === 'site') return SITE_HEIGHT
  if (Number(node.w) > 0 && Number(node.w) <= 180) return COMPACT_HEIGHT
  return DEFAULT_HEIGHT
}

function rectOf(node = {}, padding = 0) {
  const x = Number(node.x || 0)
  const y = Number(node.y || 0)
  const w = Number(node.w || 220)
  const h = heightOf(node)
  return {
    id: String(node.id || ''),
    left: x - padding,
    top: y - padding,
    right: x + w + padding,
    bottom: y + h + padding,
    width: w + padding * 2,
    height: h + padding * 2,
    cx: x + w / 2,
    cy: y + h / 2,
  }
}

function preferredSides(from, to) {
  const a = rectOf(from)
  const b = rectOf(to)
  const dx = b.cx - a.cx
  const dy = b.cy - a.cy
  if (from.layer !== to.layer || Math.abs(dy) > Math.abs(dx) * 0.72) {
    return dy >= 0 ? ['bottom', 'top'] : ['top', 'bottom']
  }
  return dx >= 0 ? ['right', 'left'] : ['left', 'right']
}

function chooseSidePair(from, to, obstacles, obstaclePadding, portEscape) {
  const preferred = preferredSides(from, to)
  const fromRect = rectOf(from)
  const toRect = rectOf(to)
  const directions = ['left', 'right', 'top', 'bottom']
  const escapeDistance = obstaclePadding + portEscape
  let winner = { from: preferred[0], to: preferred[1], score: Infinity }
  for (const fromSide of directions) {
    for (const toSide of directions) {
      const startPort = portPoint(from, fromSide)
      const endPort = portPoint(to, toSide)
      const start = escapePoint(startPort, fromSide, escapeDistance)
      const end = escapePoint(endPort, toSide, escapeDistance)
      const blocked = obstacles.some((rect) => {
        if (rect.id === from.id || rect.id === to.id) return false
        return pointInsideRect(start, rect) || pointInsideRect(end, rect)
      })
      if (blocked) continue
      const [fromDx, fromDy] = SIDE_VECTOR[fromSide]
      const [toDx, toDy] = SIDE_VECTOR[toSide]
      const towardTarget = fromDx * (toRect.cx - fromRect.cx) + fromDy * (toRect.cy - fromRect.cy)
      const towardSource = toDx * (fromRect.cx - toRect.cx) + toDy * (fromRect.cy - toRect.cy)
      const score = Math.abs(start.x - end.x)
        + Math.abs(start.y - end.y)
        + (fromSide === preferred[0] ? 0 : 44)
        + (toSide === preferred[1] ? 0 : 44)
        + (towardTarget < 0 ? 80 : 0)
        + (towardSource < 0 ? 80 : 0)
      if (score < winner.score) winner = { from: fromSide, to: toSide, score }
    }
  }
  return { from: winner.from, to: winner.to }
}

function portPoint(node, side, offset = 0) {
  const rect = rectOf(node)
  if (side === 'left') return { x: rect.left, y: rect.cy + offset }
  if (side === 'right') return { x: rect.right, y: rect.cy + offset }
  if (side === 'top') return { x: rect.cx + offset, y: rect.top }
  return { x: rect.cx + offset, y: rect.bottom }
}

function escapePoint(port, side, distance) {
  const [dx, dy] = SIDE_VECTOR[side]
  return { x: port.x + dx * distance, y: port.y + dy * distance }
}

function pointInsideRect(point, rect, epsilon = 0.01) {
  return point.x > rect.left + epsilon
    && point.x < rect.right - epsilon
    && point.y > rect.top + epsilon
    && point.y < rect.bottom - epsilon
}

export function segmentIntersectsRectInterior(a, b, rect, epsilon = 0.01) {
  if (Math.abs(a.y - b.y) < epsilon) {
    const min = Math.min(a.x, b.x)
    const max = Math.max(a.x, b.x)
    return a.y > rect.top + epsilon
      && a.y < rect.bottom - epsilon
      && max > rect.left + epsilon
      && min < rect.right - epsilon
  }
  if (Math.abs(a.x - b.x) < epsilon) {
    const min = Math.min(a.y, b.y)
    const max = Math.max(a.y, b.y)
    return a.x > rect.left + epsilon
      && a.x < rect.right - epsilon
      && max > rect.top + epsilon
      && min < rect.bottom - epsilon
  }
  return true
}

function segmentClear(a, b, obstacles) {
  return !obstacles.some((rect) => segmentIntersectsRectInterior(a, b, rect))
}

function uniqueNumbers(values) {
  return [...new Set(values.map((value) => Number(value.toFixed(2))))].sort((a, b) => a - b)
}

function pointKey(point) {
  return `${point.x},${point.y}`
}

function segmentKey(a, b) {
  if (a.y === b.y) return `h:${a.y}:${Math.min(a.x, b.x)}:${Math.max(a.x, b.x)}`
  return `v:${a.x}:${Math.min(a.y, b.y)}:${Math.max(a.y, b.y)}`
}

function laneKey(a, b) {
  return a.y === b.y ? `h:${a.y}` : `v:${a.x}`
}

class MinHeap {
  constructor() {
    this.items = []
  }

  push(value) {
    this.items.push(value)
    let index = this.items.length - 1
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2)
      if (this.items[parent].score <= value.score) break
      this.items[index] = this.items[parent]
      index = parent
    }
    this.items[index] = value
  }

  pop() {
    if (!this.items.length) return null
    const first = this.items[0]
    const last = this.items.pop()
    if (this.items.length && last) {
      let index = 0
      while (true) {
        const left = index * 2 + 1
        const right = left + 1
        if (left >= this.items.length) break
        let child = left
        if (right < this.items.length && this.items[right].score < this.items[left].score) child = right
        if (this.items[child].score >= last.score) break
        this.items[index] = this.items[child]
        index = child
      }
      this.items[index] = last
    }
    return first
  }
}

function visibilityGraph(start, end, obstacles, canvas) {
  const margin = 18
  const xs = uniqueNumbers([
    margin,
    Number(canvas.width || 1900) - margin,
    start.x,
    end.x,
    ...obstacles.flatMap((rect) => [rect.left, rect.right]),
  ])
  const ys = uniqueNumbers([
    margin,
    Number(canvas.height || 1180) - margin,
    start.y,
    end.y,
    ...obstacles.flatMap((rect) => [rect.top, rect.bottom]),
  ])
  const points = []
  const indexByKey = new Map()
  for (const y of ys) {
    for (const x of xs) {
      const point = { x, y }
      if (obstacles.some((rect) => pointInsideRect(point, rect))) continue
      indexByKey.set(pointKey(point), points.length)
      points.push(point)
    }
  }
  const neighbors = points.map(() => [])
  const rows = new Map()
  const columns = new Map()
  points.forEach((point, index) => {
    const row = rows.get(point.y) || []
    row.push(index)
    rows.set(point.y, row)
    const column = columns.get(point.x) || []
    column.push(index)
    columns.set(point.x, column)
  })
  const connect = (indexes, axis) => {
    indexes.sort((a, b) => points[a][axis] - points[b][axis])
    for (let index = 1; index < indexes.length; index += 1) {
      const a = indexes[index - 1]
      const b = indexes[index]
      if (!segmentClear(points[a], points[b], obstacles)) continue
      neighbors[a].push(b)
      neighbors[b].push(a)
    }
  }
  for (const indexes of rows.values()) connect(indexes, 'x')
  for (const indexes of columns.values()) connect(indexes, 'y')
  return {
    points,
    neighbors,
    startIndex: indexByKey.get(pointKey(start)),
    endIndex: indexByKey.get(pointKey(end)),
  }
}

function routeBetween(start, end, obstacles, canvas, laneUsage) {
  const directCandidates = []
  if ((start.x === end.x || start.y === end.y) && segmentClear(start, end, obstacles)) {
    directCandidates.push([start, end])
  }
  for (const corner of [{ x: end.x, y: start.y }, { x: start.x, y: end.y }]) {
    if (pointInsideRect(corner, { left: 0, top: 0, right: Number(canvas.width || 1900), bottom: Number(canvas.height || 1180) })) {
      if (segmentClear(start, corner, obstacles) && segmentClear(corner, end, obstacles)) directCandidates.push([start, corner, end])
    }
  }
  const directDistance = Math.abs(start.x - end.x) + Math.abs(start.y - end.y)
  if (directCandidates.length && directDistance <= 260) {
    directCandidates.sort((a, b) => {
      const cost = (points) => points.slice(1).reduce((sum, point, index) => {
        const previous = points[index]
        return sum
          + Math.abs(point.x - previous.x)
          + Math.abs(point.y - previous.y)
          + (laneUsage.get(laneKey(previous, point)) || 0) * 18
      }, 0)
      return cost(a) - cost(b)
    })
    return directCandidates[0]
  }
  const graph = visibilityGraph(start, end, obstacles, canvas)
  if (graph.startIndex == null || graph.endIndex == null) return []
  const heap = new MinHeap()
  const distance = new Map()
  const previous = new Map()
  const startState = `${graph.startIndex}:n`
  distance.set(startState, 0)
  heap.push({ key: startState, index: graph.startIndex, direction: 'n', cost: 0, score: 0 })
  let terminal = ''

  while (heap.items.length) {
    const current = heap.pop()
    if (!current || current.cost !== distance.get(current.key)) continue
    if (current.index === graph.endIndex) {
      terminal = current.key
      break
    }
    for (const nextIndex of graph.neighbors[current.index]) {
      const a = graph.points[current.index]
      const b = graph.points[nextIndex]
      const direction = a.y === b.y ? 'h' : 'v'
      const length = Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
      const bend = current.direction !== 'n' && current.direction !== direction ? 30 : 0
      const reuse = (laneUsage.get(laneKey(a, b)) || 0) * 18
      const exactReuse = (laneUsage.get(segmentKey(a, b)) || 0) * 26
      const cost = current.cost + length + bend + reuse + exactReuse
      const key = `${nextIndex}:${direction}`
      if (cost >= (distance.get(key) ?? Infinity)) continue
      distance.set(key, cost)
      previous.set(key, current.key)
      const target = graph.points[graph.endIndex]
      const heuristic = Math.abs(target.x - b.x) + Math.abs(target.y - b.y)
      heap.push({ key, index: nextIndex, direction, cost, score: cost + heuristic })
    }
  }

  if (!terminal) return []
  const result = []
  let key = terminal
  while (key) {
    const index = Number(key.split(':', 1)[0])
    result.push(graph.points[index])
    key = previous.get(key) || ''
  }
  return result.reverse()
}

function simplify(points) {
  const result = []
  for (const point of points) {
    const previous = result[result.length - 1]
    if (previous && previous.x === point.x && previous.y === point.y) continue
    result.push(point)
    while (result.length >= 3) {
      const a = result[result.length - 3]
      const b = result[result.length - 2]
      const c = result[result.length - 1]
      const collinear = (a.x === b.x && b.x === c.x) || (a.y === b.y && b.y === c.y)
      if (!collinear) break
      result.splice(result.length - 2, 1)
    }
  }
  return result
}

function pointToward(from, to, distance) {
  const length = Math.abs(to.x - from.x) + Math.abs(to.y - from.y)
  if (!length) return { ...from }
  const amount = Math.min(distance, length / 2)
  if (from.x === to.x) return { x: from.x, y: from.y + Math.sign(to.y - from.y) * amount }
  return { x: from.x + Math.sign(to.x - from.x) * amount, y: from.y }
}

export function roundedOrthogonalPath(points, radius = 10) {
  const clean = simplify(points)
  if (!clean.length) return ''
  if (clean.length === 1) return `M ${clean[0].x} ${clean[0].y}`
  let path = `M ${clean[0].x} ${clean[0].y}`
  for (let index = 1; index < clean.length - 1; index += 1) {
    const previous = clean[index - 1]
    const current = clean[index]
    const next = clean[index + 1]
    const before = pointToward(current, previous, radius)
    const after = pointToward(current, next, radius)
    path += ` L ${before.x} ${before.y} Q ${current.x} ${current.y} ${after.x} ${after.y}`
  }
  const last = clean[clean.length - 1]
  return `${path} L ${last.x} ${last.y}`
}

function allocatePortOffsets(components, edges, sideByEdge) {
  const nodeMap = new Map(components.map((item) => [item.id, item]))
  const groups = new Map()
  for (const edge of edges) {
    const sides = sideByEdge.get(edge.id)
    if (!sides) continue
    for (const [role, nodeId, side, otherId] of [
      ['from', edge.from, sides.from, edge.to],
      ['to', edge.to, sides.to, edge.from],
    ]) {
      const key = `${nodeId}:${side}`
      const group = groups.get(key) || []
      const other = nodeMap.get(otherId)
      const otherRect = rectOf(other)
      group.push({ edgeId: edge.id, role, order: side === 'left' || side === 'right' ? otherRect.cy : otherRect.cx })
      groups.set(key, group)
    }
  }
  const result = new Map()
  for (const [key, group] of groups) {
    const [nodeId, side] = key.split(':')
    const node = nodeMap.get(nodeId)
    const rect = rectOf(node)
    const available = side === 'left' || side === 'right' ? rect.height - 42 : rect.width - 42
    const gap = group.length > 1 ? Math.min(18, available / (group.length - 1)) : 0
    group.sort((a, b) => a.order - b.order)
    group.forEach((entry, index) => {
      const offset = (index - (group.length - 1) / 2) * gap
      const current = result.get(entry.edgeId) || {}
      current[entry.role] = offset
      result.set(entry.edgeId, current)
    })
  }
  return result
}

function fallbackPoints(startPort, startEscape, endEscape, endPort, obstacles, canvas) {
  const candidates = [
    [startEscape, { x: startEscape.x, y: 18 }, { x: endEscape.x, y: 18 }, endEscape],
    [startEscape, { x: startEscape.x, y: Number(canvas.height || 1180) - 18 }, { x: endEscape.x, y: Number(canvas.height || 1180) - 18 }, endEscape],
    [startEscape, { x: 18, y: startEscape.y }, { x: 18, y: endEscape.y }, endEscape],
    [startEscape, { x: Number(canvas.width || 1900) - 18, y: startEscape.y }, { x: Number(canvas.width || 1900) - 18, y: endEscape.y }, endEscape],
  ].filter((points) => points.slice(1).every((point, index) => segmentClear(points[index], point, obstacles)))
  candidates.sort((a, b) => {
    const length = (points) => points.slice(1).reduce((sum, point, index) => sum + Math.abs(point.x - points[index].x) + Math.abs(point.y - points[index].y), 0)
    return length(a) - length(b)
  })
  const core = candidates[0] || [startEscape, endEscape]
  return simplify([startPort, ...core, endPort])
}

export function routeArchitectureEdges({
  components = [],
  edges = [],
  canvas = { width: 1900, height: 1180 },
  obstaclePadding = 12,
  portEscape = 8,
} = {}) {
  const nodeMap = new Map(components.map((item) => [item.id, item]))
  const obstacles = components.map((item) => rectOf(item, obstaclePadding))
  const sideByEdge = new Map()
  for (const edge of edges) {
    const from = nodeMap.get(edge.from)
    const to = nodeMap.get(edge.to)
    if (!from || !to) continue
    sideByEdge.set(edge.id, chooseSidePair(from, to, obstacles, obstaclePadding, portEscape))
  }
  const offsets = allocatePortOffsets(components, edges, sideByEdge)
  const laneUsage = new Map()

  return edges.map((edge) => {
    const from = nodeMap.get(edge.from)
    const to = nodeMap.get(edge.to)
    const sides = sideByEdge.get(edge.id)
    if (!from || !to || !sides) return { ...edge, path: '', points: [] }
    const offset = offsets.get(edge.id) || {}
    const startPort = portPoint(from, sides.from, offset.from || 0)
    const endPort = portPoint(to, sides.to, offset.to || 0)
    const startEscape = escapePoint(startPort, sides.from, portEscape + obstaclePadding)
    const endEscape = escapePoint(endPort, sides.to, portEscape + obstaclePadding)
    const core = routeBetween(startEscape, endEscape, obstacles, canvas, laneUsage)
    const points = core.length
      ? simplify([startPort, startEscape, ...core, endEscape, endPort])
      : fallbackPoints(startPort, startEscape, endEscape, endPort, obstacles, canvas)
    for (let index = 1; index < points.length; index += 1) {
      const a = points[index - 1]
      const b = points[index]
      laneUsage.set(laneKey(a, b), (laneUsage.get(laneKey(a, b)) || 0) + 1)
      laneUsage.set(segmentKey(a, b), (laneUsage.get(segmentKey(a, b)) || 0) + 1)
    }
    return {
      ...edge,
      fromSide: sides.from,
      toSide: sides.to,
      points,
      path: roundedOrthogonalPath(points),
    }
  })
}

export function architectureRelations(edges = [], selectedId = '') {
  const upstream = new Set()
  const downstream = new Set()
  const incoming = new Set()
  const outgoing = new Set()
  for (const edge of edges) {
    if (edge.to === selectedId) {
      upstream.add(edge.from)
      incoming.add(edge.id)
    }
    if (edge.from === selectedId) {
      downstream.add(edge.to)
      outgoing.add(edge.id)
    }
  }
  return { upstream, downstream, incoming, outgoing }
}

export function architectureNodeHeight(node = {}) {
  return heightOf(node)
}
