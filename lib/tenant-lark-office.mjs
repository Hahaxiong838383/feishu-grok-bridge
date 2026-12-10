import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { createTenantRecord } from './tenant-lark-create.mjs'
import { linkedResources } from './antigravity-linked-base.mjs'

const baseReads={
  '+table-list':['offset','limit'], '+table-get':['table-id'], '+field-list':['table-id','offset','limit'],
  '+view-list':['table-id','offset','limit'], '+record-list':['table-id','view-id','offset','limit'],
  '+record-get':['table-id','record-id'], '+dashboard-list':['page-size','page-token'],
  '+dashboard-block-list':['dashboard-id','page-size','page-token'], '+dashboard-block-get':['dashboard-id','block-id'],
}
const baseWrites={
  '+record-upsert':['table-id','record-id','json'],
  '+record-batch-update':['table-id','json'],
  '+dashboard-block-update':['dashboard-id','block-id','name','data-config'],
}
const validId=/^[a-zA-Z0-9_-]{1,120}$/
function flags(options,allowed) {
  const result=[]
  for(const [name,value] of Object.entries(options)) {
    if(!allowed.includes(name))throw Error('此参数不在租户业务工具的范围内')
    let text
    if(['json','data-config'].includes(name)) {
      if(!value||typeof value!=='object'||Object.keys(value).length===0)throw Error('请传入内联业务数据')
      text=JSON.stringify(value)
      if(Buffer.byteLength(text)>64000)throw Error('单次写入数据过大')
    } else if(['offset','limit','page-size'].includes(name)) {
      if(!Number.isSafeInteger(value)||value<0||name!=='offset'&&(value<1||value>100))throw Error('分页参数无效')
      text=String(value)
    } else {
      if(typeof value!=='string'||!value||value.length>256||/[\u0000-\u001f]/.test(value)||
         value.startsWith('@')||value.startsWith('-')||name.endsWith('-id')&&!validId.test(value))throw Error('参数无效')
      text=value
    }
    result.push('--'+name,text)
  }
  return result
}

const structureFlags={'+table-create':['name','fields','views'], '+field-create':['table-id','json']}
export const baseCatalog=(business=false)=>({read:Object.keys(baseReads),write:[...Object.keys(baseWrites),...(business?Object.keys(structureFlags):[])],
  ...(business?{discovery:'lark_business',help:'使用 help 查官方业务命令和参数'}:{})})

export async function linkedBaseCreateRequest({original,link,cli,check,action,options}) {
  const r=linkedResources(original)[link]
  if (!Number.isSafeInteger(link)||!r||!['wiki','base'].includes(r.kind)||r.sheet||r.range||r.anchor)
    throw Error('请选本人消息里的多维表格链接')
  if (!Object.hasOwn(structureFlags,action)||!options||Array.isArray(options)||typeof options!=='object'||
    Object.keys(options).some(k=>!structureFlags[action].includes(k)))throw Error('建表或建字段的参数无效')
  await check('office-business')
  let key=r.key
  if(r.kind==='wiki'){
    const {node}=await cli(['api','GET','/open-apis/wiki/v2/spaces/get_node','--as','user','--params',JSON.stringify({token:key})])
    if(node?.obj_type!=='bitable'||!validId.test(node.obj_token))throw Error('知识库链接未指向多维表格')
    key=node.obj_token
  }
  return {mode:'run',command:['base',action],options:{...options,'base-token':key}}
}

