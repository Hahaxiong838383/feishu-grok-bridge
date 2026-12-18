import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import path from 'node:path'
import { sessionDirFor, grokHome } from './grok-session.mjs'

// Use Grok's own per-session checkpoint. Ignore all pre-existing history,
// including the last successful task in a sticky conversation.
const sources = ['events.jsonl','chat_history.jsonl']
const maxBytes = 16 * 1024 * 1024
async function readSince(file, before) {
  let handle
  try {
    handle = await open(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await handle.stat()
    if (!stat.isFile()) throw Error('Grok checkpoint unavailable')
    const {size,ino,dev} = stat
    if (before === undefined) return {size,ino,dev}
    const start = before?.size ?? 0
    if ((before && (before.ino !== ino || before.dev !== dev)) || size < start || size-start > maxBytes)
      return null
    const data = Buffer.alloc(size-start)
    let read = 0
    while (read < data.length) {
      const {bytesRead} = await handle.read(data,read,data.length-read,start+read)
      if (!bytesRead) return null
      read += bytesRead
    }
    return data.toString('utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line))
  } catch (e) {
    if (e.code === 'ENOENT' && before == null) return before === undefined ? null : []
    throw e
  } finally { await handle?.close() }
}

export function grokCheckpoint(cwd, sid, home) {
  const seen = new Set()
  const dir = sessionDirFor(cwd,sid,home)
  const root = path.resolve(grokHome(home))
  async function snapshot(before) {
    if (!/^[a-zA-Z0-9_-]+$/.test(sid) || !dir.startsWith(root + path.sep)) return null
    try {
      // The tenant can edit .grok. Do not follow a redirected home or session tree.
      const base = await realpath(path.dirname(root))
      if (await realpath(dir) !== sessionDirFor(cwd,sid,path.join(base,path.basename(root)))) return null
      return await Promise.all(sources.map((name,i)=>readSince(path.join(dir,name),before?.[i])))
    } catch (e) {
      if (e.code === 'ENOENT' && !before) return [null,null]
      if (e.code === 'ENOENT' && before.every(x=>x===null)) return [[],[]]
      return null
    }
  }
  return {
    begin: () => snapshot(),
    async untouched(before) {
      if (!before) return false
      const [events,history] = await snapshot(before) || []
      return !!events && history?.length === 0 && !events.some(e=>
        ['turn_started','tool_started','first_token','permission_requested','tool_completed'].includes(e.type))
    },
    async advance(before) {
      if (!before) return null
      const [events,history] = await snapshot(before) || []
      if (!events || !history) return null
      const calls = new Map(), results = new Set()
      for (const item of history) {
        if (item.type === 'assistant') {
          for (const c of item.tool_calls || []) {
            if (c?.id && c.name && c.arguments != null)
              calls.set(c.id,createHash('sha256').update(JSON.stringify([c.name,c.arguments])).digest('hex'))
          }
        } else if (item.type === 'tool_result') results.add(item.tool_call_id)
      }
      const done = new Set()
      let started = 0, permitted = 0, requested = 0
      for (const event of events) {
        if (event.type === 'permission_requested') requested++
        if (event.type === 'permission_resolved') {
          if (event.decision !== 'allow') return null
          permitted++
        }
        if (event.type === 'tool_started') started++
        if (event.type !== 'tool_completed') continue
        if (event.outcome !== 'success' || !results.has(event.tool_call_id) || !calls.has(event.tool_call_id)) return null
        done.add(event.tool_call_id)
      }
      if (started !== done.size || calls.size !== done.size || requested !== permitted) return null
      const old = seen.size
      for (const id of done) seen.add(calls.get(id))
      return {added:seen.size-old,total:seen.size}
    },
  }
}

export const grokBatchRules = `飞书批量任务按对象保存清单、游标、已核验和待查结果，每约 100 次操作收尾交接。有剩余任务时最后单独一行写 [[H_CONTINUE]]。不要复述交接标记。遇授权、用户停止或结果不明时停下说明。
外分享按底层 obj_type 和 obj_token 去重。只在用户明确授权范围内用本人 lark-cli，先查密级和 drive +permission-get-setting。91011 先核实标签，获准后按本租户 +secure-label-list 精确匹配目标密级，+secure-label-update 后用 drive metas batch_query 复查。1063013 记录待审批并跳过，不重复提交。仅按需用 drive permission.public patch 设置 external_access=true，再回读 external_access_entity=open。单独核对指定协作者 ID 与 full_access，勿把工具成功计作完成文档。`
