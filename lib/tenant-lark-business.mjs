import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdir,mkdtemp,readFile,rename,rm,unlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {promisify} from 'node:util'

const execute=promisify(execFile)
const domains=new Set('approval attendance base calendar contact docs drive im mail markdown mindnotes minutes note okr sheets slides task vc whiteboard wiki'.split(' '))
const namespaces=new Set([...domains,'bitable','docx','docs_ai','board','calendar','baike'])
const reserved=new Set(['yes','as','profile','format','jq','help','dry-run','debug','verbose','output','out','file','stdin','print-schema'])
const digest=v=>createHash('sha256').update(v).digest('hex')
const rejected=message=>({verified:false,message})

// Compile using the installed executable, without networking, tenant files, tokens or a host worktree.
// Only the separate audited tenant CLI performs the resulting remote business request.
export async function planLarkBusiness(spec,argv,signal) {
  if(!spec.larkAudit || !spec.larkCliRealHost) throw Error('飞书 CLI 审计不可用')
  const dir=await mkdtemp(path.join(tmpdir(),'h-lark-plan-'))
  try{
    const config=path.join(dir,'config.json')
    await writeFile(config,JSON.stringify({apps:[{appId:'cli_local_planner',appSecret:'offline-placeholder',brand:'feishu',users:[]}]}),{mode:0o600})
    const flags=['--unshare-all','--die-with-parent','--new-session','--clearenv','--ro-bind',spec.larkCliRealHost,'/cli',
      '--ro-bind',config,'/home/plan/.lark-cli/config.json','--tmpfs','/tmp','--chdir','/tmp','--setenv','HOME','/home/plan','--','/cli']
    const {stdout}=await execute(spec.bwrapBin,[...flags,...argv],{timeout:15000,maxBuffer:512*1024,signal,env:{PATH:'/usr/bin:/bin'}})
    return stdout
  } finally {await rm(dir,{recursive:true,force:true})}
}

function optionsFor(flags) {
  if(!flags||Array.isArray(flags)||typeof flags!=='object'||Object.keys(flags).length>40)return null
  const result=[]
  for(const [key,val] of Object.entries(flags)){
    if(!/^[a-z][a-z0-9-]*$/.test(key)||reserved.has(key)||key.endsWith('-file'))return null
    if(val===true){result.push('--'+key);continue}
    if(val==null || typeof val==='string' && (val.startsWith('@')||val==='-'||val.includes('\0')))return null
    const text=typeof val==='object'?JSON.stringify(val):String(val)
    if(text.length>54000)return null
    result.push('--'+key+'='+text)
  }
  return result
}

