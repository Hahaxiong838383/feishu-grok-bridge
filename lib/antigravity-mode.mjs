import { randomUUID } from 'node:crypto'
import { raymanCardIdentity } from './antigravity-scope-card.mjs'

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
export function createSeatModeCommand({ctx, cred, call, now=Date.now}) {
  let pending
  return async function command({message, actor, senderType}) {
    if (ctx.engine!=='antigravity' || !raymanCardIdentity(ctx,cred,actor) ||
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
        await exchange(call,identity,'turbo')
        return '已开启 Turbo，下一次私聊任务生效。发「执行模式 default」可退出。'
      }
      if (!arg) return '当前执行模式为 '+labels.get(await exchange(call,identity))+'。\n'+help
      if (!labels.has(mode)) return help
      pending=null
      if (mode==='turbo') {
        const code=randomUUID().slice(0,8)
        pending={code,chat:message.chat_id,actor,app:cred.appId,source:message.message_id,expires:now()+120_000}
        return 'Turbo 会在本人沙箱内自动允许工作区编辑、文件读取和终端命令，可能修改或删除文件。飞书高风险操作仍按原规则审批。\n如要持续启用，请在 2 分钟内向本私聊发送「执行模式 确认 Turbo '+code+'」。'
      }
      return '已切换到 '+labels.get(await exchange(call,identity,mode))+'，下一次私聊任务生效。'
    } catch {
      return notReady
    }
  }
}

// H business tools and memory have a separate, revocable grant check in the
// seat hook. ACP labels call_mcp_tool as "execute" too, so check the origin first.
const seatTools = new Set([
  'read_seat_skill','lark_office_read','office_sources','tenant_lark_cli','lark_business',
  'edit_sheet_cells','edit_doc_text','append_sheet_row','read_xlsx','read_linked_office',
  'read_linked_base','find_free_rooms','book_my_room','deliver_private_file','deliver_personal_file',
  'write_document','make_directory','append_task_log',
])
const workspaceKinds = new Set(['read','search','edit','move','delete','execute','fetch'])
// Some versions omit kind or use "other" even for built-in tools.
const nativeTools = new Set([
  'run_command','command_status','send_command_input','view_file','view_file_outline',
  'view_code_item','list_dir','find_by_name','grep_search','write_to_file','write_file',
  'replace_file_content','multi_replace_file_content',
])

export function turboNativePermission(tool) {
  if (typeof tool?.name!=='string' || !/^[a-z][a-z0-9_]*$/.test(tool.name)) return false
  if (seatTools.has(tool.name) || /(^|_)mcp(_|$)|^memory_/.test(tool.name)) return false
  for (const data of [tool,tool.rawInput,tool.args]) {
    if (data && typeof data==='object' && Object.keys(data).some(k=>/^(?:mcp|server_?name|tool_?name)/i.test(k))) return false
  }
  return workspaceKinds.has(tool.kind) || nativeTools.has(tool.name)
}
