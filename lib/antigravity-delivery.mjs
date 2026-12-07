import { constants, createReadStream } from 'node:fs'
import { loadAllCredentials } from './app-registry.mjs'
import { createSafeLarkLogger } from './safe-logger.mjs'
import { chmod, mkdtemp, open, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import net from 'node:net'
import os from 'node:os'
import { buildBwrapArgs, buildSandboxEnv } from './sandbox.mjs'
const exec=promisify(execFile)
const sha=b=>createHash('sha256').update(b).digest('hex')
const one=s=>typeof s==='string' && /^om_[a-zA-Z0-9_-]{8,100}$/.test(s)
const maxFile=24*1024*1024

export function isPersonalSeatRequest(options,config) {
  const ctx=options.seatDelivery
  return Boolean(ctx?.chatType==='p2p' && one(ctx.messageId) && ctx.sender===config.boundOpenId && /^ou_[a-zA-Z0-9_-]+$/.test(ctx.sender) &&
      /^oc_[a-zA-Z0-9_-]+$/.test(options.chatId||'') && options.sessionKey?.startsWith('feishu:dm:'))
}

export async function currentChatDelivery({options, config, workHost, review, signal}) {
  if (!isPersonalSeatRequest(options,config)) throw new Error('Antigravity 仅接受本人席位的飞书私聊任务')
  const ctx=options.seatDelivery
  const id=randomUUID()
  // Keep the real Unix path below Linux's 108-byte limit, even with a full session hash.
  const short='/run/h-agy-rayman-exec-files/'+id
  const spec=config.sandbox
  async function deliver(filename) {
    if (typeof filename!=='string'||!/^([\p{L}\p{N}][\p{L}\p{N} _().-]{0,100})\.(txt|md|csv|json|pdf|png|jpe?g|docx|xlsx|pptx)$/iu.test(filename)) throw Error('文件名不受支持')
    const source=path.join(workHost,'artifacts',filename)
    if(await realpath(source)!==source) throw Error('文件必须来自本次任务')
    const fd=await open(source,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    let bytes
    try {
      const old=await fd.stat({bigint:true})
      if(!old.isFile()||old.nlink!==1n||old.size<=0n||old.size>BigInt(maxFile))throw Error('不能发送此文件')
      // Read at most the inspected size and ensure the file stayed at that version.
      bytes=Buffer.alloc(Number(old.size))
      let offset=0
      while(offset<bytes.length) {
        const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset)
        if(!bytesRead)throw Error('文件正在变化')
        offset+=bytesRead
      }
      const end=await fd.stat({bigint:true})
      if(old.ctimeNs!==end.ctimeNs||old.size!==end.size)throw Error('文件正在变化')
    } finally {await fd.close()}
    const digest=sha(bytes),target=options.chatId
    const key='h-agy-'+sha(JSON.stringify([config.uid,ctx.messageId,target,filename,digest])).slice(0,42)
    const ledger=path.join(workHost,'delivery-'+key+'.json')
    try {
      const old=JSON.parse(await readFile(ledger,'utf8'))
      return {verified:old.verified===true,filename,sha256:digest,message:old.verified?'已核验送达':'已有发送记录，请核对原私聊'}
    } catch(err){if(err.code!=='ENOENT') throw err}
    const temp=await mkdtemp(path.join(os.tmpdir(),'h-agy-send-'))
    try {
      await writeFile(path.join(temp,filename),bytes,{flag:'wx',mode:0o600})
      const bwrap=buildBwrapArgs(spec,{env:buildSandboxEnv(spec)})
      async function cli(args) {
        const out=await exec(spec.bwrapBin,[...bwrap,'--bind',temp,'/tmp/h-delivery','--chdir','/tmp/h-delivery','/opt/node/bin/lark-cli',...args],
          {env:{PATH:'/usr/bin:/bin'},timeout:25000,maxBuffer:500000})
        const body=JSON.parse(out.stdout)
        if(body.ok===false)throw Error('飞书请求未确认')
        return body.data?.data||body.data||body
      }
      const profile=await cli(['auth','status'])
      if(profile.appId!==config.appId || profile.identity!=='user')throw Error('飞书用户身份不匹配')
      const me=await cli(['api','GET','/open-apis/authen/v1/user_info','--as','user'])
      if(me.open_id!==ctx.sender)throw Error('飞书授权人与请求人不一致')
      const chat=await cli(['api','GET','/open-apis/im/v1/chats/'+target,'--as','user'])
      if(chat.chat_mode!=='p2p')throw Error('需要原私聊')
      const message=async mid=>(await cli(['api','GET','/open-apis/im/v1/messages/'+mid,'--as','user'])).items?.find(m=>m.message_id===mid && m.chat_id===target)
      const original=await message(ctx.messageId)
      if(original?.sender?.sender_type!=='user' || original.sender.id!==ctx.sender)throw Error('无法核对本次请求的原私聊')
      if(!await review({sessionId:options.sessionKey,toolCall:{toolCallId:key,title:'以本助手身份发回当前私聊',rawInput:{文件:filename,字节:bytes.length,SHA256:digest}},options:[{kind:'allow_once'}]},signal) || signal.aborted) return {verified:false,message:'未批准发送'}
      await writeFile(ledger,JSON.stringify({verified:false,digest}),{flag:'wx',mode:0o600})
      // Only the trusted H worker accesses this bot's stored credential. The native CLI
      // receives the delivery result on its private socket, never the bot's credential.
      const creds=await loadAllCredentials(process.env,{appId:config.appId,openId:ctx.sender})
      if(creds.length!==1)throw Error('无法唯一确认此助手的飞书身份')
      const [cred]=creds
      const sdk=await import('@larksuiteoapi/node-sdk')
      const bot=new sdk.Client({appId:cred.appId,appSecret:cred.appSecret,appType:sdk.AppType.SelfBuild,
        domain:cred.brand==='lark'?sdk.Domain.Lark:sdk.Domain.Feishu,logger:createSafeLarkLogger(()=>{})})
      const uploaded=await bot.im.file.create({data:{file_type:'stream',file_name:filename,file:createReadStream(path.join(temp,filename))}})
      const fileKey=uploaded?.file_key||uploaded?.data?.file_key
      if(!fileKey)throw Error('飞书未确认文件上传')
      const sent=await bot.im.message.create({params:{receive_id_type:'chat_id'},data:{receive_id:target,
        msg_type:'file',content:JSON.stringify({file_key:fileKey}),uuid:key}})
      const mid=sent?.code===0 && sent.data?.message_id
      if(!one(mid))throw Error('文件发送回执缺失')
      const item=await message(mid)
      const body=JSON.parse(item?.body?.content||'{}')
      if(item?.msg_type!=='file'||item.sender?.id!==config.appId||item.sender?.sender_type!=='app'||body.file_name!==filename||!body.file_key) throw Error('文件送达未确认')
      await cli(['im','+messages-resources-download','--as','user','--message-id',mid,'--file-key',body.file_key,'--type','file','--output','received.bin'])
      if(sha(await readFile(path.join(temp,'received.bin')))!==digest)throw Error('飞书文件回读不一致')
      const checked={verified:true,filename,sha256:digest,messageId:mid}
      await writeFile(ledger,JSON.stringify(checked),{mode:0o600})
      return checked
    } finally {await rm(temp,{recursive:true,force:true})}
  }
  const connections=new Set()
  const server=net.createServer(sock=>{
    connections.add(sock);sock.once('close',()=>connections.delete(sock));sock.on('error',()=>{})
    sock.setTimeout(280000,()=>sock.destroy())
    let buf='',accepted=false
    sock.on('data',chunk=>{
      if(accepted)return
      buf+=chunk.toString()
      if(buf.length>1024){sock.destroy();return}
      if(!buf.includes('\n'))return
      accepted=true
      let args
      try {args=JSON.parse(buf)} catch {sock.destroy();return}
      Promise.resolve().then(()=>deliver(args.filename)).catch(()=>({verified:false,message:'未确认送达，请核对原私聊'}))
        .then(result=>sock.end(JSON.stringify(result)+'\n'))
    })
  })
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(short,resolve)})
    await chmod(short,0o660)
    return {server:{name:'h-private-file',command:'/usr/bin/python3',args:['-IB','/native/h-file.py','/h-file-sockets/'+id,'/work/'+path.basename(workHost)+'/artifacts'],env:[]},
      close:async()=>{server.close();for(const c of connections)c.destroy();await unlink(short).catch(()=>{})}}
  } catch(error){server.close();await unlink(short).catch(()=>{});throw error}
}
