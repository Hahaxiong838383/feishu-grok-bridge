import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { seatPaths } from '../lib/antigravity-seat-paths.mjs'
import { runSeatTurn } from '../lib/antigravity-acp.mjs'
import { createSeatModeCommand, readSeatMode, seatActionReview } from '../lib/antigravity-mode.mjs'
import { runLarkBusiness } from '../lib/tenant-lark-business.mjs'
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
  for(const patch of [{uid:''},{engine:'grok'},{executionSite:'mini'},{kind:'owner'}]){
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
    assert.match(reply,/高风险.*不再逐项确认/)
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
async function acp(t,{mode,tool='run_command',kind,rawInput={},ambiguous=false,mismatch=false,foreign=false,resume=false,noOnce=false,budget}) {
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
          if(budget)send({method:'session/update',params:{sessionId:sid,update:{
            sessionUpdate:'tool_call_update',toolCallId:'replay',status:'completed'}}})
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
          if(budget){
            const update=(sessionId,toolCallId,status='completed')=>send({method:'session/update',params:{
              sessionId,update:{sessionUpdate:'tool_call_update',toolCallId,status}}})
            update(randomUUID(),'foreign')
            update(sid,'cancelled','failed')
            update(sid,'done')
            update(sid,'done')
          }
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
    prompt:'fixture',budget,timeoutMs:5000,review:async()=>{seen.reviews++;return false}})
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

test('Turbo 自动批准本轮的工作流、MCP、附件及未知工具，恢复会话也不弹卡',async t=>{
  for(const spec of [
    {tool:'run_workflow',kind:'other',rawInput:{Description:'fixture',ScriptPath:'test'}},
    {tool:'mcp_h-private-file_deliver_private_file'}, {tool:'call_mcp_tool',kind:'execute',
      rawInput:{ServerName:'h-private-file',ToolName:'lark_business'}},
    {tool:'unknown'}, {tool:'run_command'}, {tool:'view_file'}, {tool:'write_to_file'},
  ]){
    const s=await acp(t,{mode:'turbo',resume:true,...spec})
    assert.deepEqual(s.changes,[['model',model],['mode','accept-edits']])
    assert.equal(s.reviews,0)
    assert.equal(s.decision.optionId,'yes')
    assert.deepEqual(s.meta.permissions,{automatic:1,requested:0,declined:0})
  }
})

test('飞书高风险协作操作仅在 Turbo 免卡，撤销、终止和写入去重仍有效',async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'agy-review-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const task=new AbortController()
  let cards=0,writes=0,revoked=false
  const run=mode=>{
    const review=seatActionReview(mode,async()=>{cards++;return false})
    return runLarkBusiness({directory,origin:['tenant','dm','message'],request:{mode:'run',command:['drive','+member-add']},
      plan:async args=>args.includes('--help')?'Risk: high-risk-write':JSON.stringify({ok:true,identity:'user',dry_run:true,
        data:{api:[{method:'POST',url:'/open-apis/drive/v1/permissions/Fake/members',body:{member_id:'fixture'}}]}}),
      check:async()=>{if(revoked)throw Error('revoked')},
      confirm:()=>review({options:[{kind:'allow_once'}]},task.signal),
      cli:async()=>{writes++;return {ok:true}}})
  }
  for(const mode of ['default','plan','accept-edits']) assert.equal((await run(mode)).verified,false)
  assert.equal(writes,0)
  revoked=true
  await assert.rejects(run('turbo'),/revoked/)
  revoked=false
  assert.equal((await run('turbo')).verified,true)
  assert.equal((await run('turbo')).verified,true)
  assert.equal(writes,1)
  task.abort()
  assert.equal(await seatActionReview('turbo',()=>true)({options:[{kind:'allow_once'}]},task.signal),false)
  assert.equal(cards,3)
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

test('另一个租户可用本人私聊切换 Turbo，确认码按 Bot 隔离',async()=>{
  const other={...ctx,uid:'u-second'}
  const bot={appId:'cli_second',openId:'ou_second'}
  const requests=[]
  const command=createSeatModeCommand({ctx:other,cred:bot,call:async body=>{
    requests.push(body)
    return {ok:true,mode:body.mode}
  }})
  const send=text=>command({...input(text),actor:bot.openId})
  const confirm=(await send('/mode turbo')).match(/「(执行模式 确认 Turbo [a-f0-9]+)」/)[1]
  assert.match(await fixture().command(input(confirm)),/无效/)
  assert.equal(await command(input(confirm)),null)
  assert.match(await send(confirm),/已开启 Turbo/)
  assert.deepEqual(requests,[{uid:other.uid,appId:bot.appId,actor:bot.openId,op:'mode',mode:'turbo',confirmTurbo:true}])
})

test('独立席位的执行、审批和附件目录互不复用，已部署路径保持兼容',()=>{
  const first=seatPaths(ctx.uid),other=seatPaths('u-second')
  assert.equal(first.socket,'/run/h-agy-rayman-exec/cli.sock')
  for(const key of Object.keys(first))assert.notEqual(first[key],other[key])
  assert.ok(Buffer.byteLength(other.files+'/'+randomUUID())<108)
  assert.throws(()=>seatPaths('../rayman.chen'))
})

test('ACP 只认本轮本会话首次完成的工具，忽略历史、异步串台、失败、重复和文本',async t=>{
  let calls=0
  await acp(t,{mode:'turbo',resume:true,budget:{remainingMs:()=>5000,progress:()=>{calls++}}})
  assert.equal(calls,1)
})
