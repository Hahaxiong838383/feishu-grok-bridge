import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runSeatTurn } from '../lib/antigravity-acp.mjs'
import { createSeatModeCommand, readSeatMode } from '../lib/antigravity-mode.mjs'
import { createControlClient } from '../lib/control-client.mjs'

const ctx={kind:'user', uid:'rayman.chen', engine:'antigravity', executionSite:'dev198'}
const cred={appId:'cli_test',openId:'ou_me'}
const identity={uid:ctx.uid,appId:cred.appId,actor:cred.openId}
const input=(text,patch={})=>({actor:cred.openId,senderType:'user',message:{
  chat_type:'p2p',chat_id:'oc_dm',message_type:'text',message_id:'om_'+randomUUID(),
  content:JSON.stringify({text}),...patch,
}})
function fixture() {
  const requests=[]
  let now=1000,mode='accept-edits'
  const call=async body=>{
    requests.push(body)
    if (body.op==='mode') mode=body.mode
    return {ok:true,mode}
  }
  const command=createSeatModeCommand({ctx,cred,call,now:()=>now})
  return {command,requests,expire(){now+=120001}}
}

test('飞书仅接受席位本人独立的纯文本私聊，不解析引用、转发或软件生成的命令',async()=>{
  const {command,requests}=fixture()
  const msg=input('/mode default')
  for(const patch of [
    {parent_id:'om_other'},{root_id:'om_other'},{thread_id:'omt_thread'},{message_type:'post'},
    {message_type:'merge_forward'},{is_forwarded:true},{source_message_id:'om_other'},
    {mentions:[{key:'@_user_1'}]},{chat_type:'group'},{message_id:''},{content:'broken'},
  ]) assert.equal(await command(input('/mode default',patch)),null)
  assert.equal(await command({...msg,actor:'ou_other'}),null)
  assert.equal(await command({...msg,senderType:'app'}),null)
  assert.equal(await command(input('请帮我 /mode default')),null)
  assert.equal(await command(input('/mode default\n继续工作')),null)
  for(const patch of [{uid:'other'},{engine:'grok'},{executionSite:'mini'},{kind:'owner'}]){
    assert.equal(await createSeatModeCommand({ctx:{...ctx,...patch},cred})(msg),null)
  }
  assert.deepEqual(requests,[])
})

test('飞书原私聊与执行器使用同一 UID、Bot 和本人身份读取与保存模式',async()=>{
  const {command,requests}=fixture()
  assert.match(await command(input('执行模式')),/当前执行模式为 Accept Edits/)
  assert.match(await command(input('/mode default')),/Default/)
  assert.match(await command(input('执行模式：plan')),/Plan/)
  assert.match(await command(input('执行模式 Accept Edits')),/Accept Edits/)
  assert.match(await command(input('/mode')),/当前执行模式为 Accept Edits/)
  assert.match(await command(input('/mode always-proceed')),/执行模式 default/)
  assert.deepEqual(requests,[
    {...identity,op:'get'},{...identity,op:'mode',mode:'default'},
    {...identity,op:'mode',mode:'plan'},{...identity,op:'mode',mode:'accept-edits'},
    {...identity,op:'get'},
  ])
})

test('Turbo 必须经同一私聊第二条消息限时确认，重复确认、过期和切换后的旧码无效',async()=>{
  const {command,requests,expire}=fixture()
  const ask=async msg=>{
    const reply=await command(msg)
    assert.match(reply,/删除文件/)
    return reply.match(/「(执行模式 确认 Turbo [a-f0-9]+)」/)[1]
  }
  const request=input('/mode turbo')
  const confirmation=await ask(request)
  assert.match(await command(input(confirmation,{message_id:request.message.message_id})),/无效/)
  assert.match(await command(input(confirmation,{chat_id:'oc_other'})),/无效/)
  assert.equal(await command({...input(confirmation),actor:'ou_else'}),null)
  assert.deepEqual(requests,[])
  assert.match(await command(input(confirmation)),/已开启 Turbo/)
  assert.match(await command(input(confirmation)),/无效/)
  const expired=await ask(input('执行模式 Turbo'))
  expire()
  assert.match(await command(input(expired)),/过期/)
  const canceled=await ask(input('执行模式 turbo'))
  await command(input('/mode default'))
  assert.match(await command(input(canceled)),/无效/)
  assert.deepEqual(requests,[{...identity,op:'mode',mode:'turbo',confirmTurbo:true},
    {...identity,op:'mode',mode:'default'}])
})

