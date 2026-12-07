import { linkedResources, readBasePage } from './antigravity-linked-base.mjs'

const fail = message => { throw Error(message) }
const uint = v => typeof v==='string' && /^(0|[1-9]\d{0,4})$/.test(v)

function blockText(block) {
  const payload=Object.values(block).find(v=>Array.isArray(v?.elements))
  return payload?.elements.map(e=>e.text_run?.content ?? e.equation?.content ??
    (e.mention_doc?'[文档引用]':e.mention_user?'[人员引用]':'')).join('') || ''
}

async function docPage(key, anchor, page, run) {
  const endpoint='/open-apis/docx/v1/documents/'+key+'/blocks'
  const get=(url,params)=>run(['api','GET',url,'--as','user',...(params?['--params',JSON.stringify(params)]:[])])
  if (anchor) {
    if (page) fail('该链接只指定一个文档块')
    const {block}=await get(endpoint+'/'+anchor)
    if(block?.block_id!==anchor) fail('未能核对文档锚点')
    return {kind:'document-block',text:blockText(block),type:block.block_type,more:false}
  }
  let cursor
  for (let index=0; index<=page; index++) {
    const data=await get(endpoint,{page_size:15,...(cursor?{page_token:cursor}:{})})
    if (!Array.isArray(data.items) || typeof data.has_more!=='boolean') fail('文档分页无效')
    if (index===page) return {kind:'document',page,blocks:data.items.map(b=>({type:b.block_type,text:blockText(b)})),more:data.has_more}
    if (!data.has_more || !data.page_token || data.page_token===cursor) fail('文档页码超出范围')
    cursor=data.page_token
  }
}

const column=s=>[...s].reduce((n,c)=>26*n+c.charCodeAt(0)-64,0)
function letters(n) {
  let s=''
  while(n>0) { n--;s=String.fromCharCode(65+n%26)+s;n=Math.floor(n/26) }
  return s
}
function cell(v) {
  const m=/^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(v)
  if(!m) fail('单元格范围无效')
  return {col:column(m[1]),row:Number(m[2])}
}
async function sheetPage(resource, key, page, tab, run) {
  const call=(command,...params)=>run(['sheets',command,'--spreadsheet-token',key,'--as','user','--format','json',...params])
  const info=await call('+info')
  if(!Array.isArray(info.sheets)) fail('无法核对工作表目录')
  if (resource.sheet && tab) fail('链接已经限定工作表')
  const item=resource.sheet ? info.sheets.find(v=>v.sheet_id===resource.sheet) : info.sheets[tab]
  if (!item || !/^[A-Za-z0-9]+$/.test(item.sheet_id)) fail('无法核对工作表')
  const grid=item.grid_properties||item
  let low={row:1,col:1}, high={row:grid.row_count,col:grid.column_count}
  if(resource.range) {
    const [a,b=a]=resource.range.split(':')
    low=cell(a);high=cell(b)
  }
  if(!Number.isSafeInteger(high.row)||!Number.isSafeInteger(high.col)||high.row<low.row||high.col<low.col) fail('工作表范围无效')
  const width=Math.ceil((high.col-low.col+1)/12)
  const row=low.row+20*Math.floor(page/width), col=low.col+12*(page%width)
  if(row>high.row)fail('工作表页码超出范围')
  const allocated=letters(col)+row+':'+letters(Math.min(col+11,high.col))+Math.min(row+19,high.row)
  const data=await call('+read','--sheet-id',item.sheet_id,'--range',allocated)
  if(!Array.isArray(data.values) || data.truncated || data.values.length>20)fail('工作表返回不完整')
  return {kind:'spreadsheet',sheet:item.title,range:allocated,values:data.values,page,
    more:page+1<width*Math.ceil((high.row-low.row+1)/20),...(resource.sheet?{}:{tabs:info.sheets.map(v=>v.title)})}
}

// All identifiers, including table/view/sheet or an individual block, come from the verified user message.
export async function readLinkedOffice({args,original,cli,check}) {
  if(!args || Object.keys(args).some(k=>!['link','page','tab'].includes(k)) ||
     !uint(args.link)||!uint(args.page)||!uint(args.tab??'0')) fail('参数无效')
  const resource=linkedResources(original)[Number(args.link)]
  if(!resource) fail('原私聊消息中没有该范围的受支持链接')
  const run=async argv=>{await check();return cli(argv)}
  let {key,kind}=resource
  if(kind==='wiki'){
    const {node}=await run(['api','GET','/open-apis/wiki/v2/spaces/get_node','--as','user','--params',JSON.stringify({token:key})])
    if(!node||!/^[A-Za-z0-9]+$/.test(node.obj_token))fail('无法核对知识库对象')
    kind=node.obj_type;key=node.obj_token
  }
  const page=Number(args.page),tab=Number(args.tab||0)
  if (['bitable','base'].includes(kind) && !resource.sheet && !resource.range && !resource.anchor && !tab)
    return readBasePage({...resource,key},page,run)
  if(resource.table||resource.view)fail('链接指定的表或视图与对象不匹配')
  if (['sheet','sheets'].includes(kind) && !resource.anchor) return sheetPage(resource,key,page,tab,run)
  if(resource.sheet||resource.range||tab)fail('链接指定的工作表与对象不匹配')
  if(kind==='docx')return docPage(key,resource.anchor,page,run)
  if(['doc','docs'].includes(kind) && !resource.anchor) {
    const data=await run(['docs','+fetch','--doc',key,'--doc-format','markdown','--as','user','--format','json'])
    const markdown=data.markdown??data.document?.content
    if(typeof markdown!=='string' || data.has_more===true)fail('旧版文档未返回完整正文')
    const offset=page*5000
    if(page && offset>=markdown.length)fail('文档页码超出范围')
    return {kind:'document',page,text:markdown.slice(offset,offset+5000),more:offset+5000<markdown.length}
  }
  fail('暂不支持读取此类资源或链接范围')
}
