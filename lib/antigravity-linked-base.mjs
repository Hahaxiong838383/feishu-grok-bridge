// The trusted message fixes the resource. The model may choose only a link index and a page.
export function linkedResources(message) {
  if (!['text','post'].includes(message?.msg_type)) return []
  let body
  try { body=JSON.parse(message.body.content) } catch { return [] }
  const strings=[]
  function visit(value) {
    if (Array.isArray(value)) value.forEach(visit)
    else if (value && typeof value==='object') {
      for (const [key,child] of Object.entries(value)) {
        if (['text','href'].includes(key) && typeof child==='string') strings.push(child)
        else if (typeof child==='object') visit(child)
      }
    }
  }
  visit(body)
  const results=new Map()
  for (const text of strings) {
    for (const match of text.matchAll(/https:\/\/[^\s<>"'）)】]+/g)) {
      let url
      try { url=new URL(match[0].replaceAll('&amp;','&')) } catch { continue }
      const path=url.pathname.match(/^\/(base|wiki|docx|docs|sheets)\/([A-Za-z0-9]+)\/?$/)
      if (!path || !/^[a-z0-9-]+\.(feishu\.cn|larksuite\.com)$/.test(url.hostname) ||
          url.username || url.password || url.port) continue
      const table=url.searchParams.get('table'), view=url.searchParams.get('view')
      // Unknown selectors can narrow a link. Reject rather than silently widening its scope.
      // This copy/share marker is emitted when a document is created in the wiki.
      if (url.searchParams.has('create_from')) {
        const values=url.searchParams.getAll('create_from')
        if (values.length!==1 || values[0]!=='create_doc_to_wiki') continue
        url.searchParams.delete('create_from')
      }
      if ([...url.searchParams.keys()].some(k=>!['table','view','sheet','range','from','from_source','source','share_token'].includes(k)) ||
          ['view','table','sheet','range'].some(k=>url.searchParams.getAll(k).length>1) ||
          table!==null && !/^(tbl|blk)[A-Za-z0-9]+$/.test(table) ||
          view!==null && (!table?.startsWith('tbl') || !/^(vew|viw)[A-Za-z0-9]+$/.test(view))) continue
      const resource={kind:path[1],key:path[2],table,view}
      for (const name of ['sheet','range']) if (url.searchParams.has(name)) resource[name]=url.searchParams.get(name)
      if (url.hash) resource.anchor=url.hash.slice(1)
      if (resource.sheet!==undefined && !/^[A-Za-z0-9]{1,100}$/.test(resource.sheet) ||
          resource.range!==undefined && !/^[A-Z]{1,3}[1-9][0-9]{0,6}(?::[A-Z]{1,3}[1-9][0-9]{0,6})?$/.test(resource.range) ||
          resource.anchor!==undefined && !/^[A-Za-z0-9]{1,100}$/.test(resource.anchor)) continue
      results.set(JSON.stringify(resource),resource)
    }
  }
  return [...results.values()]
}

export function linkedBases(message) {
  return linkedResources(message).filter(r=>['base','wiki'].includes(r.kind) && !r.sheet && !r.range && !r.anchor)
}

export async function readLinkedBase({args,original,cli,check}) {
  const integer=(s,max)=>typeof s==='string' && /^(0|[1-9]\d*)$/.test(s) && Number(s)<=max
  if (!args || Object.keys(args).sort().join(',')!=='link,page' || !integer(args.link,30) || !integer(args.page,10000)) throw Error('链接或页码无效')
  const resource=linkedBases(original)[Number(args.link)]
  if (!resource) throw Error('本条私聊中没有可核对的多维表格链接或该链接范围暂不支持')
  const run=async argv=>{await check();return cli(argv)}
  let {key,table,view}=resource
  if (resource.kind==='wiki') {
    const {node}=await run(['api','GET','/open-apis/wiki/v2/spaces/get_node','--as','user','--params',JSON.stringify({token:key})])
    if (node?.obj_type!=='bitable' || !/^[A-Za-z0-9]+$/.test(node.obj_token)) throw Error('该知识库节点未指向可读多维表格')
    key=node.obj_token
  }
  return readBasePage({key,table,view}, Number(args.page), run)
}

export async function readBasePage({key,table,view}, page, run) {
  const base=(command,...params)=>run(['base',command,'--base-token',key,'--as','user','--format','json',...params])
  if (table?.startsWith('blk')) {
    // Use an offset into this dashboard's ordered list. Tokens never come from the model.
    let token
    for (let index=0; index<=page && index<100; index++) {
      const data=await base('+dashboard-block-list','--dashboard-id',table,'--page-size','10',...(token?['--page-token',token]:[]))
      if (!Array.isArray(data.items)||typeof data.has_more!=='boolean') throw Error('仪表盘分页响应无效')
      if (index===page) return {kind:'dashboard',dashboard:table,page,more:data.has_more,blocks:data.items.map(({name,type})=>({name,type})),description:'组件名称和类型；未查询组件底层销售金额'}
      if (!data.has_more || !data.page_token || data.page_token===token) break
      token=data.page_token
    }
    throw Error('仪表盘页码超出范围')
  }
  if (!table) {
    const data=await base('+table-list','--offset',String(page*20),'--limit','20')
    if (!Array.isArray(data.tables)||!Number.isInteger(data.total)) throw Error('目录响应无效')
    return {kind:'directory',tables:data.tables.map(({id,name,records_count})=>({id,name,records_count})),more:(page*20+data.tables.length)<data.total}
  }
  const data=await base('+record-list','--table-id',table,...(view?['--view-id',view]:[]),'--offset',String(page*10),'--limit','10')
  if (!Array.isArray(data.data)||!Array.isArray(data.fields)||typeof data.has_more!=='boolean'||(!data.data.length&&data.has_more)) throw Error('记录分页响应无效')
  return {kind:'records',table,view,page,fields:data.fields,rows:data.data,more:data.has_more}
}

// All candidate IDs come from the gateway's authenticated delivery, never from the prompt.
export async function currentOfficeMessage(original, ids, fetchMessage) {
  const matches = []
  for (const id of new Set([original.message_id, ...(ids || [])])) {
    const message = id === original.message_id ? original : await fetchMessage(id)
    if (message?.message_id !== id || message.chat_id !== original.chat_id ||
        message.sender?.sender_type !== 'user' || message.sender.id !== original.sender.id) {
      throw Error('无法核对同批消息的本人身份与原私聊')
    }
    if (linkedResources(message).length) matches.push(message)
  }
  if (matches.length > 1) throw Error('同批有多条资料链接，请用 office_sources 选择来源消息')
  return matches[0] || original
}
