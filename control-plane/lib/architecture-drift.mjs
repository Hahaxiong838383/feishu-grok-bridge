import fs from 'node:fs/promises'
import path from 'node:path'

import { architectureRegistry } from './architecture-registry.mjs'

const LEVELS = new Set(['critical', 'attention', 'info'])
const ROUTE_PREFIXES = [
  '/healthz',
  '/internal/runtime',
  '/internal/app-placement',
  '/internal/orphan',
  '/internal/memory',
  '/internal/skill',
  '/admin/api/architecture',
  '/admin/api/runtime',
  '/admin/api/orphan',
  '/admin/api/context',
  '/admin/api/memory',
  '/admin/api/skill',
  '/api/context',
  '/api/memory',
  '/api/skill',
]

function issue(id, category, severity, title, detail, source = '') {
  return {
    id: String(id || '').slice(0, 160),
    category: String(category || 'unknown').slice(0, 40),
    severity: LEVELS.has(severity) ? severity : 'attention',
    title: String(title || '架构漂移').slice(0, 120),
    detail: String(detail || '').slice(0, 280),
    source: String(source || '').slice(0, 120),
  }
}

function duplicates(items, readId) {
  const seen = new Set()
  const repeated = new Set()
  for (const item of items || []) {
    const id = String(readId(item) || '')
    if (!id) continue
    if (seen.has(id)) repeated.add(id)
    seen.add(id)
  }
  return [...repeated].sort()
}

