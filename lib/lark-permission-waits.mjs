// A broker flow may cover several concurrent messages. Keep every task callback
// attached to its own chat and permission set until the owner completes the flow.
export function createLarkPermissionWaits({now=Date.now, ttl=24*3600_000}={}) {
  const active = new Map()
  function join(chat, key, retry) {
    for (const [id,entry] of active) if (now()-entry.at>=ttl) active.delete(id)
    const id=JSON.stringify([chat,key])
    const existing=active.get(id)
    if (existing) {
      if (retry) existing.callbacks.add(retry)
      return {fresh:false,entry:existing}
    }
    let delivered
    const ready=new Promise(resolve=>{delivered=resolve})
    const entry={chat, at:now(), callbacks:new Set(retry?[retry]:[]), ready, delivered,
      discard(){if(active.get(id)===entry)active.delete(id)},
      async resume(){
        if(active.get(id)!==entry)return
        entry.discard()
        if(now()-entry.at>=ttl)return
        await Promise.allSettled([...entry.callbacks].map(fn=>Promise.resolve().then(()=>fn('飞书权限授权'))))
      }}
    active.set(id,entry)
    return {fresh:true,entry}
  }
  return {join, forChat:chat=>[...active.values()].filter(e=>e.chat===chat&&now()-e.at<ttl)}
}

