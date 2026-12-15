// Feishu creates the members of a forwarded burst together, but delivers each
// WebSocket event independently. The history identifies members; only the real
// inbound handlers can provide their downloaded files or authorize dispatch.
const mediaTypes = new Set(['image', 'file', 'audio', 'media'])
const burstGap = 1000
const captionGap = 1200
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

export function forwardedMembers(messages, chat, actor, id) {
  const rows = messages.filter(m=>m.sender?.sender_type!=='app').sort((a, b) => Number(a.create_time) - Number(b.create_time))
  const own = m => m && m.chat_id === chat && m.sender?.id === actor && m.sender.sender_type === 'user' &&
    !m.deleted && !m.root_id && !m.parent_id && !m.thread_id && /^om_[\w-]+$/.test(m.message_id) &&
    Number.isSafeInteger(Number(m.create_time))
  const media = m => own(m) && mediaTypes.has(m.msg_type)
  const caption = m => own(m) && m.msg_type === 'text' && !isCommand(m.body?.content)
  const gap = (a, b) => Number(b.create_time) - Number(a.create_time)
  for (let start = 0; start < rows.length; start++) {
    if (!media(rows[start])) continue
    let end = start
    while (media(rows[end + 1]) && gap(rows[end],rows[end+1]) <= burstGap) end++
    const before = rows[start-1], after = rows[end+1]
    const group = rows.slice(start,end+1)
    // A single neighboring instruction may describe the files. Two competing
    // instructions (or text between two bursts) cannot be attributed by time.
    const left = caption(before) && gap(before,rows[start]) <= captionGap &&
      !(media(rows[start-2]) && gap(rows[start-2],before) <= captionGap)
    const right = caption(after) && gap(rows[end],after) <= captionGap &&
      !(media(rows[end+2]) && gap(after,rows[end+2]) <= captionGap)
    if (left && !right) group.unshift(before)
    if (right && !left) group.push(after)
    if (group.length > 1 && gap(group[0],group.at(-1)) <= 2400 && group.some(m => m.message_id === id)) return group.map(m => m.message_id)
    start = end
  }
  return []
}

function isCommand(content) {
  try {
    const text = JSON.parse(content).text?.trim() || ''
    return !text || /^(?:\/|自动批准$|配置$|进度$|新会话$)/.test(text)
  } catch { return true }
}

export function createForwardedMediaIntake({list, onIncomplete, waitMs=45000, settleMs=1400}) {
  const pending = new Map()
  const recent = new Map()
  const history = new Map()
  const keyFor = (chat,id) => chat+'\0'+id

  function close(group) {
    clearTimeout(group.timer)
    for (const id of group.ids) {
      const k = keyFor(group.chat,id)
      pending.delete(k)
      recent.set(k,Date.now()+300000)
    }
  }
  function incomplete(group) {
    close(group)
    Promise.resolve().then(()=>onIncomplete(group.chat,group.entries.size,group.ids.length)).catch(()=>{})
    for (const e of group.entries.values()) e.resolve()
  }
  function slot(group,id) {
    let used = false
    return {
      push(key,item,flush) {
        if (used || pending.get(keyFor(group.chat,id)) !== group) return Promise.resolve()
        used = true
        const done = new Promise((resolve,reject)=>group.entries.set(id,{key,item,flush,resolve,reject}))
        if (group.entries.size === group.ids.length) {
          const entries = group.ids.map(i=>group.entries.get(i))
          if (entries.some(e=>e.key!==key) || entries.some(e=>e.item.meta?.segmentedDocument)) {
            incomplete(group)
            return done
          }
          close(group)
          const mediaFiles = entries.flatMap(e=>e.item.meta?.mediaFiles || [])
          const batch = {key, texts:entries.map(e=>e.item.text), messageIds:group.ids,
            meta:{...entries.at(-1).item.meta, mediaFiles, hasMedia:mediaFiles.length>0}}
          Promise.resolve().then(()=>entries.at(-1).flush(batch)).then(
            v=>entries.forEach(e=>e.resolve(v)), err=>entries.forEach(e=>e.reject(err)))
        }
        return done
      },
      cancel() {
        if (!used && pending.get(keyFor(group.chat,id))===group) incomplete(group)
        used = true
      },
    }
  }
  return async function reserve(chat,actor,message) {
    const id=message.message_id, ts=Number(message.create_time), type=message.message_type || message.msg_type
    if (!Number.isSafeInteger(ts) || ts<=0 || (!mediaTypes.has(type) && (type!=='text' || isCommand(message.content)))) return null
    const now=Date.now(), k=keyFor(chat,id)
    for (const [old,expires] of recent) if (expires<=now) recent.delete(old)
    if (pending.has(k)) return slot(pending.get(k),id)
    if (recent.has(k)) return {push:()=>Promise.resolve(),cancel(){}}
    const second=Math.floor(ts/1000), requestKey=keyFor(chat,String(second))
    let query=history.get(requestKey)
    if (!query) {
      query=(async()=>{
        await pause(Math.min(settleMs, Math.max(0, (second+1)*1000+settleMs-Date.now())))
        return list(chat,second-3,second+4)
      })()
      history.set(requestKey,query)
      const timer=setTimeout(()=>history.delete(requestKey),10000);timer.unref?.()
    }
    let rows=await query
    if (!rows.some(m=>m.message_id===id && m.chat_id===chat && m.sender?.id===actor)) {
      // A search issued by a near-simultaneous event can predate publication of this message.
      rows=await list(chat,second-3,second+4)
      if (!rows.some(m=>m.message_id===id && m.chat_id===chat && m.sender?.id===actor)) throw Error('飞书尚未返回本条原消息')
    }
    const ids=forwardedMembers(rows,chat,actor,id)
    if (pending.has(k)) return slot(pending.get(k),id)
    if (recent.has(k)) return {push:()=>Promise.resolve(),cancel(){}}
    if (!ids.length) return null
    // Do not reassign a verified member to a competing group on a stale page.
    if (ids.some(i=>pending.has(keyFor(chat,i)) || recent.has(keyFor(chat,i)))) throw Error('附件消息清单不一致')
    const group={ids,chat,entries:new Map()}
    group.timer=setTimeout(()=>incomplete(group),waitMs)
    for (const member of ids) pending.set(keyFor(chat,member),group)
    return slot(group,id)
  }
}