function remoteRequest(req) {
  if(!req||Object.keys(req).some(k=>!['method','url','body','params'].includes(k))||
      !['GET','POST','PUT','PATCH','DELETE'].includes(req.method)||typeof req.url!=='string'||
      /[\\#\s{}<>]|%(?:2f|5c|2e|25)/i.test(req.url))return null
  const u=new URL(req.url,'https://open.feishu.cn')
  if(u.origin!=='https://open.feishu.cn'||u.username||u.password||!/^\/open-apis\/[a-z0-9_]+\/v[0-9]+\//.test(u.pathname)||
    !namespaces.has(u.pathname.split('/')[2])||/(?:^|\/)\.\.(?:\/|$)/.test(req.url))return null
  if(req.params!==undefined && (!req.params||Array.isArray(req.params)||typeof req.params!=='object'))return null
  const params={...req.params}
  for(const [k,v] of u.searchParams){if(Object.hasOwn(params,k))return null;params[k]=v}
  const args=['api',req.method,u.pathname,'--as','user']
  if(Object.keys(params).length)args.push('--params',JSON.stringify(params))
  if(req.body!==undefined){if(!req.body||typeof req.body!=='object')return null;args.push('--data',JSON.stringify(req.body))}
  return args
}

// The raw Drive command writes v1. The official read-back shortcut uses v2.
const labelHelp='已获用户授权调整密级时，先用 drive metas batch_query 查询 sec_label_name，用 drive +secure-label-list 取得本人租户的“外部受控”ID，按需用 drive +secure-label-update 设置 label-id。确认密级后再开启外分享。'
const shareHelp='仅支持开启外分享。options 可写为 {"token":"实际文件token","type":"sheet","data":{"external_access":true}}。知识库节点请用底层 obj_token 和 obj_type。写入后自动回读，不修改链接可见性或协作者。'+labelHelp
function externalAccessOptions(options){
  if(!options || typeof options!=='object' || Array.isArray(options))return
  const keys=Object.keys(options).sort().join(',')
  if(keys!=='data,token,type' && keys!=='data,params')return
  let {params,data}=options
  try{
    if(typeof params==='string')params=JSON.parse(params)
    if(typeof data==='string')data=JSON.parse(data)
  }catch{return}
  if(keys==='data,params' && (!params || Object.keys(params).sort().join(',')!=='token,type'))return
  const {token,type}=params??options
  if(typeof token!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(token)||
     !['doc','docx','sheet','bitable','file','mindnote','minutes','slides'].includes(type))return
  if(!data || Object.keys(data).length!==1 || !(data.external_access===true || data.external_access_entity==='open'))return
  return {token,type,data:{external_access:true}}
}

export async function runLarkBusiness({request,plan,cli,check,confirm,directory,origin}){
  await check()
  if(!request||!['help','preview','run'].includes(request.mode))return rejected('需要 help、preview 或 run')
  const {command,mode}=request
  if(!Array.isArray(command)||command.length>3||!command.every(s=>typeof s==='string'&&/^\+?[a-z][a-z0-9_.-]{0,100}$/.test(s))||
      command.length && !domains.has(command[0]))return rejected('请选择官方飞书业务域')
  if(!command.length)return mode==='help'?{verified:true,domains:[...domains]}:rejected('请选择命令')
  const help=await plan([...command,'--help'])
  const share=command.join(' ')==='drive permission.public patch'
  const relabel=command.join(' ')==='drive +secure-label-update'
  if(mode==='help')return {verified:true,help:(share?shareHelp+'\n':'')+help.slice(0,40000),truncated:help.length>40000}
  // Some CLI builds append confirmation instructions to this command's risk line.
  const risk=share ? /^Risk:[ \t]*(high-risk-write)(?:[ \t]+\([^\r\n]*\))?[ \t]*$/m.exec(help)?.[1]
    : /^Risk:\s*(read|write|high-risk-write)\s*$/m.exec(help)?.[1]
  const flags=share?externalAccessOptions(request.options):request.options??{}
  if(share&&!flags)return rejected(shareHelp)
  const opts=optionsFor(flags)
  if(!risk||!opts)return rejected('无法核对命令风险或参数，请查看官方 help')
  const out=JSON.parse(await plan([...command,...opts,'--as','user','--dry-run']))
  const calls=out.data?.api
  if(out.ok!==true||out.identity!=='user'||out.dry_run!==true||!Array.isArray(calls)||calls.length!==1)
    return rejected('该快捷命令没有单步远程计划，请用 help 选择对应的单步业务命令')
  if(share){
    const call=calls[0]
    if(call?.method!=='PATCH'||call.url!=='/open-apis/drive/v1/permissions/'+flags.token+'/public'||
       JSON.stringify(call.params)!==JSON.stringify({type:flags.type})||JSON.stringify(call.body)!==JSON.stringify(flags.data))
      return rejected('外分享计划与目标文件或开关不符，未执行')
  }
  const args=remoteRequest(calls[0])
  if(!args)return rejected('此请求包含本地操作或无法核对的远程地址')
  if(mode==='preview')return {verified:true,risk,plan:calls}
  if(command[0]==='im'&&risk!=='read')return rejected('飞书发送请走已绑定私聊的投递工具')
  if(risk==='read'&&['PATCH','PUT','DELETE'].includes(args[1]))return rejected('请求方法与官方风险标识不一致')
  const writing=risk!=='read'
  const receipt=writing?path.join(directory,'lark-business-'+digest(JSON.stringify([origin,args]))+'.json'):null
  if(writing){
    await mkdir(directory,{recursive:true,mode:0o700})
    try {return JSON.parse(await readFile(receipt,'utf8'))} catch(e){if(e.code!=='ENOENT')throw e}
    if((relabel||risk==='high-risk-write'||args[1]==='DELETE'||/\/(permissions|collaborators|roles)(?:\/|$)/.test(args[2])) &&
      !(await confirm({command,risk,plan:calls})))return rejected('本人未确认该项高风险操作')
  }
  await check()
  const pending=rejected('此写入已发起，结果待查。请回读目标对象，避免重复提交')
  if(writing){
    try {await writeFile(receipt,JSON.stringify(pending),{flag:'wx',mode:0o600})}
    catch(e){if(e.code==='EEXIST')return pending;throw e}
  }
  let result
  try {
    result={verified:true,kind:writing?'remote_write_receipt':'remote_read',data:await cli(args)}
  } catch(error) {
    if(error.code==='H_LARK_PERMISSION_REQUIRED'){
      if(writing)await unlink(receipt)
      throw error
    }
    if(share && error.providerCode===91011){
      // A rejected PATCH made no change. An explicit retry after relabelling is safe.
      await unlink(receipt)
      return {...rejected('飞书文档安全标签禁止外分享（91011）。'+labelHelp),kind:'external_access_blocked',providerCode:91011}
    }
    if(!relabel || error.providerCode!==1063013)return writing?pending:rejected('飞书查询未成功，请核对目标、参数和本人飞书权限')
    result={...rejected('飞书要求在原文档完成密级审批（1063013）。请记录待审批并继续处理其他文档，不要反复提交。'),kind:'label_approval_required',providerCode:1063013}
  }
  if(share&&result.verified){
    await check()
    try{
      const settings=await cli(['drive','+permission-get-setting','--token',flags.token,'--type',flags.type,'--as','user'])
      const state=settings?.permission_public?.external_access_entity
      result=state==='open'?{verified:true,kind:'external_access_verified',data:settings}
        :{...rejected('飞书回读未确认外分享开启，请核对文档权限和组织策略'),data:settings}
    }catch(error){
      // The PATCH already returned. Keep the receipt even if the read needs another scope.
      if(error.code==='H_LARK_PERMISSION_REQUIRED')throw error
      result=rejected('外分享已提交，回读失败。请用 drive +permission-get-setting 查询，不要重复写入')
    }
  }
  if(Buffer.byteLength(JSON.stringify(result))>92000){delete result.data;result.truncated=true;result.message='响应过大，请按 ID 或小分页回读'}
  if(writing){
    await writeFile(receipt+'.complete',JSON.stringify(result),{mode:0o600})
    await rename(receipt+'.complete',receipt)
  }
  await check()
  return result
}
