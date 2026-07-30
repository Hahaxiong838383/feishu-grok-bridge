import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'

const execFile = promisify(execFileCallback)

function normalizeRows(envelope) {
  const data = envelope?.data || {}
  const fields = Array.isArray(data.fields) ? data.fields.map(String) : []
  const ids = Array.isArray(data.record_id_list) ? data.record_id_list.map(String) : []
  const rows = Array.isArray(data.data) ? data.data : []
  return rows.map((row, index) => {
    const record = { _record_id: ids[index] || '' }
    for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex += 1) {
      record[fields[fieldIndex]] = row?.[fieldIndex] ?? null
    }
    return record
  })
}

function safeError(error) {
  const text = String(error?.stderr || error?.message || error || 'lark-cli failed')
  return text
    .replace(/((?:access|refresh|tenant|app|authorization)[_-]?token\s*[:=]\s*)\S+/gi, '$1[redacted]')
    .replace(/--base-token\s+\S+/gi, '--base-token [redacted]')
    .replace(/--json\s+\S+/gi, '--json [redacted]')
    .slice(0, 320)
}

function jsonArg(value) {
  return JSON.stringify(value == null ? {} : value)
}

export function createLarkBaseAdapter({
  cliPath = process.env.H_LARK_CLI || 'lark-cli',
  baseToken,
  mainTableId,
  auditTableId,
  identity = 'user',
  exec = execFile,
  maxBuffer = 8 * 1024 * 1024,
} = {}) {
  if (!baseToken || !mainTableId) throw new Error('base adapter requires baseToken and mainTableId')
  let tail = Promise.resolve()

  async function serialize(operation) {
    const run = tail.then(operation)
    tail = run.then(() => undefined, () => undefined)
    return run
  }

  async function run(command, args = []) {
    return serialize(async () => {
      try {
        const result = await exec(cliPath, ['base', command, ...args, '--format', 'json', '--as', identity], {
          encoding: 'utf8',
          maxBuffer,
          env: process.env,
        })
        const parsed = JSON.parse(String(result?.stdout || '{}'))
        if (parsed?.ok === false) throw new Error(parsed?.error || parsed?.message || 'lark-cli returned ok=false')
        return parsed
      } catch (error) {
        const wrapped = new Error(`base operation failed: ${safeError(error)}`)
        wrapped.code = 'BASE_OPERATION_FAILED'
        throw wrapped
      }
    })
  }

  async function listRecords({ viewId = '', limit = 200, offset = 0, fields = [], filter = null } = {}) {
    const args = [
      '--base-token', baseToken,
      '--table-id', mainTableId,
      '--offset', String(offset),
      '--limit', String(Math.max(1, Math.min(200, Number(limit) || 200))),
    ]
    if (viewId) args.push('--view-id', String(viewId))
    if (filter) args.push('--filter-json', jsonArg(filter))
    for (const field of fields) args.push('--field-id', String(field))
    const envelope = await run('+record-list', args)
    return {
      records: normalizeRows(envelope),
      hasMore: Boolean(envelope?.data?.has_more),
      fields: envelope?.data?.fields || [],
    }
  }

  async function getRecord(recordId, { tableId = mainTableId, fields = [] } = {}) {
    const args = [
      '--base-token', baseToken,
      '--table-id', tableId,
      '--record-id', String(recordId),
    ]
    for (const field of fields) args.push('--field-id', String(field))
    const envelope = await run('+record-get', args)
    return normalizeRows(envelope)[0] || null
  }

  async function upsertRecord({ tableId = mainTableId, recordId = '', fields = {} } = {}) {
    const args = [
      '--base-token', baseToken,
      '--table-id', tableId,
      '--json', jsonArg(fields),
    ]
    if (recordId) args.push('--record-id', String(recordId))
    const envelope = await run('+record-upsert', args)
    const returnedId =
      envelope?.data?.record_id ||
      envelope?.data?.recordId ||
      envelope?.data?.record?.record_id ||
      envelope?.data?.record?.recordId ||
      envelope?.data?.record?.record_id_list?.[0] ||
      envelope?.data?.record?.recordIdList?.[0] ||
      envelope?.record_id ||
      ''
    return { recordId: String(returnedId || recordId), envelope }
  }

  function updateRecord(recordId, fields) {
    return upsertRecord({ recordId, fields })
  }

  function createAudit(fields) {
    if (!auditTableId) throw new Error('base adapter requires auditTableId for audit writes')
    return upsertRecord({ tableId: auditTableId, fields })
  }

  function updateAudit(recordId, fields) {
    if (!auditTableId) throw new Error('base adapter requires auditTableId for audit writes')
    return upsertRecord({ tableId: auditTableId, recordId, fields })
  }

  return {
    listRecords,
    getRecord,
    updateRecord,
    createAudit,
    updateAudit,
    upsertRecord,
  }
}

export { normalizeRows }