function extractRoutes(source = '') {
  const routes = new Set()
  for (const line of String(source || '').split('\n')) {
    const match = line.match(/req\.method\s*===\s*['"]([A-Z]+)['"][^\n]*?p\s*===\s*['"]([^'"]+)['"]/)
    if (match) routes.add(`${match[1]}:${match[2]}`)
  }
  return routes
}

function isCriticalSurface(routeKey) {
  const pathName = String(routeKey || '').split(':').slice(1).join(':')
  return ROUTE_PREFIXES.some((prefix) => pathName === prefix || pathName.startsWith(`${prefix}/`) || pathName.startsWith(`${prefix}-`))
}

async function exists(file) {
  try {
    await fs.access(file)
    return true
  } catch {
    return false
  }
}

function codePath(file, { repoRoot, planeRoot }) {
  const relative = String(file || '')
  if (relative.startsWith('control-plane/')) return path.join(planeRoot, relative.slice('control-plane/'.length))
  return path.join(repoRoot, relative)
}

function registryIssues(registry) {
  const result = []
  const groups = [
    ['component', registry.components, (item) => item.id],
    ['edge', registry.edges, (item) => item.id],
    ['protocol', registry.protocols, (item) => item.id],
    ['flow', registry.flows, (item) => item.id],
    ['layer', registry.layers, (item) => item.id],
    ['route', registry.routes, (item) => item.id],
  ]
  for (const [name, items, readId] of groups) {
    for (const id of duplicates(items, readId)) {
      result.push(issue(`registry:duplicate:${name}:${id}`, 'registry', 'critical', `架构注册表出现重复 ${name} ID`, `${id} 被登记了不止一次。`, 'architecture-registry'))
    }
  }

  const componentIds = new Set((registry.components || []).map((item) => item.id))
  const protocolIds = new Set((registry.protocols || []).map((item) => item.id))
  for (const component of registry.components || []) {
    if (!component.codeFiles?.length) {
      result.push(issue(`registry:code-empty:${component.id}`, 'registry', 'attention', '组件没有登记真实代码', `${component.label || component.id} 缺少 codeFiles。`, component.id))
    }
    for (const dependency of component.dependencies || []) {
      if (!componentIds.has(dependency)) {
        result.push(issue(`registry:dangling-dependency:${component.id}:${dependency}`, 'registry', 'critical', '组件依赖指向不存在节点', `${component.id} 依赖 ${dependency}，但注册表中没有该组件。`, component.id))
      }
    }
    for (const protocol of component.protocols || []) {
      if (!protocolIds.has(protocol)) {
        result.push(issue(`registry:protocol:${component.id}:${protocol}`, 'registry', 'critical', '组件引用未登记协议', `${component.id} 引用了 ${protocol}。`, component.id))
      }
    }
  }
  for (const edge of registry.edges || []) {
    if (!componentIds.has(edge.from) || !componentIds.has(edge.to)) {
      result.push(issue(`registry:dangling-edge:${edge.id}`, 'registry', 'critical', '架构连线存在悬空端点', `${edge.id} 的起点或终点未登记。`, edge.id))
    }
    if (edge.protocol && !protocolIds.has(edge.protocol)) {
      result.push(issue(`registry:edge-protocol:${edge.id}:${edge.protocol}`, 'registry', 'critical', '架构连线引用未登记协议', `${edge.id} 引用了 ${edge.protocol}。`, edge.id))
    }
  }
  for (const route of registry.routes || []) {
    if (!componentIds.has(route.componentId)) {
      result.push(issue(`registry:route-component:${route.id}`, 'registry', 'critical', '关键路由没有归属组件', `${route.id} 指向未登记组件 ${route.componentId}。`, route.id))
    }
  }
  return result
}

async function codeIssues(registry, roots) {
  const result = []
  const fullRepo = await exists(path.join(roots.repoRoot, 'bridge.mjs')) || await exists(path.join(roots.repoRoot, '.git'))
  const registered = new Set((registry.components || []).flatMap((item) => item.codeFiles || []))
  for (const item of registry.codeWatch || []) {
    if (!registered.has(item.file)) {
      result.push(issue(`code:unregistered:${item.file}`, 'code', 'attention', '关键代码未进入架构登记', `${item.file} 应归入 ${item.componentId}。`, item.file))
    }
  }
  const allFiles = new Set([
    ...(registry.components || []).flatMap((item) => item.codeFiles || []),
    ...(registry.tenantManagement?.stages || []).flatMap((item) => item.codeFiles || []),
    ...(registry.codeWatch || []).map((item) => item.file),
  ])
  for (const file of [...allFiles].sort()) {
    if (!file || path.isAbsolute(file) || file.includes('..')) {
      result.push(issue(`code:unsafe-path:${file}`, 'code', 'critical', '架构代码路径不安全', '代码登记只允许仓库相对路径。', 'architecture-registry'))
      continue
    }
    if (!fullRepo && !file.startsWith('control-plane/')) continue
    if (!await exists(codePath(file, roots))) {
      result.push(issue(`code:missing:${file}`, 'code', 'critical', '已登记代码文件不存在', `${file} 在当前部署布局中缺失。`, file))
    }
  }
  if (!fullRepo) {
    result.push(issue('code:execution-source-unavailable', 'code', 'info', '控制面仅能核对自身代码', '执行面源码不在控制面部署目录，运行状态改由 Runtime Report 与租约证据核对。', 'deployment-layout'))
  }
  return result
}

function routeIssues(registry, serverSource) {
  const result = []
  const actual = extractRoutes(serverSource)
  const registered = new Set((registry.routes || []).map((item) => item.id))
  for (const route of registry.routes || []) {
    if (!actual.has(route.id)) {
      result.push(issue(`route:missing:${route.id}`, 'route', 'critical', '已登记关键路由未在服务代码中发现', `${route.method} ${route.path} 可能被删除或改名。`, route.componentId))
    }
  }
  for (const routeKey of [...actual].filter(isCriticalSurface).sort()) {
    if (!registered.has(routeKey)) {
      result.push(issue(`route:unregistered:${routeKey}`, 'route', 'attention', '关键实际路由未进入架构登记', `${routeKey.replace(':', ' ')} 已存在，但系统架构未说明。`, 'control-plane/server.mjs'))
    }
  }
  return result
}

function serviceIssues(snapshot) {
  const result = []
  const sites = Object.values(snapshot?.sites || {})
  for (const site of sites) {
    const name = String(site.name || 'unknown')
    if (site.stale) {
      result.push(issue(`service:stale:${name}`, 'service', 'attention', '执行站点运行报告缺失或过期', `${name} 没有提供新鲜运行报告。`, name))
      continue
    }
    if (site.bridgeConnected !== true) {
      result.push(issue(`service:bridge:${name}`, 'service', 'critical', '执行站点 Bridge 未连接', `${name} 的 Bridge 实时信号异常。`, name))
    }
    if (site.runnerConnected !== true) {
      result.push(issue(`service:runner:${name}`, 'service', 'critical', '执行站点 Runner Worker 未连接', `${name} 的 Runner Worker 实时信号异常。`, name))
    }
    if (Number(site.assignedBots || 0) !== Number(site.leasedBots || 0)) {
      result.push(issue(`service:lease:${name}`, 'service', 'attention', '站点分配与有效租约不一致', `${name} 分配 ${Number(site.assignedBots || 0)} 个 Bot，但有效租约为 ${Number(site.leasedBots || 0)}。`, name))
    }
  }
  const contracts = snapshot?.tenantManagement?.metrics?.contractVersions || []
  const reporting = Number(snapshot?.tenantManagement?.metrics?.reportingContractSites || 0)
  const freshSites = sites.filter((site) => !site.stale).length
  if (contracts.length > 1 || (freshSites > 0 && reporting !== freshSites)) {
    result.push(issue('service:behavior-contract', 'service', 'attention', '全租户行为契约未完全对齐', contracts.length > 1 ? `实时检测到 ${contracts.length} 个契约版本。` : `仅 ${reporting}/${freshSites} 个新鲜站点上报契约版本。`, 'behavior-parity'))
  }
  if (snapshot?.summary?.activeBots > 0 && snapshot?.components?.find((item) => item.id === 'memory-system')?.status === 'unknown') {
    result.push(issue('service:memory-observability-gap', 'service', 'info', '记忆服务缺少独立实时信号', '当前只能看到记忆接线和用户摘要，尚不能从架构快照直接判断 ai-memory 服务进程健康。', 'memory-system'))
  }
  return result
}

export async function inspectArchitectureDrift({
  snapshot = {},
  repoRoot,
  planeRoot,
  serverSource = '',
  checkedAt = new Date().toISOString(),
} = {}) {
  const registry = architectureRegistry()
  const roots = {
    repoRoot: path.resolve(repoRoot || path.join(import.meta.dirname, '..', '..')),
    planeRoot: path.resolve(planeRoot || path.join(import.meta.dirname, '..')),
  }
  const items = [
    ...registryIssues(registry),
    ...await codeIssues(registry, roots),
    ...routeIssues(registry, serverSource),
    ...serviceIssues(snapshot),
  ].sort((a, b) => a.severity.localeCompare(b.severity) || a.id.localeCompare(b.id))
  const summary = {
    total: items.length,
    critical: items.filter((item) => item.severity === 'critical').length,
    attention: items.filter((item) => item.severity === 'attention').length,
    info: items.filter((item) => item.severity === 'info').length,
  }
  return {
    checkedAt,
    status: summary.critical ? 'critical' : summary.attention ? 'attention' : 'healthy',
    summary,
    items,
  }
}

export { codeIssues, extractRoutes, registryIssues, routeIssues, serviceIssues }
