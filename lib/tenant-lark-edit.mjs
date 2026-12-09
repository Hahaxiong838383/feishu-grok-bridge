import {createHash} from 'node:crypto'
import {isDeepStrictEqual as equal} from 'node:util'
import {linkedResources} from './antigravity-linked-base.mjs'

const locks = new Map()
const identifier = value => typeof value==='string' && /^[a-zA-Z0-9]{1,128}$/.test(value)
export class OfficeEditInputError extends Error {}
const fail = message => { throw new OfficeEditInputError(message) }
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const cleanText = v => typeof v === 'string' && v.length <= 8000 && !v.includes('\0')
const literal = v => (cleanText(v) && !/^\s*=/.test(v)) || Number.isFinite(v) || typeof v === 'boolean'
const stored = v => v === null || literal(v)
const fields = (v, permitted) => object(v) && Object.keys(v).every(k=>permitted.includes(k))

function col(n) {
  let result = ''
  for (; n>0; n=Math.floor((n-1)/26)) result=String.fromCharCode(65+(n-1)%26)+result
  return result
}
function rect(range) {
  const m = typeof range==='string' && /^([A-Z]{1,3})([1-9]\d{0,6})(?::([A-Z]{1,3})([1-9]\d{0,6}))?$/.exec(range)
  if (!m) fail('请使用明确的 A1 单元格或矩形范围')
  const num = s=>[...s].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)
  const r={left:num(m[1]),top:+m[2],right:num(m[3]||m[1]),bottom:+(m[4]||m[2])}
  if (r.left>r.right || r.top>r.bottom) fail('范围端点顺序无效')
  r.name=col(r.left)+r.top+':'+col(r.right)+r.bottom
  return r
}
const contains = (a,b) => b.left>=a.left && b.right<=a.right && b.top>=a.top && b.bottom<=a.bottom

async function serial(key, work) {
  const prior=locks.get(key) || Promise.resolve()
  const run=prior.then(work)
  const tail=run.catch(()=>{})
  locks.set(key,tail)
  try {return await run} finally {if (locks.get(key)===tail) locks.delete(key)}
}

async function editTarget({original,link,cli,check}, kind, scope) {
  if (!Number.isSafeInteger(link)||link<0) fail('链接序号无效')
  const r=linkedResources(original)[link]
  if (!r || r.table || r.view || (kind==='sheets'?r.anchor:r.range||r.sheet) || ![kind,'wiki'].includes(r.kind)) fail('原私聊链接不支持这项编辑')
  const call=async argv=>{await check(scope);return cli(argv)}
  let token=r.key
  if(r.kind==='wiki'){
    const {node}=await call(['api','GET','/open-apis/wiki/v2/spaces/get_node','--as','user','--params',JSON.stringify({token})])
    if(node?.obj_type!==(kind==='sheets'?'sheet':'docx') || !identifier(node.obj_token||'')) fail('知识库节点与请求类型不符')
    token=node.obj_token
  }
  return {r,token,call}
}

async function readCells(sheets,tab,box) {
  const data=await sheets('+cells-get',['--sheet-id',tab,'--range',box.name,'--include','value,formula'])
  const part=data.ranges?.[0]
  const cols=Array.from({length:box.right-box.left+1},(_,i)=>col(box.left+i))
  const rows=Array.from({length:box.bottom-box.top+1},(_,i)=>box.top+i)
  if(data.has_more||data.truncated||data.complete===false||data.ranges?.length!==1||!part||part.truncated||part.has_more||
    part.actual_range!==box.name||part.range!==box.name||!equal(part.row_indices,rows)||!equal(part.col_indices,cols)||
    !Array.isArray(part.cells)||part.cells.length!==rows.length||!part.cells.every(a=>Array.isArray(a)&&a.length===cols.length)) fail('飞书未返回完整的指定范围')
  return part.cells.map(a=>a.map(c=>c?.formula?{formula:c.formula}:c?.value??null))
}

function validateRows(q) {
  if(!fields(q,['sheet','headers','keyHeader','rows'])||!Array.isArray(q.headers)||q.headers.length<1||q.headers.length>64||
    !q.headers.every(h=>typeof h==='string'&&h.trim()===h&&h&&h.length<=160)||new Set(q.headers).size!==q.headers.length||
    !q.headers.includes(q.keyHeader)||!Array.isArray(q.rows)||!q.rows.length||q.rows.length>25) fail('需要唯一表头、业务键列和 1–25 行修改')
  const keys=new Set()
  for(const row of q.rows){
    if(!fields(row,['key','changes','expected'])||typeof row.key!=='string'||!row.key||row.key!==row.key.trim()||row.key.length>160||
      /[\u0000-\u001f]/.test(row.key)||keys.has(row.key)||!object(row.changes)||!object(row.expected)) fail('业务键或修改字段无效')
    keys.add(row.key)
    const names=Object.keys(row.changes)
    if(!names.length||!equal(names.slice().sort(),Object.keys(row.expected).sort())||
      !names.every(k=>q.headers.includes(k)&&k!==q.keyHeader&&literal(row.changes[k])&&stored(row.expected[k]))) fail('每个目标列均需提供原值与新值，业务键列不能修改')
  }
}