// Resource resolution and grants stay above the native CLI. The same executor can serve any H runtime.
export async function runTenantBase({action,options,original,link,cli,check,owner,messageId,createDirectory}) {
  const updating=Object.hasOwn(baseWrites,action)
  const allowed=updating?baseWrites[action]:Object.hasOwn(baseReads,action)?baseReads[action]:null
  if(!allowed||!options||typeof options!=='object'||Array.isArray(options)||!Number.isSafeInteger(link)||link<0)throw Error('未知的多维表格命令或参数')
  const creating=action==='+record-upsert' && !Object.hasOwn(options,'record-id')
  let businessKey
  if (creating && Object.hasOwn(options,'create-key')) {
    const {'create-key':key,...rest}=options
    if(typeof key!=='string'||!key.trim()||key.length>160||/[\u0000-\u001f]/.test(key))throw Error('新增业务键无效')
    businessKey=key.trim()
    options=rest
  }
  const argv=flags(options,allowed)
  const resource=linkedResources(original)[link]
  if(!resource||!['wiki','base'].includes(resource.kind)||resource.anchor||resource.sheet||resource.range)throw Error('找不到原消息里的多维表格')
  const scope=updating?'office-base-write':'linked-office-read'
  async function run(argv){await check(scope);return cli(argv)}
  let key=resource.key
  if(resource.kind==='wiki'){
    const {node}=await run(['api','GET','/open-apis/wiki/v2/spaces/get_node','--as','user','--params',JSON.stringify({token:key})])
    if(node?.obj_type!=='bitable'||!validId.test(node.obj_token))throw Error('知识库目标不是多维表格')
    key=node.obj_token
  }
  // Only an explicit whole-Base business grant can traverse a dashboard to its source tables.
  if(resource.table || resource.view) await check('office-base-write')
  const call=(cmd,tail)=>run(['base',cmd,'--base-token',key,'--as','user','--format','json',...tail])
  if(!updating)return {verified:true,domain:'base',action,data:await call(action,argv)}
  if(action==='+record-upsert' && (!options['table-id']||!options.json||Array.isArray(options.json)))throw Error('需要表 ID 和非空字段对象')
  let ids=[]
  if(action==='+record-batch-update'){
    const rows=options.json?.records??options.json
    if(!options['table-id']||!Array.isArray(rows)||!rows.length||rows.length>25 ||
      rows.some(v=>!v||typeof v.record_id!=='string'||!validId.test(v.record_id)||!v.fields||typeof v.fields!=='object'))throw Error('批量更新须包含 1–25 个已存在的记录 ID 和字段')
    ids=rows.map(v=>v.record_id)
  }
  if(action==='+dashboard-block-update' && (!options['dashboard-id']||!options['block-id']||!(options.name||options['data-config'])))throw Error('图表更新需要仪表盘、组件及变更内容')
  if(action==='+record-upsert' && !creating)ids=[options['record-id']]
  async function readback(){
    if(!ids.length)return call('+dashboard-block-get',['--dashboard-id',options['dashboard-id'],'--block-id',options['block-id']])
    const records=[]
    for(const id of ids)records.push(await call('+record-get',['--table-id',options['table-id'],'--record-id',id]))
    return records
  }
  let receipt
  if (creating) {
    await check(scope)
    const result=await createTenantRecord({owner,messageId,base:key,table:options['table-id'],
      fields:options.json,businessKey,directory:createDirectory,post:()=>call(action,argv)})
    if(!result.recordId || result.verified===false) return {...result,domain:'base',action}
    ids=[result.recordId]
    receipt={created:true,record_id:result.recordId}
  } else {
    await readback()
    receipt=await call(action,argv)
  }
  const expected=action==='+record-upsert'?[options.json]:options.json?.records?.map(r=>r.fields)??(Array.isArray(options.json)?options.json.map(r=>r.fields):[])
  const subset=(actual,want)=>{
    if(isDeepStrictEqual(actual,want))return true
    if(typeof want==='string'&&Array.isArray(actual)&&actual.every(r=>typeof r?.text==='string'))return actual.map(r=>r.text).join('')===want
    if(!want||typeof want!=='object'||!actual||typeof actual!=='object'||Array.isArray(actual)!==Array.isArray(want))return false
    return Object.entries(want).every(([k,v])=>Object.hasOwn(actual,k)&&subset(actual[k],v))
  }
  let after
  for(let attempt=0;attempt<5;attempt++){
    if(attempt)await delay(attempt*250)
    try { after=await readback() }
    catch (err) {
      if (!creating) throw err
      await check(scope)
      continue
    }
    if(ids.length){
      if(after.every((data,i)=>{
        const pos=data.record_id_list?.indexOf(ids[i])
        if(pos==null||pos<0||!Array.isArray(data.fields)||!Array.isArray(data.data?.[pos]))return false
        const values=data.data[pos]
        return Object.entries(expected[i]).every(([key,want])=>{
          let col=data.fields.indexOf(key)
          if(col<0)col=(data.field_id_list||[]).indexOf(key)
          if(col<0)return false
          const actual=values[col]
          if(data.field_type_list?.[col]==='select' && typeof want==='string' && Array.isArray(actual))
            return actual.length===1 && actual[0]===want
          if(Array.isArray(want) && (!Array.isArray(actual) || actual.length!==want.length))return false
          return subset(actual,want)
        })
      }))return {verified:true,domain:'base',action,receipt,readback:after}
    }else{
      const block=after.block||after
      if(block.block_id===options['block-id']&&(!options.name||block.name===options.name)&&
        (!options['data-config']||subset(block.data_config,options['data-config'])))return {verified:true,domain:'base',action,receipt,readback:after}
    }
  }
  return {verified:false,writeAccepted:true,domain:'base',action,receipt,message:'飞书已接受写入，回读尚未与目标值一致。请先查询原对象。',readback:after}
}
