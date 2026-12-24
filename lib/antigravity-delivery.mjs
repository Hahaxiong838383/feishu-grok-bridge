import { seatPaths } from './antigravity-seat-paths.mjs'
import { planLarkBusiness, runLarkBusiness } from './tenant-lark-business.mjs'
import { editSheet, editDoc, OfficeEditInputError } from './tenant-lark-edit.mjs'
import { appendSheetRow } from './tenant-lark-sheet.mjs'
import { plannedLarkRead } from './tenant-lark-plan.mjs'
import { baseCatalog, linkedBaseCreateRequest, runTenantBase } from './tenant-lark-office.mjs'
import { currentOfficeMessage, linkedResources } from './antigravity-linked-base.mjs'
import { readLinkedOffice } from './antigravity-linked-office.mjs'
import { readLinkedBase } from './antigravity-linked-base.mjs'
import { roomCalendar } from './antigravity-calendar.mjs'
import { createReadStream } from 'node:fs'
import { loadAllCredentials } from './app-registry.mjs'
import { createSafeLarkLogger } from './safe-logger.mjs'
import { chmod, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import net from 'node:net'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { createTenantLarkCli } from './tenant-lark-cli.mjs'
const exec=promisify(execFile)
const sha=b=>createHash('sha256').update(b).digest('hex')
const one=s=>typeof s==='string' && /^om_[a-zA-Z0-9_-]{8,100}$/.test(s)
const maxFile=24*1024*1024

export function isPersonalSeatRequest(options,config) {
  const ctx=options.seatDelivery
  return Boolean(ctx?.chatType==='p2p' && one(ctx.messageId) && ctx.sender===config.boundOpenId && /^ou_[a-zA-Z0-9_-]+$/.test(ctx.sender) &&
      /^oc_[a-zA-Z0-9_-]+$/.test(options.chatId||'') && options.sessionKey?.startsWith('feishu:dm:'))
}

export async function currentChatDelivery({options, config, budget, checkpoint, workHost, sessionRoot = workHost, review, signal, onPermission}) {
  if (!isPersonalSeatRequest(options,config)) throw new Error('Antigravity 仅接受本人席位的飞书私聊任务')
  const ctx=options.seatDelivery
  const sheetConflicts=new Set()
  let invoked=false
  const id=randomUUID()
  // Keep the real Unix path below Linux's 108-byte limit, even with a full session hash.
  const paths=seatPaths(config.uid)
  const short=path.join(paths.files,id)
  const spec=config.sandbox
  const helper=fileURLToPath(new URL('../ops/antigravity/seat-runtime/personal_documents.py',import.meta.url))
  async function fileOperation(op,args) {
    const child=exec('/usr/bin/python3',['-IB',helper,config.uid,paths.key],{encoding:'buffer',maxBuffer:maxFile+1024,timeout:12000,signal})
    child.child.stdin.on('error',()=>{})
    child.child.stdin.end(JSON.stringify({op,args,workKey:path.basename(workHost),message:ctx.messageId})+'\n')
    return (await child).stdout
  }
  async function enabled(scope) {
    if (signal.aborted || config.executionSite!=='dev198') return false
    return new Promise(resolve=>{
      let response=''
      const peer=net.createConnection(paths.scope)
      peer.setTimeout(1800,()=>peer.destroy())
      peer.on('connect',()=>peer.end(JSON.stringify({op:'check',scope})+'\n'))
      peer.on('data',d=>{response+=d.toString();if(response.length>512)peer.destroy()})
      peer.on('error',()=>resolve(false))
      peer.on('close',()=>{try{const r=JSON.parse(response);resolve(!signal.aborted && r.ok===true && r.data?.enabled===true)}catch{resolve(false)}})
    })
  }
  async function document(op,args) {
    const scope=op==='append_task_log'?'task-log-append':'personal-documents'
    if (!await enabled(scope) || signal.aborted) return {verified:false,message:'请在本人授权卡勾选对应范围并确认'}
    const result=JSON.parse(await fileOperation(op,args))
    return {verified:true,...result}
  }
  let denied
  const call=createTenantLarkCli(spec,signal,{onPermission:error=>{denied ||= error}})
  const seatCli=(...args)=>{if(denied)throw denied;return call(...args)}
  const message=async mid=>(await seatCli(['api','GET','/open-apis/im/v1/messages/'+mid,'--as','user'])).items?.find(m=>m.message_id===mid && m.chat_id===options.chatId)
  async function verifyOwner() {
    const profile=await seatCli(['auth','status'])
    if(profile.appId!==config.appId)throw Error('飞书用户身份不匹配')
    const me=await seatCli(['api','GET','/open-apis/authen/v1/user_info','--as','user'])
    if(me.open_id!==ctx.sender)throw Error('飞书授权人与请求人不一致')
    const chat=await seatCli(['api','GET','/open-apis/im/v1/chats/'+options.chatId,'--as','user'])
    if(chat.chat_mode!=='p2p')throw Error('需要原私聊')
    const original=await message(ctx.messageId)
    if(original?.sender?.sender_type!=='user' || original.sender.id!==ctx.sender)throw Error('无法核对本次请求的原私聊')
    return original
  }
  async function officeMessage(source) {
    const original=await verifyOwner()
    if (source==='current') return currentOfficeMessage(original,ctx.messageIds,message)
    if (!one(source)) throw Error('来源无效')
    const selected=await message(source)
    if (selected?.sender?.sender_type!=='user' || selected.sender.id!==ctx.sender) throw Error('原消息不属于本人')
    return selected
  }
  async function deliver(filename,personalPath=null) {
    if (typeof filename!=='string'||!/^([\p{L}\p{N}][\p{L}\p{N} _().-]{0,100})\.(txt|md|csv|json|pdf|png|jpe?g|docx|xlsx|pptx)$/iu.test(filename)) throw Error('文件名不受支持')
    const bytes=personalPath===null ? await fileOperation('artifact_bytes',{filename})
      : await fileOperation('attachment_bytes',{path:personalPath})
    const digest=sha(bytes),target=options.chatId
    const key='h-agy-'+sha(JSON.stringify([config.uid,ctx.messageId,target,filename,digest])).slice(0,42)
    const ledger=path.join(sessionRoot,'delivery-'+key+'.json')
    try {
      const old=JSON.parse(await readFile(ledger,'utf8'))
      return {verified:old.verified===true,filename,sha256:digest,message:old.verified?'已核验送达':'已有发送记录，请核对原私聊'}
    } catch(err){if(err.code!=='ENOENT') throw err}
    const temp=await mkdtemp(path.join(os.tmpdir(),'h-agy-send-'))
    try {
      await writeFile(path.join(temp,filename),bytes,{flag:'wx',mode:0o600})
      await verifyOwner()
      const automatic=await enabled('private-attachment')
      if ((!automatic && !await review({sessionId:options.sessionKey,toolCall:{toolCallId:key,title:'以本助手身份发回当前私聊',rawInput:{文件:filename,字节:bytes.length,SHA256:digest}},options:[{kind:'allow_once'}]},signal)) || signal.aborted) return {verified:false,message:'未批准发送'}
      await writeFile(ledger,JSON.stringify({verified:false,digest}),{flag:'wx',mode:0o600})
      // Only the trusted H worker accesses this bot's stored credential. The native CLI
      // receives the delivery result on its private socket, never the bot's credential.
      const creds=await loadAllCredentials(process.env,{appId:config.appId,openId:ctx.sender})
      if(creds.length!==1)throw Error('无法唯一确认此助手的飞书身份')
      const [cred]=creds
      const sdk=await import('@larksuiteoapi/node-sdk')
      const bot=new sdk.Client({appId:cred.appId,appSecret:cred.appSecret,appType:sdk.AppType.SelfBuild,
        domain:cred.brand==='lark'?sdk.Domain.Lark:sdk.Domain.Feishu,logger:createSafeLarkLogger(()=>{})})
      if(signal.aborted || (automatic && !await enabled('private-attachment'))) {
        await unlink(ledger);return {verified:false,message:'自动批准已关闭'}
      }
      const uploaded=await bot.im.file.create({data:{file_type:'stream',file_name:filename,file:createReadStream(path.join(temp,filename))}})
      const fileKey=uploaded?.file_key||uploaded?.data?.file_key
      if(!fileKey)throw Error('飞书未确认文件上传')
      if(signal.aborted || (automatic && !await enabled('private-attachment'))) {
        await unlink(ledger);return {verified:false,message:'已停止投递'}
      }
      const sent=await bot.im.message.create({params:{receive_id_type:'chat_id'},data:{receive_id:target,
        msg_type:'file',content:JSON.stringify({file_key:fileKey}),uuid:key}})
      const mid=sent?.code===0 && sent.data?.message_id
      if(!one(mid))throw Error('文件发送回执缺失')
      const item=await message(mid)
      const body=JSON.parse(item?.body?.content||'{}')
      if(item?.msg_type!=='file'||item.sender?.id!==config.appId||item.sender?.sender_type!=='app'||body.file_name!==filename||!body.file_key) throw Error('文件送达未确认')
      await seatCli(['im','+messages-resources-download','--as','user','--message-id',mid,'--file-key',body.file_key,'--type','file','--output','received.bin'],temp)
      if(sha(await readFile(path.join(temp,'received.bin')))!==digest)throw Error('飞书文件回读不一致')
      const checked={verified:true,filename,sha256:digest,messageId:mid}
      await writeFile(ledger,JSON.stringify(checked),{mode:0o600})
      return checked
    } finally {await rm(temp,{recursive:true,force:true})}
  }
  async function dispatch(req) {
    if (denied) throw denied
    if (!req || typeof req!=='object' || Array.isArray(req) || signal.aborted) throw Error('请求无效')
    if (Object.keys(req).length===1 && Object.hasOwn(req,'filename')) return deliver(req.filename)
    if (Object.keys(req).length!==2 || !Object.hasOwn(req,'op') || !req.args || typeof req.args!=='object' || Array.isArray(req.args)) throw Error('请求无效')
    const checkScope=async scope=>{
      if (!await enabled(scope)) throw Error('本人席位当前未启用此业务范围')
    }
    if (req.op==='read_xlsx') {
      await checkScope('xlsx-read')
      await verifyOwner()
      const tool=fileURLToPath(new URL('../ops/antigravity/seat-runtime/read_xlsx.py',import.meta.url))
      const child=exec('/usr/bin/python3',['-IB',tool],{encoding:'utf8',maxBuffer:128*1024,timeout:25000,signal})
      child.child.stdin.on('error',()=>{})
      child.child.stdin.end(JSON.stringify({directory:path.join(workHost,'inputs'),args:JSON.parse(req.args.request)}))
      const content=JSON.parse((await child).stdout)
      await checkScope('xlsx-read')
      return {verified:true,...content}
    }
    const business=async request=>{
      const check=()=>checkScope('office-business')
      await check()
      await verifyOwner()
      if(Buffer.byteLength(JSON.stringify(request))>64000) throw Error('单次飞书请求过大')
      const result=await runLarkBusiness({request,check,cli:seatCli,plan:args=>planLarkBusiness(spec,args,signal),
        directory:path.join(os.homedir(),'.local/state/h-agy-execution/lark-business',config.uid),
        origin:[config.uid,config.appId,ctx.sender,options.chatId,ctx.messageId],
        confirm:details=>review({sessionId:options.sessionKey,toolCall:{toolCallId:randomUUID(),title:'确认飞书高风险业务操作',rawInput:details},options:[{kind:'allow_once'}]},signal)})
      const receipt=budget && request.mode==='run' ? budget.receipt(result) : result
      return checkpoint ? checkpoint.record(request,receipt) : receipt
    }
    if (req.op==='lark_business') return business(JSON.parse(req.args.request))
    if (req.op==='office_sources') {
      await checkScope('linked-office-read')
      await verifyOwner()
      const result=await seatCli(['api','GET','/open-apis/im/v1/messages','--as','user','--params',JSON.stringify({
        container_id_type:'chat',container_id:options.chatId,page_size:50,sort_type:'ByCreateTimeDesc'
      })])
      const sources=[]
      for(const m of result.items||[]) {
        if(m.sender?.sender_type!=='user'||m.sender.id!==ctx.sender||m.chat_id!==options.chatId)continue
        const links=linkedResources(m)
        if(links.length)sources.push({source:m.message_id,time:m.create_time,links:links.map(({kind,table,view,sheet})=>({kind,table,view,sheet}))})
      }
      await checkScope('linked-office-read')
      return {verified:true,sources,catalog:baseCatalog(await enabled('office-business'))}
    }
    if (req.op==='edit_sheet_cells' || req.op==='edit_doc_text') {
      const isSheet=req.op==='edit_sheet_cells'
      await checkScope(isSheet?'office-sheet-edit':'office-doc-edit')
      const {source,link,request}=req.args
      if(!/^(0|[1-9]\d*)$/.test(link)) throw Error('链接序号无效')
      const input={original:await officeMessage(source),link:Number(link),request:JSON.parse(request),
        cli:seatCli,check:checkScope,messageId:ctx.messageId}
      try {
        return await (isSheet?editSheet(input):editDoc(input))
      } catch (err) {
        if(err instanceof OfficeEditInputError) return {verified:false,status:'invalid_request',message:err.message}
        throw err
      }
    }
    if (req.op==='append_sheet_row') {
      await checkScope('office-sheet-append')
      const {source,link,request}=req.args
      const original=await officeMessage(source)
      const result=await appendSheetRow({original,link:Number(link),request:JSON.parse(request),cli:seatCli,
        owner:[config.uid,config.appId,ctx.sender],check:checkScope})
      if (result.status==='conflict') sheetConflicts.add(result.range)
      return result
    }
    if (req.op==='tenant_lark_cli' || req.op==='lark_office_read') {
      const a=req.args
      const original=await officeMessage(a.source)
      const source={original,link:Number(a.link),cli:seatCli,check:checkScope}
      if (req.op==='tenant_lark_cli' && ['+table-create','+field-create'].includes(a.action)) {
        if (!await enabled('office-business')) return {verified:false,message:'请在原私聊授权卡开启「本人飞书业务命令」，即可建表、建字段。'}
        const request=await linkedBaseCreateRequest({...source,action:a.action,options:JSON.parse(a.options)})
        return business(request)
      }
      const result=req.op==='lark_office_read' ? await plannedLarkRead({...source,argv:JSON.parse(a.argv)})
        : await runTenantBase({...source,action:a.action,options:JSON.parse(a.options),
          owner:[config.uid,config.appId,ctx.sender,options.chatId],messageId:ctx.messageId})
      if(Buffer.byteLength(JSON.stringify(result))>118000)return {verified:false,message:'结果超出页大小，请减少每页数量后读取并核对'}
      return result
    }
    if (req.op==='read_seat_skill') return {verified:await enabled('seat-skills-read')}
    if (req.op==='read_linked_base' || req.op==='read_linked_office') {
      const office=req.op==='read_linked_office'
      const check=async()=>{if (!await enabled('linked-office-read') && (office || !await enabled('linked-base-read'))) throw Error('请开启本条私聊多维表格只读权限')}
      await check()
      try {
        const {source='current',...args}=req.args
        if (!office && source!=='current') throw Error('来源无效')
        const original=await officeMessage(source)
        const result=await (office ? readLinkedOffice : readLinkedBase)({args,original,cli:seatCli,check})
        await check()
        if (Buffer.byteLength(JSON.stringify(result))>120000) return {verified:false,message:'此页内容超出席位可读大小'}
        return {verified:true,...result}
      } catch {return {verified:false,message:'未能核对消息链接、分页或飞书读取权限'}}
    }
    if (req.op==='find_free_rooms' || req.op==='book_my_room') {
      return roomCalendar({op:req.op,args:req.args,cli:seatCli,verifyOwner,enabled,signal,
        origin:[config.uid,config.appId,ctx.sender,options.chatId,ctx.messageId]})
    }
    if (req.op==='deliver_personal_file' && Object.keys(req.args).length===1 && typeof req.args.path==='string') {
      return deliver(path.posix.basename(req.args.path),req.args.path)
    }
    if (!['write_document','make_directory','append_task_log'].includes(req.op)) throw Error('未知操作')
    return document(req.op,req.args)
  }
  const connections=new Set(), pending=new Set()
  const server=net.createServer(sock=>{
    connections.add(sock);sock.once('close',()=>connections.delete(sock));sock.on('error',()=>{})
    sock.setTimeout(280000,()=>sock.destroy())
    sock.setEncoding('utf8')
    let buf='',accepted=false
    sock.on('data',chunk=>{
      if(accepted)return
      buf+=chunk.toString()
      if(Buffer.byteLength(buf)>640*1024){sock.destroy();return}
      if(!buf.includes('\n'))return
      accepted=true
      let args
      try {args=JSON.parse(buf)} catch {sock.destroy();return}
      invoked=true
      const job=Promise.resolve().then(()=>dispatch(args)).then(result=>{
        if(!checkpoint || !result?.verified || args.op==='lark_business' || args.op==='tenant_lark_cli')return result
        return checkpoint.record({mode:'run',command:[args.op||'deliver_private_file'],options:args.args||args},result)
      }).catch(()=>({verified:false,message:'操作未确认，请核对授权、路径或原私聊记录'}))
        .then(result=>{
          if (denied) onPermission?.(denied)
          if(!sock.destroyed)sock.end(JSON.stringify(result)+'\n')
        }).finally(()=>pending.delete(job))
      pending.add(job)
    })
  })
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(short,resolve)})
    await chmod(short,0o660)
    return {get invoked(){return invoked},sheetConflicts,server:{name:'h-private-file',command:'/usr/bin/python3',args:['-IB','/native/h-file.py','/h-file-sockets/'+id,'/work/'+path.basename(workHost)+'/artifacts'],env:[]},
      close:async()=>{server.close();for(const c of connections)c.destroy();await unlink(short).catch(()=>{});await Promise.allSettled([...pending])}}
  } catch(error){server.close();await unlink(short).catch(()=>{});throw error}
}
