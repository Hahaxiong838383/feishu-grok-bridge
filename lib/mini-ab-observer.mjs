function number(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function outboxDepth(snapshot = {}) {
  const outbox = snapshot.deliveryOutbox || snapshot.outbox || {}
  return number(outbox.pending) + number(outbox.retrying)
}

function summarizeSite(snapshot, expectedSite, nowMs) {
  if (!snapshot || snapshot.ok === false) throw new Error(`${expectedSite} health unavailable`)
  const apps = snapshot.apps || {}
  const entries = Object.entries(apps)
  if (entries.length === 0) throw new Error(`${expectedSite} has no apps`)
  if (number(snapshot.appCount || entries.length) !== entries.length) {
    throw new Error(`${expectedSite} app count mismatch`)
  }

  let connected = 0
  let users = 0
  let owners = 0
  const contracts = new Set()
  for (const [, app] of entries) {
    if (app.connected) connected += 1
    if (app.lastError) throw new Error(`${expectedSite} app error present`)
    if (app.executionSite !== expectedSite) throw new Error(`${expectedSite} assignment mismatch`)
    if (app.behaviorContractVersion) contracts.add(String(app.behaviorContractVersion))
    if (app.kind === 'owner') {
      owners += 1
      continue
    }
    users += 1
    const expiresAt = Date.parse(String(app.placementLeaseExpiresAt || ''))
    if (!Number.isFinite(expiresAt) || expiresAt <= nowMs) {
      throw new Error(`${expectedSite} user lease invalid`)
    }
  }
  if (connected !== entries.length) throw new Error(`${expectedSite} disconnected app`)
  if (outboxDepth(snapshot) !== 0) throw new Error(`${expectedSite} outbox not empty`)
  if (number(snapshot.queueDepthTotal) !== 0) throw new Error(`${expectedSite} queue not empty`)

  return {
    site: expectedSite,
    appCount: entries.length,
    connected,
    users,
    owners,
    contracts: [...contracts].sort(),
    version: String(snapshot.version || ''),
    commit: String(snapshot.deploy?.commit || ''),
    dirty: Boolean(snapshot.deploy?.dirty),
    appKeys: new Set(entries.map(([key]) => key)),
  }
}

export function verifyMiniAbPair(devSnapshot, miniSnapshot, { now = Date.now() } = {}) {
  const dev = summarizeSite(devSnapshot, 'dev198', now)
  const mini = summarizeSite(miniSnapshot, 'mini', now)
  if (dev.owners < 1) throw new Error('dev198 owner missing')
  if (mini.owners !== 0) throw new Error('owner must not run on mini')
  if (mini.users < 1) throw new Error('mini has no user bot')
  const overlap = [...dev.appKeys].filter((key) => mini.appKeys.has(key))
  if (overlap.length > 0) throw new Error('cross-site app overlap')
  const contracts = new Set([...dev.contracts, ...mini.contracts])
  if (contracts.size !== 1) throw new Error('behavior contract mismatch')
  if (!dev.commit || dev.commit !== mini.commit) throw new Error('deploy commit mismatch')

  return {
    ok: true,
    checkedAt: new Date(now).toISOString(),
    deployCommit: dev.commit,
    behaviorContractVersion: [...contracts][0],
    appIntersection: 0,
    sites: [dev, mini].map(({ appKeys, ...site }) => site),
  }
}
