import net from 'node:net'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { StringDecoder } from 'node:string_decoder'

const limit = 2 * 1024 * 1024
const sidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

// Never select an ambiguous ID or turn a one-shot choice into persistent consent.
function singleOption(options,kind) {
  if (!Array.isArray(options)) return
  const matches=options.filter(o=>o?.kind===kind)
  if (matches.length!==1) return
  const id=matches[0].optionId
  if (typeof id==='string' && id.trim() && options.filter(o=>o?.optionId===id).length===1) return id
}

// The gateway waits for at least max(rpcMs, estimated task time + grace).
// Reserve two minutes below both its envelope and the 45 minute seat service limit.
const minute=60000
export function createSeatBudget(timeoutMs,{
  now=Date.now, maxMs=Number(process.env.GROK_TIMEOUT_MAX_MS)||45*minute,
  rpcMs=Number(process.env.H_RUNNER_RPC_TIMEOUT_MS)||40*minute,
}={}) {
  const start=now()
  const limit=start+Math.min(43*minute,maxMs,Math.max(timeoutMs,rpcMs-2*minute))
  let deadline=Math.min(limit,start+timeoutMs)
  function progress() {
    const t=now()
    if(t<deadline)deadline=Math.min(limit,Math.max(deadline,t+5*minute))
  }
  function remainingMs(){return Math.max(0,deadline-now())}
  function receipt(result) {
    if(result.verified)progress()
    if(remainingMs()>2*minute)return result
    return {...result,timeNotice:'本轮即将到时，停止发起新操作。立即汇总已回读、待核验、失败项及下一批起点，续跑先回读，勿重复写入。'}
  }
  return {progress,remainingMs,receipt}
}