test('控制面逐任务认证和回读，不缓存 Turbo，失败或未知模式阻止新任务',async()=>{
  let mode='turbo'
  const calls=[]
  const client=createControlClient({baseUrl:'https://control.invalid',token:'fixture',proxyUrl:null,
    fetchImpl:async(url,init)=>{
      calls.push({url,auth:init.headers.Authorization,method:init.method,body:JSON.parse(init.body)})
      return {ok:true,json:async()=>({ok:true,mode})}
    }})
  const config={uid:ctx.uid,appId:cred.appId,boundOpenId:cred.openId,antigravityEngine:client.antigravityEngine}
  assert.equal(await readSeatMode(config),'turbo')
  mode='plan'
  assert.equal(await readSeatMode(config),'plan')
  mode='unknown'
  await assert.rejects(readSeatMode(config),/未能核对/)
  await assert.rejects(readSeatMode({...config,antigravityEngine:undefined}),/未能核对/)
  const command=createSeatModeCommand({ctx,cred,call:client.antigravityEngine})
  assert.match(await command(input('/mode default')),/未能核对/)
  assert.equal(calls.length,4)
  for(const c of calls.slice(0,3))assert.deepEqual(c,{url:'https://control.invalid/internal/antigravity/engine',
      auth:'Bearer fixture',method:'POST',body:{...identity,op:'get'}})
})

const model='gemini-test'
async function acp(t,{mode,tool='run_command',kind,rawInput={},ambiguous=false,mismatch=false,foreign=false,resume=false,noOnce=false}) {
  const tmp=await mkdtemp(path.join(os.tmpdir(),'agy-mode-'))
  const socketPath=path.join(tmp,'s'), sid=randomUUID(), seen={prompts:0,changes:[],reviews:0}
  const config=value=>({configOptions:[
    {id:'model',category:'model',options:[{value:model}],currentValue:model},
    {id:'mode',category:'mode',options:['default','accept-edits','plan'].map(value=>({value})),currentValue:value},
  ]})
  const server=net.createServer(socket=>{
    const send=msg=>socket.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n')
    let buffer='',promptId
    socket.setEncoding('utf8')
    socket.on('data',chunk=>{
      const lines=(buffer+chunk).split('\n')
      buffer=lines.pop()
      for(const line of lines) {
        const {id,method,params,result}=JSON.parse(line)
        if(method==='initialize')send({id,result:{protocolVersion:1}})
        else if(method==='session/new'||method==='session/load'){
          seen.session=method
          send({id,result:{...config('plan'),sessionId:sid}})
        }else if(method==='session/set_config_option'){
          seen.changes.push([params.configId,params.value])
          send({id,result:config(params.configId==='mode'&&!mismatch?params.value:'plan')})
        }else if(method==='session/prompt'){
          promptId=id
          seen.prompts++
          send({id:99,method:'session/request_permission',params:{
            sessionId:foreign?randomUUID():sid,
            options:[{kind:'allow_always',optionId:'persist'},{kind:'reject_once',optionId:'no'},
              ...noOnce?[]:[{kind:'allow_once',optionId:ambiguous?'persist':'yes'}]],
            toolCall:{name:tool,kind,toolCallId:'fixture',title:'fixture',rawInput},
          }})
        }else if(id===99){
          seen.decision=result.outcome
          send({method:'session/update',params:{sessionId:sid,
            update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done'}}}})
          send({id:promptId,result:{stopReason:'end_turn'}})
        }
      }
    })
  })
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socketPath,resolve)})
  t.after(async()=>{server.close();await rm(tmp,{recursive:true,force:true})})
  const turn=runSeatTurn({socketPath,cwd:'/work',previousId:resume?sid:null,model,mode,servers:[],
    prompt:'fixture',timeoutMs:5000,review:async()=>{seen.reviews++;return false}})
  if(mismatch)await assert.rejects(turn,/执行模式回读不一致/)
  else {seen.meta=(await turn).meta;assert.equal(seen.meta.mode,mode)}
  return seen
}

