import test from 'node:test'
import assert from 'node:assert/strict'

import { buildArchitectureSnapshot } from '../lib/architecture-snapshot.mjs'
import {
  architectureNodeHeight,
  architectureRelations,
  segmentIntersectsRectInterior,
} from '../lib/architecture-routing.mjs'

function sampleSnapshot() {
  return buildArchitectureSnapshot({
    runtime: {
      sites: {
        dev198: {
          stale: false,
          latest: {
            site: { version: 'dev-preview' },
            platform: { bridgeConnected: true, runnerWorkerConnected: true, botsConnected: 10, botsTotal: 10 },
          },
        },
        mini: {
          stale: false,
          latest: {
            site: { version: 'mini-preview' },
            platform: { bridgeConnected: true, runnerWorkerConnected: true, botsConnected: 1, botsTotal: 1 },
          },
        },
      },
    },
  })
}

test('所有架构边生成正交避障路径，不穿过无关卡片', () => {
  const snapshot = sampleSnapshot()
  const rects = new Map(snapshot.components.map((node) => [node.id, {
    left: Number(node.x || 0),
    top: Number(node.y || 0),
    right: Number(node.x || 0) + Number(node.w || 220),
    bottom: Number(node.y || 0) + architectureNodeHeight(node),
  }]))

  for (const edge of snapshot.edges) {
    assert.match(edge.path, /^M /, `${edge.id} 缺少 SVG 路径`)
    assert.ok(edge.points.length >= 2, `${edge.id} 缺少路由点`)
    assert.ok(edge.fromSide && edge.toSide, `${edge.id} 缺少端口方向`)
    for (let index = 1; index < edge.points.length; index += 1) {
      const previous = edge.points[index - 1]
      const current = edge.points[index]
      assert.ok(previous.x === current.x || previous.y === current.y, `${edge.id} 出现非正交线段`)
      for (const [nodeId, rect] of rects) {
        if (nodeId === edge.from || nodeId === edge.to) continue
        assert.equal(
          segmentIntersectsRectInterior(previous, current, rect),
          false,
          `${edge.id} 穿过无关节点 ${nodeId}`,
        )
      }
    }
  }
})

test('同一节点的多条边分配不同端口，避免在卡片中点叠成一条线', () => {
  const snapshot = sampleSnapshot()
  const engineEdges = snapshot.edges.filter((edge) => edge.from === 'runner-worker' && edge.to.endsWith('-engine'))
  assert.equal(engineEdges.length, 3)
  const starts = new Set(engineEdges.map((edge) => `${edge.points[0].x},${edge.points[0].y}`))
  assert.equal(starts.size, engineEdges.length)
})

test('选中执行站点可以准确得到上游租约和下游 Runner Worker', () => {
  const snapshot = sampleSnapshot()
  const relations = architectureRelations(snapshot.edges, 'site:mini')
  assert.deepEqual([...relations.upstream], ['app-placement'])
  assert.deepEqual([...relations.downstream], ['runner-worker'])
  assert.ok(relations.incoming.has('app-placement:site:mini'))
  assert.ok(relations.outgoing.has('site:mini:runner-worker'))
})