// H is an ACP client. Authentication, model inference and tool execution stay in the official seat process.
export async function runSeatTurn({ socketPath, cwd, previousId, model, mode, prompt, servers, timeoutMs, budget,
  review, onChild, onText, onReady }) {
  const stream = net.createConnection(socketPath)
  const handle = new EventEmitter()
  let nextId = 0, buffer = '', sid = null, text = '', stopped = false, ended = false, fatal = null
  const utf8 = new StringDecoder('utf8')
  let permissionDeclined = false, prompting = false, reviewing = 0
  const permissions={automatic:0,requested:0,declined:0}
  const pending = new Map()
  const lifetime = new AbortController()
  const completed = new Set()
  const validSession = value => sid && value === sid
  function send(message) {
    if (stream.destroyed || ended) throw new Error('Antigravity 席位连接已关闭')
    stream.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  }
  function close(reason) {
    if (ended) return
    ended = true
    fatal = reason
    lifetime.abort()
    for (const call of pending.values()) call.reject(reason)
    pending.clear()
    stream.destroy()
    handle.emit('close', stopped ? null : 0, stopped ? 'SIGTERM' : null)
  }
  handle.kill = (signal = 'SIGTERM') => {
    if (ended) return false
    stopped = true
    handle.hStopRequested = true
    if (sid && signal !== 'SIGKILL') {
      try { send({method:'session/cancel',params:{sessionId:sid}}) } catch {}
    } else close(new Error('stopped by user'))
    return true
  }
  async function incoming(m) {
    if (m.jsonrpc !== '2.0') throw new Error('Antigravity ACP 协议错误')
    if (!m.method) {
      const call = pending.get(m.id)
      if (!call) throw new Error('Antigravity ACP 响应编号无效')
      pending.delete(m.id)
      if (m.error) call.reject(new Error('Antigravity 官方 CLI 未完成 '+call.method+'（'+Number(m.error.code)+'）'))
      else call.resolve(m.result)
      return
    }
    if (m.method === 'session/update' && validSession(m.params?.sessionId)) {
      const u = m.params.update
      if (budget && prompting && !stopped && !ended && u?.sessionUpdate==='tool_call_update' &&
          u.status==='completed' && u.toolCallId && !completed.has(u.toolCallId)) {
        completed.add(u.toolCallId)
        budget.progress()
      }
      if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
        text += u.content.text
        if (Buffer.byteLength(text) > limit) throw new Error('Antigravity 输出过大')
        onText?.(text)
      }
      return
    }
    if (m.id === undefined) return
    if (m.method === 'session/request_permission') {
      const params = m.params || {}
      const once=singleOption(params.options,'allow_once')
      const reject=singleOption(params.options,'reject_once')
      const active=()=>validSession(params.sessionId) && prompting && !stopped && !ended
      let approved=false
      if (active() && once && params.toolCall?.toolCallId) {
        if (mode==='turbo') {
          permissions.automatic++
          approved=true
        } else {
          permissions.requested++
          reviewing++
          try { approved=await review(params,lifetime.signal) } finally { reviewing-- }
        }
      }
      if (ended) return
      const allow=approved && active()
      if (validSession(params.sessionId) && !allow) {
        permissionDeclined=true
        permissions.declined++
      }
      const optionId=allow?once:reject
      send({id:m.id, result:{outcome:optionId ? {outcome:'selected',optionId} : {outcome:'cancelled'}}})
    } else send({id:m.id,error:{code:-32601,message:'Unsupported client method'}})
  }
  stream.on('data', chunk => {
    buffer += utf8.write(chunk)
    let at
    while ((at = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0,at)
      buffer = buffer.slice(at+1)
      if (Buffer.byteLength(line)>limit) return close(new Error('Antigravity 消息过大'))
      if (!line.trim()) continue
      try { incoming(JSON.parse(line)).catch(close) } catch { close(new Error('Antigravity ACP 格式错误'));return }
    }
    if (Buffer.byteLength(buffer)>limit) close(new Error('Antigravity 消息过大'))
  })
  stream.on('error',()=>close(new Error('Antigravity 专属执行器不可用')))
  stream.on('close',()=>close(new Error(stopped?'stopped by user':'Antigravity 席位连接已关闭')))
  function request(method,params) {
    if (ended) return Promise.reject(fatal)
    return new Promise((resolve,reject)=>{
      const id=++nextId
      pending.set(id,{method,resolve,reject})
      try { send({id,method,params}) } catch(error){pending.delete(id);reject(error)}
    })
  }
  // Only re-arm when the original timer fires. Text, approvals and history replay do not extend it.
  let timer
  function expire(){
    const left=budget?.remainingMs() || 0
    if(!ended && !stopped && left>0)timer=setTimeout(expire,left)
    else {
      const error=new Error(stopped?'stopped by user':'Antigravity 任务超时')
      if(prompting && !stopped && !permissionDeclined && !reviewing)error.code='H_AGY_SLICE_LIMIT'
      close(error)
    }
  }
  timer=setTimeout(expire,budget?.remainingMs() ?? timeoutMs)
  try {
    onChild?.(handle)
    const init=await request('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'h-platform',version:'1'}})
    if(init.protocolVersion!==1) throw new Error('Antigravity ACP 版本不匹配')
    if(stopped) throw new Error('stopped by user')
    const config=await request(previousId ? 'session/load':'session/new', {cwd,mcpServers:servers,...(previousId?{sessionId:previousId}:{})})
    sid=previousId || config.sessionId
    if(!sidPattern.test(sid||'')) throw new Error('Antigravity 会话无效')
    // A session/load may replay the previous conversation. Only return output from the new turn.
    let options=config.configOptions || []
    const option=k=>options.find(x=>x.category===k)
    const selector=option('model')
    const models=(selector?.options || []).map(x=>x.value).filter(x=>typeof x==='string' && x.startsWith('gemini-'))
    const chosen=model || selector?.currentValue
    const match=models.find(x=>x===chosen) || models.sort((a,b)=>b.length-a.length).find(x=>chosen?.startsWith(x+'-'))
    if(!match) throw new Error('此模型未在 H 的官方 ACP 席位提供，请选择 Gemini 模型')
    async function select(opt,value,label='模型档位') {
      if(!opt?.options?.some(x=>x.value===value)) throw new Error('席位不支持所选'+label)
      options=(await request('session/set_config_option',{sessionId:sid,configId:opt.id,value})).configOptions || []
      if(options.find(x=>x.id===opt.id)?.currentValue!==value) throw new Error('Antigravity '+label+'回读不一致')
    }
    await select(selector,match)
    if(chosen!==match) await select(option('thought_level'),chosen.slice(match.length+1))
    // session/load can restore an old mode. Always set and read back this turn's choice.
    if(mode!==undefined) await select(option('mode'),mode==='turbo'?'accept-edits':mode,'执行模式')
    if(stopped) throw new Error('stopped by user')
    await onReady?.(sid)
    text=''
    prompting=true
    const result=await request('session/prompt',{sessionId:sid,prompt:[{type:'text',text:prompt}]})
    prompting=false
    if(stopped || result.stopReason==='cancelled') throw new Error('stopped by user')
    if(result.stopReason!=='end_turn' || !text.trim()) {
      if(permissionDeclined) throw new Error('工具未获本次批准，官方 CLI 未返回完整答复。')
      const reasons={end_turn:'官方 CLI 结束了本轮，但未返回答复正文。',max_tokens:'官方 CLI 达到本轮输出上限。',max_turn_requests:'官方 CLI 达到本轮调用次数上限。',refusal:'官方 CLI 拒绝继续执行本轮任务。'}
      const error=new Error(Object.hasOwn(reasons,result.stopReason)?reasons[result.stopReason]:'官方 CLI 提前结束，任务结果尚未确认。')
      if(!reviewing && ['max_tokens','max_turn_requests'].includes(result.stopReason))error.code='H_AGY_SLICE_LIMIT'
      throw error
    }
    return {text:text.trim(),session:{id:sid},meta:{model:chosen,permissions,...(mode ? {mode} : {})}}
  } finally {
    // No prompts, paths, message IDs, credentials or tool arguments in logs.
    if (sid && mode) console.info('antigravity seat permissions', {
      session:createHash('sha256').update(String(sid)).digest('hex').slice(0,12),mode,...permissions,
    })
    clearTimeout(timer)
    close(new Error('Antigravity 会话已结束'))
  }
}