async function keyedRegions(q, sheets, tab, grid) {
  validateRows(q)
  if(q.headers.length>grid.right) fail('表头超过网格')
  const hdr=rect('A1:'+col(q.headers.length)+'1')
  if(!equal((await readCells(sheets,tab,hdr))[0],q.headers)) fail('首行表头已变化')
  const keyCol=col(q.headers.indexOf(q.keyHeader)+1), regions=[]
  for(const row of q.rows) {
    const f=await sheets('+cells-search',['--sheet-id',tab,'--range',keyCol+':'+keyCol,'--find='+row.key,'--match-case','--match-entire-cell'])
    if(f.has_more!==false||f.total_matches!==1||f.matches?.length!==1) fail('业务键缺失、重复或结果不完整，未提交更新')
    const match=f.matches[0], pos=new RegExp('^'+keyCol+'([1-9][0-9]*)$').exec(match.address)
    if(!pos||match.sheet_id!==tab||match.value!==row.key||+pos[1]<2||+pos[1]>grid.bottom) fail('业务键的位置不一致')
    const n=+pos[1]
    const actual=(await readCells(sheets,tab,rect('A'+n+':'+col(q.headers.length)+n)))[0]
    if(actual[q.headers.indexOf(q.keyHeader)]!==row.key) fail('行位置已变化')
    let group
    q.headers.forEach((name,i)=>{
      if(!Object.hasOwn(row.changes,name)) {group=undefined;return}
      if(!group){group={left:i+1,top:n,expected:[[]],values:[[]],actual:[[]]};regions.push(group)}
      group.right=i+1;group.bottom=n;group.name=col(group.left)+n+':'+col(group.right)+n
      group.expected[0].push(row.expected[name]);group.values[0].push(row.changes[name]);group.actual[0].push(actual[i])
    })
  }
  return regions
}

function directRegions(q, bounds) {
  if(!fields(q,['sheet','ranges'])||!Array.isArray(q.ranges)||!q.ranges.length||q.ranges.length>25) fail('需要 1–25 个单元格范围')
  const regions=[]
  for(const item of q.ranges) {
    if(!fields(item,['range','expected','values'])) fail('区域参数无效')
    const b=rect(item.range), width=b.right-b.left+1, height=b.bottom-b.top+1
    const shape=(v,valid)=>Array.isArray(v)&&v.length===height&&v.every(row=>Array.isArray(row)&&row.length===width&&row.every(valid))
    if(!contains(bounds,b)||!shape(item.expected,stored)||!shape(item.values,literal)||
      regions.some(x=>x.left<=b.right&&x.right>=b.left&&x.top<=b.bottom&&x.bottom>=b.top)) fail('区域越界、重叠或原值和新值矩阵不匹配')
    regions.push({...b,expected:item.expected,values:item.values})
  }
  return regions
}

export async function editSheet(options) {
  const q=options.request
  if(!object(q)||typeof q.sheet!=='string'||!q.sheet||q.sheet.length>160||Buffer.byteLength(JSON.stringify(q))>72000) fail('编辑请求或工作表无效')
  const {r,token,call}=await editTarget(options,'sheets','office-sheet-edit')
  const sheets=(cmd,args=[])=>call(['sheets',cmd,'--spreadsheet-token',token,'--as','user','--format','json',...args])
  return serial('sheet:'+token,async()=>{
    const info=await sheets('+workbook-info')
    const tabs=info.sheets?.filter(t=>(!r.sheet||t.sheet_id===r.sheet)&&(t.sheet_id===q.sheet||(t.title??t.sheet_name)===q.sheet))
    if(tabs?.length!==1||!identifier(tabs[0].sheet_id)) fail('工作表不明确或超出原链接范围')
    const tab=tabs[0].sheet_id,grid=tabs[0].grid_properties||tabs[0]
    const all={left:1,top:1,right:grid.column_count,bottom:grid.row_count}
    if(!Number.isSafeInteger(all.right)||!Number.isSafeInteger(all.bottom)||all.right<1||all.bottom<1) fail('网格无效')
    if(r.range&&(!r.sheet||!contains(all,rect(r.range))||q.rows)) fail('限定范围链接只允许在指定区域编辑')
    async function inspect(){
      const regions=q.rows?await keyedRegions(q,sheets,tab,all):directRegions(q,r.range?rect(r.range):all)
      if(regions.length>100||regions.reduce((n,x)=>n+(x.bottom-x.top+1)*(x.right-x.left+1),0)>400) fail('单次最多编辑 400 格及 100 个连续区域')
      for(const b of regions) b.actual??=await readCells(sheets,tab,b)
      return regions
    }
    const classify=list=>list.map(b=>{
      let pending=false,conflict=false
      const cells=b.actual.map((row,i)=>row.map((v,j)=>{
        if(equal(v,b.values[i][j])) return {}
        if(!equal(v,b.expected[i][j])) {conflict=true;return {}}
        pending=true;return {value:b.values[i][j]}
      }))
      return {range:b.name,cells,pending,conflict}
    })
    const before=classify(await inspect())
    const conflicts=before.filter(x=>x.conflict).map(x=>x.range)
    if(conflicts.length) return {verified:false,status:'conflict',submitted:false,ranges:conflicts}
    const changes=before.filter(x=>x.pending)
    if(!changes.length)return {verified:true,status:'already_matches',submitted:false,ranges:before.map(x=>x.range)}
    const current=classify(await inspect())
    if(!equal(before,current))return {verified:false,status:'conflict',submitted:false,message:'提交前行或原值已变化'}
    const writes=changes.map(x=>({sheet_id:tab,range:x.range,cells:x.cells}))
    const flags=writes.length===1?['--sheet-id',tab,'--range',writes[0].range,'--cells',JSON.stringify(writes[0].cells)]:['--writes',JSON.stringify(writes)]
    let receipt=true
    try {await sheets('+cells-set',flags)} catch {receipt=false}
    try {
      const after=classify(await inspect())
      if(equal(after.map(x=>x.range),before.map(x=>x.range))&&after.every(x=>!x.pending&&!x.conflict))
        return {verified:true,status:'matched_after_write',receipt,ranges:after.map(x=>x.range)}
    } catch { /* A revoked grant or an unavailable read cannot verify a write. */ }
    return {verified:false,status:'unconfirmed',ranges:writes.map(x=>x.range),message:'写后未核实全部目标，请按相同业务键或区域回读后重试'}
  })
}

