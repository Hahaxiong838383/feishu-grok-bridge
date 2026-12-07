import { linkedResources } from './antigravity-linked-base.mjs'

const domains = new Set(['base','docs','sheets','wiki'])
const boundFlag = {base:'--base-token',docs:'--doc',sheets:'--spreadsheet-token'}
const readFlags = new Set(['table-id','view-id','field-id','record-id','dashboard-id','block-id','sheet-id','range',
  'offset','limit','page-size','page-token','sort','doc-format','detail','max-depth','start-block-id','end-block-id','keyword','context-before','context-after','revision-id','value-render-option','lang'])
const readAction=/^\+[a-z0-9-]+$/

// The Sheets CLI exposes both lookups through one read-only POST endpoint.
function sheetReadPlan(req,action,key,flags) {
  const workbook=action==='+workbook-info'
  if(!workbook && action!=='+cells-get')return false
  if(req.method!=='POST'||req.url!=='/open-apis/sheet_ai/v2/spreadsheets/'+key+'/tools/invoke_read'||
     req.body?.tool_name!==(workbook?'get_workbook_structure':'get_cell_ranges')||
     typeof req.body.input!=='string')return false
  const input=JSON.parse(req.body.input)
  if(input?.excel_id!==key)return false
  if(workbook)return flags.size===0 && Object.keys(input).length===1
  return flags.size===2 && flags.has('sheet-id') && flags.has('range') &&
    input.sheet_id===flags.get('sheet-id') && Array.isArray(input.ranges) &&
    input.ranges.length===1 && input.ranges[0]===flags.get('range') &&
    Object.keys(input).every(k=>['excel_id','sheet_id','ranges','cell_limit','max_chars'].includes(k))
}

// Validate the actual HTTP plan emitted by the installed official CLI before executing a shortcut.
// Changes within an authorised resource family can use the same H permission across engines.
export async function plannedLarkRead({original,link,argv,cli,check}) {
  await check('linked-office-read')
  if(!Array.isArray(argv)||argv.length<2||argv.length>40||!argv.every(v=>typeof v==='string'&&v.length<=1500))throw Error('参数格式无效')
  const [domain,action,...rest]=argv
  if(!domains.has(domain) || !readAction.test(action) || rest.length%2)throw Error('只接受官方办公资源命令及独立参数')
  const resource=linkedResources(original)[link]
  if(!resource)throw Error('来源不匹配')
  let {kind,key}=resource
  if(kind==='wiki'){
    const {node}=await cli(['api','GET','/open-apis/wiki/v2/spaces/get_node','--as','user','--params',JSON.stringify({token:key})])
    if(!node || !/^[A-Za-z0-9]+$/.test(node.obj_token))throw Error('无法核对本人分享的节点')
    if(domain==='wiki'&&action==='+resolve'&&!rest.length)return {verified:true,kind:node.obj_type,title:node.title}
    kind=node.obj_type;key=node.obj_token
  }
  const actual={base:'base',bitable:'base',sheets:'sheets',sheet:'sheets',doc:'docs',docs:'docs',docx:'docs'}[kind]
  if(domain!==actual)throw Error('飞书资源类型不匹配')
  // A view, range, or block anchor must keep its original restriction.
  if(resource.table||resource.view||resource.sheet||resource.range||resource.anchor)throw Error('该链接限定了范围，请用 read_linked_office；如有底表编辑授权可用带来源的底表命令')
  const seen=new Map()
  for(let i=0;i<rest.length;i+=2) {
    const name=rest[i].replace(/^--/,'')
    if(rest[i]!=='--'+name||!readFlags.has(name)||seen.has(name)||/^[-@]/.test(rest[i+1])||/[\u0000-\u001f/\\]/.test(rest[i+1]))throw Error('参数不属于资料读取')
    seen.set(name,rest[i+1])
  }
  const call=[domain,action,boundFlag[domain],key,...rest,'--as','user','--format','json']
  const plan=await cli([...call,'--dry-run'])
  const paths={base:'/open-apis/base/v3/bases/',sheets:'/open-apis/sheets/v2/spreadsheets/',docs:'/open-apis/docs_ai/v1/documents/'}
  const prefix=paths[domain]+key
  if(!Array.isArray(plan.api)||!plan.api.length||plan.api.length>12)throw Error('CLI 未提供可核对的请求计划')
  for(const req of plan.api){
    if(domain==='sheets' && plan.api.length===1 && sheetReadPlan(req,action,key,seen))continue
    const url=new URL(req.url,'https://open.feishu.cn')
    const p=url.pathname
    if (url.origin!=='https://open.feishu.cn'||!(p===prefix||p.startsWith(prefix+'/'))||/%2f|%5c|%2e/i.test(p)||
       !(req.method==='GET'||(domain==='docs'&&req.method==='POST'&&p===prefix+'/fetch')))throw Error('命令计划不在本人资料只读范围')
  }
  await check('linked-office-read')
  return {verified:true,data:await cli(call),domain,action}
}
