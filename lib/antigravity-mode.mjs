import { randomUUID } from 'node:crypto'
import { seatCardIdentity } from './antigravity-scope-card.mjs'

const labels = new Map([
  ['default', 'Default'], ['accept-edits', 'Accept Edits'], ['plan', 'Plan'], ['turbo', 'Turbo'],
])
const help = '发「执行模式 default」逐项确认，发「执行模式 accept-edits」自动同意工作区编辑，发「执行模式 plan」先做计划，发「执行模式 turbo」查看风险并确认。'
const notReady = '未能核对 Antigravity 执行模式。请稍后发「执行模式」查看当前设置。'

async function exchange(call, identity, mode) {
  const op = mode ? {op:'mode', mode, ...(mode==='turbo' ? {confirmTurbo:true} : {})} : {op:'get'}
  const result = await call({...identity,...op})
  if (result?.ok !== true || !labels.has(result.mode) || (mode && result.mode!==mode)) throw Error(notReady)
  return result.mode
}

// Fetch once per interactive turn. Never reuse a prior Turbo decision when the
// control plane is unavailable or when a different bot is bound to this seat.
export async function readSeatMode({uid, appId, boundOpenId, antigravityEngine}) {
  try {
    return await exchange(antigravityEngine, {uid, appId, actor:boundOpenId})
  } catch {
    throw Error(notReady)
  }
}

// One instance per registered bot. Consume the unmodified text event before
// quoted text, media captions, debounced messages or model prompts are built.
export function createSeatModeCommand({ctx, cred, call, grokCall, now=Date.now}) {
  const grok = ctx.engine === 'grok' && typeof grokCall === 'function'
  const allowed = grok
    ? actor => ctx.kind === 'user' && ctx.executionSite === 'dev198' && ctx.uid && cred?.appId && cred?.openId === actor && !!actor
    : actor => ctx.engine === 'antigravity' && seatCardIdentity(ctx,cred,actor)
  const invoke = grok ? grokCall : call
  const usage = grok ? help.replace('逐项确认','按 CLI 默认策略执行，需交互的操作可能被拒绝') : help
  let pending
  return async function command({message, actor, senderType}) {
    if (!allowed(actor) ||
        senderType!=='user' || message?.chat_type!=='p2p' || !message.chat_id || !message.message_id ||
        (message.message_type || message.msg_type)!=='text' || message.parent_id || message.thread_id ||
        message.root_id || message.is_forwarded || message.forwarded || message.source_message_id ||
        message.mentions?.length) return null
    let content
    try { content=JSON.parse(message.content) } catch { return null }
    if (typeof content?.text!=='string' || content.text.includes('\n')) return null
    const match=/^(?:执行模式|\/mode)(?:[ \t:：]+(.+))?$/i.exec(content.text.trim())
    if (!match) return null
    const arg=(match[1] || '').trim().toLowerCase()
    const mode=arg.replace(/^accept[ _]edits$/,'accept-edits')
    const identity={uid:ctx.uid, appId:cred.appId, actor}
    const confirm=/^确认[ \t]+turbo[ \t]+([a-f0-9]{8})$/.exec(arg)
    try {
      if (confirm) {
        if (!pending || pending.code!==confirm[1] || pending.chat!==message.chat_id ||
            pending.actor!==actor || pending.app!==cred.appId || pending.source===message.message_id ||
            pending.expires<=now()) return '确认码无效或已过期，请重新发「执行模式 turbo」。'
        pending=null
        await exchange(invoke,identity,'turbo')
        return '已开启 Turbo，下一次私聊任务生效。发「执行模式 default」可退出。'
      }
      if (!arg) return '当前执行模式为 '+labels.get(await exchange(invoke,identity))+'。\n'+usage
      if (!labels.has(mode)) return usage
      pending=null
      if (mode==='turbo') {
        const code=randomUUID().slice(0,8)
        pending={code,chat:message.chat_id,actor,app:cred.appId,source:message.message_id,expires:now()+120_000}
        return 'Turbo 自动允许工具、工作流和已授权的飞书操作，包括添加协作者等高风险操作，不再逐项确认。可能执行命令、修改或删除文件。\n如要持续启用，请在 2 分钟内向本私聊发送「执行模式 确认 Turbo '+code+'」。'
      }
      return '已切换到 '+labels.get(await exchange(invoke,identity,mode))+'，下一次私聊任务生效。'
    } catch {
      return grok ? '未能核对 Grok 执行模式，请稍后重试。' : notReady
    }
  }
}

// H asks separately for business writes and private attachments. Use the
// same per-turn mode as ACP without changing the tenant's durable grants.
export function seatActionReview(mode, ask) {
  if (mode!=='turbo') return ask
  return (params,signal)=>!signal.aborted && params.options?.some(o=>o.kind==='allow_once')
}