// Text runs with links, mentions or multiple styles need a rich-text editing contract.
export async function editDoc(options) {
  const q=options.request
  if(!fields(q,['action','block','expected','text'])||!['append','replace'].includes(q.action)||
      !cleanText(q.text)||!q.text.trim()||/[\r\n]/.test(q.text)||!cleanText(q.expected)) fail('请提供单个纯文本段落、原文及操作')
  const {token,r,call}=await editTarget(options,'docx','office-doc-edit')
  const base='/open-apis/docx/v1/documents/'+token
  const api=(method,path,params,body)=>call(['api',method,base+path,'--as','user',...(params?['--params',JSON.stringify(params)]:[]),...(body?['--data',JSON.stringify(body)]:[])])
  const read=async block=>{
    const data=await api('GET','/blocks/'+block)
    if(data.block?.block_id!==block) fail('未核对到指定文档块')
    return data.block
  }
  const plain=b=>{
    const elements=b?.text?.elements
    if(b?.block_type===2 && Array.isArray(elements) && !elements.length) return {content:''}
    if(b?.block_type!==2||elements?.length!==1||!elements[0].text_run||elements[0].text_run.text_element_style?.link) return null
    return elements[0].text_run
  }
  if(q.action==='replace'&&(!identifier(q.block||'')||r.anchor&&r.anchor!==q.block)) fail('目标段落超出原链接')
  if(q.action==='append'&&(r.anchor||q.block!==undefined)) fail('追加正文需要整篇文档链接')
  return serial('doc:'+token,async()=>{
    const {document}=await api('GET','')
    if(document?.document_id!==token||!Number.isSafeInteger(document.revision_id)||document.revision_id<1) fail('无法核对文档版本')
    const digest=createHash('sha256').update(JSON.stringify([options.messageId,token,q.action,q.block,q.expected,q.text])).digest('hex')
    const clientToken=digest.slice(0,8)+'-'+digest.slice(8,12)+'-4'+digest.slice(13,16)+'-8'+digest.slice(17,20)+'-'+digest.slice(20,32)
    const params={document_revision_id:document.revision_id,client_token:clientToken}
    const tail=async()=>{
      const root=await read(token)
      if(root.block_type!==1||root.children!==undefined&&!Array.isArray(root.children))fail('无法核对文档尾段')
      const last=root.children?.at(-1)
      if(!last)return {id:null,run:{content:''}}
      if(!identifier(last)) fail('文档尾段标识无效')
      return {id:last,run:plain(await read(last))}
    }
    const previous=q.action==='replace'?{id:q.block,run:plain(await read(q.block))}:await tail()
    if(previous.run?.content===q.text) return {verified:true,status:'already_matches',block:previous.id}
    if(previous.run?.content!==q.expected) return {verified:false,status:'conflict',submitted:false,message:'段落原文、类型或尾段已变化'}
    let block=previous.id,received=true
    try {
      if(q.action==='replace'){
        await api('PATCH','/blocks/'+block,params,{update_text_elements:{elements:[{text_run:{...previous.run,content:q.text}}]}})
      } else {
        const result=await api('POST','/blocks/'+token+'/children',params,{index:-1,children:[{block_type:2,text:{elements:[{text_run:{content:q.text}}]}}]})
        block=result.children?.[0]?.block_id
      }
    } catch {received=false}
    try {
      const actual=q.action==='replace'?{id:block,run:plain(await read(block))}:await tail()
      if(actual.run?.content===q.text && (q.action==='replace'||!received||actual.id===block))return {verified:true,status:'matched_after_write',receipt:received,block:actual.id}
    } catch { /* Only a successful original-document read confirms the result. */ }
    return {verified:false,status:'unconfirmed',message:'请回读原文档后再提交'}
  })
}
