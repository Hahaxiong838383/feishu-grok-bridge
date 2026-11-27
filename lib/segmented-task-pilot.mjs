const artifactErrors = new Set(['invalid_manifest', 'missing_artifact', 'invalid_artifact', 'invalid_coverage', 'invalid_evidence', 'missing_receipt'])

export async function runSegmentedTaskPilot({
  store, tenantId, scope, taskId, revision = 1, items, allowlist, leaseMs, extract, effectKey, send, reconcile,
}) {
  const identity = { tenantId, scope, taskId, revision }
  let lease
  try {
    const claim = store.acquire({ ...identity, items, allowlist, leaseMs, effectKey })
    if (claim.status !== 'claimed') return claim
    lease = claim.lease
    for (let batchIndex = claim.next; batchIndex < claim.groups.length; batchIndex++) {
      if (typeof extract !== 'function') return { status: 'blocked', reason: 'missing_extractor' }
      let rows
      try {
        rows = await extract({ ...identity, batchIndex, items: claim.groups[batchIndex] })
      } catch {
        return { status: 'blocked', reason: 'extract_failed', batchIndex }
      }
      lease = store.saveBatch(lease, batchIndex, rows)
    }

    let ack
    if (claim.effectKey) {
      const action = claim.intent ? reconcile : send
      if (typeof action !== 'function') {
        return { status: 'blocked', reason: claim.intent ? 'unknown_effect' : 'missing_sender' }
      }
      let operationKey = claim.intent
      let results = claim.results
      if (!operationKey) {
        const prepared = store.prepareEffect(lease)
        lease = prepared.lease
        operationKey = prepared.operationKey
        results = prepared.results
      }
      try {
        ack = await action({ ...identity, effectKey: claim.effectKey, operationKey, results })
      } catch {
        return { status: 'blocked', reason: 'unknown_effect' }
      }
    }
    const completed = store.finish(lease, ack)
    lease = null
    return completed
  } catch (error) {
    if (error.code === 'stale') return { status: 'stale' }
    if (artifactErrors.has(error.code) || error.code === 'unknown_effect') return { status: 'blocked', reason: error.code }
    throw error
  } finally {
    if (lease) {
      try {
        store.release(lease)
      } catch (error) {
        if (error.code !== 'stale') throw error
      }
    }
  }
}
