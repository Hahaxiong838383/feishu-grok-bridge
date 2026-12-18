import net from 'node:net'
import { validAgyTenantId } from '../control-plane/lib/antigravity-tenant-id.mjs'
import { seatPaths } from './antigravity-seat-paths.mjs'

const command = 'agy_scope'
export const scopeCardCommand = command

export function seatCardIdentity(ctx, cred, actor) {
  return ctx?.kind === 'user' && validAgyTenantId(ctx.uid) && ctx.executionSite === 'dev198' &&
    Boolean(cred?.appId && cred?.openId && actor === cred.openId)
}

function broker(uid,request) {
  return new Promise((resolve,reject) => {
    const socket = net.createConnection(seatPaths(uid).scope)
    let reply = ''
    socket.setTimeout(2000, () => socket.destroy(new Error('席位响应超时')))
    socket.on('error', reject)
    socket.on('connect', () => socket.end(JSON.stringify(request)+'\n'))
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      reply += chunk
      if (reply.length > 8192) socket.destroy(new Error('席位响应无效'))
    })
    socket.on('end', () => {
      try {
        const result = JSON.parse(reply)
        if (!result.ok) throw new Error('请在本人私聊发送「自动批准」获取新卡')
        resolve(result.data)
      } catch (error) {reject(error)}
    })
  })
}

export function scopeCard(state) {
  const button = (action, label, type='default') => ({
    tag:'button', text:{tag:'plain_text',content:label}, type,
    value:{cmd:command,nonce:state.nonce,action},
  })
  const row = actions => ({tag:'action',actions})
  const labels = Object.entries(state.choices)
  const selected = labels.map(([id,[tool,label]]) =>
    button(id,(state.selected.includes(id)?'☑ ':'☐ ')+tool+' · '+label))
  return {
    config:{wide_screen_mode:true,enable_forward:false,update_multi:false},
    header:{template:'blue',title:{tag:'plain_text',content:'Antigravity 自动批准'}},
    elements:[
      {tag:'div',text:{tag:'plain_text',content:'当前'+(state.active.length?'已开启：'+state.active.map(id=>state.choices[id][1]).join('、'):'已关闭')+
        '。可一次全选并开启，也可逐项勾选后确认并开启。已弹出的请求仍需单次处理。卡片有效 15 分钟。'}},
      ...Array.from({length:Math.ceil(selected.length/3)}, (_,i)=>row(selected.slice(i*3,i*3+3))),
      row([button('enable_all','全选并开启','primary'),button('confirm','确认所选并开启'),button('off','一键关闭')]),
    ],
  }
}

export async function sendScopeCard(client, {uid,...identity}, call=request=>broker(uid,request)) {
  const state=await call({op:'issue',...identity})
  const result=await client.im.message.create({params:{receive_id_type:'chat_id'},data:{
    receive_id:identity.chat,msg_type:'interactive',content:JSON.stringify(scopeCard(state)),
  }})
  const message=result?.data?.message_id
  if (result?.code!==0 || !message) throw new Error('飞书未确认授权卡送达')
  await call({op:'bind',...identity,nonce:state.nonce,message})
  return message
}

export async function clickScopeCard(ctx, cred, event, call=request=>broker(ctx.uid,request)) {
  const actor=event?.operator?.open_id || event?.operator_id?.open_id
  const chat=event?.context?.open_chat_id, message=event?.context?.open_message_id
  const value=event?.action?.value
  if (!seatCardIdentity(ctx,cred,actor) || !chat || !message || value?.cmd!==command ||
      !/^[a-f0-9]{40}$/.test(value.nonce || '')) return {toast:{type:'error',content:'仅限本人原私聊卡片'}}
  try {
    const state=await call({op:'click',app:cred.appId,actor,chat,message,nonce:value.nonce,action:value.action})
    return {toast:{type:'success',content:['confirm','enable_all'].includes(value.action)?'授权已生效':value.action==='off'?'自动批准已关闭':'已更新勾选'},
      card:{type:'raw',data:scopeCard(state)}}
  } catch {
    return {toast:{type:'error',content:'卡片已失效或未勾选范围，请发送「自动批准」获取新卡'}}
  }
}
