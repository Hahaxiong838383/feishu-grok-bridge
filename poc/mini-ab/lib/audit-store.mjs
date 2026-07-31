import crypto from 'node:crypto'
import { createSqliteEventStore } from '../../../lib/sqlite-event-store.mjs'

export async function createMiniAbAuditStore({ file, log = () => {} } = {}) {
  const eventStore = await createSqliteEventStore({ file, log, required: true })

  function append(claims, event = {}) {
    const scope = `${claims.tenantId}:${claims.sessionId}`
    return eventStore.append('mini-ab-audit', scope, {
      eventId: event.eventId || crypto.randomUUID(),
      type: String(event.type || 'audit_event'),
      taskId: claims.taskId,
      actionId: claims.actionId || null,
      policyVersion: claims.policyVersion || event.policyVersion || null,
      behaviorContractVersion: claims.behaviorContractVersion || null,
      ownerParityHash: claims.ownerParityHash || null,
      ruleManifestHash: claims.ruleManifestHash || null,
      correctionAttempt: Number(event.correctionAttempt) || 0,
      status: String(event.status || ''),
      evidenceHash: event.evidenceHash || null,
      safeDetail: event.safeDetail || null,
    })
  }

  function read(tenantId, sessionId) {
    return eventStore.read('mini-ab-audit', `${tenantId}:${sessionId}`)
  }

  return {
    append,
    read,
    snapshot: eventStore.snapshot,
    close: eventStore.close,
  }
}