test('ACP 每轮核对已选择模式，恢复旧会话也必须显式设置；回读失配时不发提示词',async t=>{
  for(const mode of ['default','plan','accept-edits']){
    const s=await acp(t,{mode,resume:true})
    assert.equal(s.session,'session/load')
    assert.deepEqual(s.changes,[['model',model],['mode',mode]])
    assert.equal(s.reviews,1)
    assert.equal(s.decision.optionId,'no')
  }
  const mismatch=await acp(t,{mode:'turbo',mismatch:true})
  assert.equal(mismatch.prompts,0)
  const schedule=await acp(t,{mode:undefined})
  assert.deepEqual(schedule.changes,[['model',model]])
  assert.equal(schedule.decision.optionId,'no')
})

test('Turbo 仅在对应 ACP 会话内逐次批准原生工具，不能放行陌生会话、长期权限、H 业务和附件',async t=>{
  for(const tool of ['run_command','view_file','write_to_file','write_file']){
    const s=await acp(t,{mode:'turbo',tool})
    assert.deepEqual(s.changes,[['model',model],['mode','accept-edits']])
    assert.equal(s.reviews,0)
    assert.equal(s.decision.optionId,'yes')
  }
  for(const tool of ['mcp_h-private-file_deliver_private_file','call_mcp_tool','lark_business','unknown']){
    const s=await acp(t,{mode:'turbo',tool})
    assert.equal(s.reviews,1)
    assert.equal(s.decision.optionId,'no')
  }
  assert.equal((await acp(t,{mode:'turbo',foreign:true})).decision.optionId,'no')
  assert.equal((await acp(t,{mode:'turbo',noOnce:true})).decision.optionId,'no')
})

test('Turbo 按当前会话的原生操作类别自动响应，工具名称变化不再逐个弹窗',async t=>{
  for(const kind of ['read','search','edit','move','delete','execute','fetch']){
    const s=await acp(t,{mode:'turbo',kind,tool:'new_workspace_operation',resume:true})
    assert.equal(s.reviews,0)
    assert.equal(s.decision.optionId,'yes')
    assert.deepEqual(s.meta.permissions,{automatic:1,requested:0,declined:0})
  }
  for(const spec of [
    {tool:'mcp_remote_read'}, {tool:'call_mcp_tool'}, {tool:'lark_business'},
    {tool:'view_file',rawInput:{ServerName:'external',ToolName:'view_file'}},
    {tool:'unknown',kind:'other'}, {tool:'modify_policy',kind:'switch_mode'},
  ]){
    const s=await acp(t,{mode:'turbo',kind:'execute',...spec})
    assert.equal(s.reviews,1)
    assert.equal(s.decision.optionId,'no')
    assert.equal(s.meta.permissions.automatic,0)
  }
})

test('缺少可用的单次授权或允许与长期授权共用编号时，不发无效卡',async t=>{
  for(const extra of [{noOnce:true},{ambiguous:true},{foreign:true}]){
    const s=await acp(t,{mode:'turbo',...extra})
    assert.equal(s.reviews,0)
    assert.equal(s.decision.optionId,'no')
  }
})

test('并行任务按各自模式处理，Turbo 结束后恢复同一助手仍按新设置审批',async t=>{
  const opts={kind:'execute',tool:'new_workspace_operation'}
  const [auto,manual]=await Promise.all([acp(t,{...opts,mode:'turbo'}),acp(t,{...opts,mode:'default'})])
  assert.equal(auto.decision.optionId,'yes')
  assert.equal(manual.decision.optionId,'no')
  assert.deepEqual(manual.meta.permissions,{automatic:0,requested:1,declined:1})
  for(const mode of ['plan','accept-edits','default',undefined]){
    const back=await acp(t,{...opts,mode,resume:true})
    assert.equal(back.reviews,1)
    assert.equal(back.decision.optionId,'no')
  }
})
