import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

const store = path.join(homedir(), '.local/state/h-agy-execution/base-creates')
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const ordered = (_, value) => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value

// Persist intent before the only POST. A worker restart or lost response must never issue a second POST.
export async function createTenantRecord({ owner, messageId, base, table, fields, businessKey, directory = store, post }) {
  if (!Array.isArray(owner) || !owner.length || !owner.every(v => typeof v === 'string' && v) || !messageId)
    throw Error('新增记录需要原私聊身份')
  const payload = digest(JSON.stringify(fields, ordered))
  const intent = businessKey ? ['business', businessKey] : ['message', messageId, payload]
  const key = digest([owner, base, table, intent])
  await mkdir(directory, {recursive:true, mode:0o700})
  const file = path.join(directory, key)
  const temp = file + '.' + randomUUID()
  const dir = await open(directory, 'r')
  try {
    await writeFile(temp, JSON.stringify({payload}), {flag:'wx', mode:0o600, flush:true})
    try {
      await link(temp, file)
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      const prior = JSON.parse(await readFile(file, 'utf8'))
      if (prior.payload !== payload)
        return {verified:false, recordId:prior.recordId, message:'该业务键已用于不同字段。请先按业务键核对原行，修改已有行时带 record-id。'}
      if (prior.recordId) return {recordId:prior.recordId}
      return {verified:false, message:'同一新增请求已登记，可能仍在执行或回执丢失。请按业务字段查表核对，勿更换业务键重建。'}
    }
    await dir.sync()
    try {
      const result = await post()
      const record = result?.record
      const ids = record?.record_id_list
      const recordId = Array.isArray(ids) ? (ids.length === 1 ? ids[0] : null)
        : record?.id ?? record?.record_id ?? result?.record_id
      if (result?.created !== true || typeof recordId !== 'string' || !/^rec[A-Za-z0-9_-]{1,117}$/.test(recordId))
        throw Error('新增回执缺少记录 ID')
      await writeFile(temp + '.done', JSON.stringify({payload, recordId}), {flag:'wx', mode:0o600, flush:true})
      await rename(temp + '.done', file)
      await dir.sync()
      return {recordId}
    } catch (error) {
      if(error.code==='H_LARK_PERMISSION_REQUIRED'){await unlink(file);await dir.sync();throw error}
      return {verified:false, message:'尚未核实新增结果，已保留防重记录。请先按业务字段查表核对，勿重新发起新增。'}
    }
  } finally {
    await dir.close()
    await Promise.all([temp, temp + '.done'].map(p => unlink(p).catch(err => { if (err.code !== 'ENOENT') throw err })))
  }
}
