import { createHash } from 'node:crypto'
import { mkdir, open, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { linkedResources } from './antigravity-linked-base.mjs'

const scope = 'office-sheet-append'
const store = path.join(homedir(), '.local/state/h-agy-execution/sheet-appends')
const identifier = /^[A-Za-z0-9]{1,128}$/
const unconfirmed = message => ({verified:false, message})

function column(index) {
  let text=''
  for (let n=index; n>0; n=Math.floor((n-1)/26)) text=String.fromCharCode(65+(n-1)%26)+text
  return text
}

function rowData(request) {
  const {headers,values,keyHeader,sheet} = request || {}
  if (!Array.isArray(headers) || !headers.length || headers.length>64 || !Array.isArray(values) ||
      values.length!==headers.length || !headers.every(h=>typeof h==='string' && h.trim() && h.length<=160) ||
      new Set(headers).size!==headers.length || !headers.includes(keyHeader) || typeof sheet!=='string' || sheet.length>160 ||
      !values.every(v=>typeof v==='string' && v.length<=8000 && !/^\s*=/.test(v) && !v.includes('\0')) ||
      Buffer.byteLength(JSON.stringify(values))>64000) throw Error('需要工作表、唯一表头、业务键列和等长的纯文本行')
  const index=headers.indexOf(keyHeader)
  const key=values[index]
  if (!key || key!==key.trim() || key.length>160 || /[\x00-\x1f]/.test(key)) throw Error('稳定业务键无效')
  return {headers,values,key,index,sheet}
}

// Check the real sheet first even on retries: a prior append may have reached Feishu before its receipt was lost.
export async function appendSheetRow({original,link,request,owner,cli,check,directory=store}) {
  if (!Array.isArray(owner) || !owner.length || !owner.every(s=>typeof s==='string'&&s)) throw Error('来源缺少本人席位身份')
  if (!Number.isSafeInteger(link) || link<0) throw Error('链接序号无效')
  const input=rowData(request)
  const resource=linkedResources(original)[link]
  if (!resource || !['wiki','sheets'].includes(resource.kind) || resource.anchor || resource.range ||
      resource.table || resource.view) throw Error('追加整行需要本人分享的工作簿或工作表链接')
  const run=async args=>{await check(scope);return cli(args)}
  let token=resource.key
  if (resource.kind==='wiki') {
    const {node}=await run(['api','GET','/open-apis/wiki/v2/spaces/get_node','--params',JSON.stringify({token}),'--as','user'])
    if (node?.obj_type!=='sheet' || !identifier.test(node.obj_token || '')) throw Error('Wiki 节点未指向电子表格')
    token=node.obj_token
  }
  const sheets=(cmd,args)=>run(['sheets',cmd,'--spreadsheet-token',token,'--as','user','--format','json',...args])
  const info=await sheets('+workbook-info',[])
  const candidates=(info.sheets || []).filter(s=>(!resource.sheet || s.sheet_id===resource.sheet) &&
    (!input.sheet || s.sheet_id===input.sheet || (s.title??s.sheet_name)===input.sheet))
  if (candidates.length!==1) throw Error('工作表不明确或超出链接范围')
  const tab=candidates[0], id=tab.sheet_id
  const grid=tab.grid_properties || tab
  if (!identifier.test(id||'') || !Number.isSafeInteger(grid.row_count) || grid.row_count<1 ||
      !Number.isSafeInteger(grid.column_count) || grid.column_count<input.headers.length) throw Error('工作表网格无效')
  const base='/open-apis/sheets/v2/spreadsheets/'+token
  const last=column(input.headers.length), keyCol=column(input.index+1)
  const rowRange=n=>id+'!A'+n+':'+last+n
  async function readRow(n) {
    const range=rowRange(n)
    const r=await run(['api','GET',base+'/values/'+range,'--as','user','--params',JSON.stringify({valueRenderOption:'UnformattedValue'})])
    const data=r.valueRange
    if (r.spreadsheetToken!==token || data?.range!==range || data.majorDimension!=='ROWS' ||
        !Array.isArray(data.values) || data.values.length!==1 || !Array.isArray(data.values[0]) ||
        data.values[0].length>input.headers.length) throw Error('单行回读范围不一致')
    return input.headers.map((_,i)=>data.values[0][i]??'')
  }
  if (!isDeepStrictEqual(await readRow(1),input.headers)) throw Error('首行表头与预期不一致')
  async function lookup() {
    const r=await sheets('+cells-search',['--sheet-id',id,'--range',keyCol+':'+keyCol,'--find='+input.key,'--match-case','--match-entire-cell'])
    if (!Array.isArray(r.matches) || !Number.isSafeInteger(r.total_matches) || r.total_matches!==r.matches.length ||
        r.has_more!==false || r.matches.length>1) throw Error('业务键查询不完整或已有多行匹配')
    if (!r.matches.length) return null
    const cell=r.matches[0], pos=new RegExp('^'+keyCol+'([1-9][0-9]*)$').exec(cell.address)
    if (!pos || cell.sheet_id!==id || cell.value!==input.key || Number(pos[1])<2) throw Error('业务键匹配位置无效')
    const n=Number(pos[1])
    const row=await readRow(n)
    if (!isDeepStrictEqual(row,input.values)) {
      await check(scope)
      return {status:'conflict', verified:false, created:false, range:rowRange(n),
        message:'第 '+n+' 行已有相同业务键，字段不同。原行已保留，该行未新增。请向用户报告冲突。'}
    }
    await check(scope)
    return {verified:true,created:false,range:rowRange(n)}
  }
  const existing=await lookup()
  if (existing) return existing
  const fingerprint=createHash('sha256').update(JSON.stringify([owner,token,id,keyCol,input.key])).digest('hex')
  await mkdir(directory,{recursive:true,mode:0o700})
  const file=path.join(directory,fingerprint)
  try {
    // An empty file is a complete reservation. It holds no business data.
    const claim=await open(file,'wx',0o600)
    try {await claim.sync()} finally {await claim.close()}
    const parent=await open(directory,'r')
    try {await parent.sync()} finally {await parent.close()}
  } catch (e) {
    if (e.code!=='EEXIST') throw e
    return await lookup() || unconfirmed('该业务键已提交或正在处理，尚未核实结果。')
  }
  let dispatched=false, accepted=false
  try {
    const concurrent=await lookup()
    if (concurrent) return concurrent
    if (!isDeepStrictEqual(await readRow(1),input.headers)) throw Error('提交前表头已变化')
    await check(scope)
    dispatched=true
    const r=await cli(['api','POST',base+'/values_append','--as','user','--params',JSON.stringify({insertDataOption:'INSERT_ROWS'}),
      '--data',JSON.stringify({valueRange:{range:id+'!A1:'+last+grid.row_count,values:[input.values]}})])
    accepted=true
    const update=r.updates
    const confirmed=await lookup()
    if (r.spreadsheetToken!==token || update?.spreadsheetToken!==token || update.updatedRows!==1 ||
        !confirmed?.verified || confirmed.range!==update.updatedRange) return unconfirmed('新增已提交，回执与表内数据尚未对齐。')
    return {...confirmed,created:true}
  } catch (e) {
    if (!dispatched || (!accepted && e.code==='H_LARK_PERMISSION_REQUIRED')) {await unlink(file);throw e}
    return unconfirmed('飞书新增结果待核对。用原业务键重试会先查表。')
  }
}
