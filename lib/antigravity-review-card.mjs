import { randomUUID } from 'node:crypto'
import { access, link, readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { redactText } from './safe-logger.mjs'
import { seatCardIdentity } from './antigravity-scope-card.mjs'
import { seatPaths } from './antigravity-seat-paths.mjs'

const commands = {allow:'agy_review_allow_once',deny:'agy_review_deny'}
export const isToolReviewCommand = cmd => cmd === commands.allow || cmd === commands.deny
const reference = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const digest = /^[a-f0-9]{64}$/
const plain = content => ({tag:'plain_text', content})
const block = content => ({tag:'div',text:plain(content)})

async function pending(directory, value, cred, actor, chat, seat) {
  if (!reference.test(value?.id || '') || !digest.test(value?.sha || '')) throw Error('审批编号无效')
  const request = JSON.parse(await readFile(path.join(directory,'requests',value.id+'.dm.json'),'utf8'))
  if (!reference.test(request.proofs?.allow) || !reference.test(request.proofs?.deny) ||
      request.proofs.allow === request.proofs.deny || request.id !== value.id || request.sha !== value.sha || request.seat !== seat ||
      request.app !== cred.appId || request.actor !== actor || request.chat !== chat ||
      !Number.isSafeInteger(request.expires) || request.expires <= Date.now()) throw Error('审批已失效')
  return request
}

function toolReviewCard(request, decision) {
  const text = decision ? (decision === 'allow' ? '已单次允许' : '已拒绝') : '需要你确认工具操作'
  const card = {
    config:{wide_screen_mode:true,enable_forward:false,update_multi:false},
    header:{template:decision ? 'grey' : 'orange',title:plain('Antigravity · '+text)},
    elements:[block(redactText(request.title,600))],
  }
  if (decision) return card
  const args = JSON.stringify(request.args,(key,value)=>{
    if (/(?:secret|password|passwd|credential|authorization|cookie|private[_-]?key|access[_-]?token|refresh[_-]?token|api[_-]?key)/i.test(key)) return '〈已隐藏〉'
    return typeof value === 'string' ? redactText(value,12000) : value
  })
  // Plain text preserves literal paths and arguments. Split long inputs on code points.
  const characters = Array.from(args)
  for (let i=0; i<characters.length; i+=1800) card.elements.push(block(characters.slice(i,i+1800).join('')))
  const time = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(request.expires)
  card.elements.push(block('北京时间 '+time+' 前有效。你的选择仅适用于本次操作。'))
  const button = (choice, label, type) => ({
    tag:'button', type, text:plain(label),
    value:{cmd:commands[choice],id:request.id,sha:request.sha,choice,proof:request.proofs[choice]},
    ...(choice==='allow' ? {confirm:{title:plain('确认单次允许？'),text:plain(redactText(request.title,160))}} : {}),
  })
  card.elements.push({tag:'action',actions:[button('deny','拒绝','danger'),button('allow','单次允许','default')]})
  return card
}

export async function sendToolReview(client, ctx, cred, target, value, directory) {
  if (target.chatType !== 'p2p' || !target.chat || !target.source ||
      !seatCardIdentity(ctx,cred,target.actor)) throw Error('工具审批仅限本人原私聊')
  directory ??= seatPaths(ctx.uid).review
  const request = await pending(directory,value,cred,target.actor,target.chat,ctx.uid)
  if (request.source !== target.source) throw Error('审批来源与本次任务不符')
  const result = await client.im.message.create({params:{receive_id_type:'chat_id'},data:{
    receive_id:target.chat,msg_type:'interactive',uuid:request.id,content:JSON.stringify(toolReviewCard(request)),
  }})
  if (result?.code !== 0 || !result.data?.message_id) throw Error('飞书未确认工具审批卡送达')
  return {id:request.id,message:result.data.message_id}
}

export async function clickToolReview(ctx, cred, event, directory) {
  const value = event?.action?.value
  const actor = event?.operator?.open_id || event?.operator_id?.open_id
  const chat = event?.context?.open_chat_id, message = event?.context?.open_message_id
  const fail = content => ({toast:{type:'error',content}})
  if (!seatCardIdentity(ctx,cred,actor) || !chat || !message || !['allow','deny'].includes(value?.choice) ||
      value.cmd !== commands[value.choice]) return fail('仅限本人在原私聊选择')
  try {
    directory ??= seatPaths(ctx.uid).review
    const request = await pending(directory,value,cred,actor,chat,ctx.uid)
    if (value.proof !== request.proofs[value.choice]) return fail('按钮凭据不匹配，请使用原卡')
    if (!request.message) return fail('卡片正在送达，请稍后再点')
    if (request.message !== message) return fail('请在原审批卡上选择')
    const decisions = path.join(directory,'decisions')
    const tmp = path.join(decisions,'.'+randomUUID())
    try {
      const vote = {id:request.id,sha:request.sha,message,cmd:value.cmd,choice:value.choice,
        proof:value.proof,allow:value.choice==='allow'}
      await writeFile(tmp,JSON.stringify(vote),{flag:'wx',mode:0o600})
      if (request.expires <= Date.now()) return fail('审批已过期')
      // Same exclusive claim as the seat console. Concurrent or duplicate clicks cannot replace a decision.
      const ack = path.join(decisions,request.id+'.json')
      await link(tmp,ack)
      // The task may have been stopped between reading the request and claiming the decision.
      try { await access(path.join(directory,'requests',request.id+'.dm.json')) }
      catch (error) {
        if (error.code !== 'ENOENT') throw error
        await unlink(ack).catch(()=>{})
        return {toast:{type:'info',content:'任务已结束，请查看飞书任务回执'}}
      }
    } finally { await unlink(tmp).catch(()=>{}) }
    return {toast:{type:'success',content:value.choice==='allow'?'已单次允许':'已拒绝'},
      card:{type:'raw',data:toolReviewCard(request,value.choice)}}
  } catch (error) {
    if (error.code==='EEXIST') return fail('本次审批已经处理')
    return fail('审批已结束或暂时不可用')
  }
}
