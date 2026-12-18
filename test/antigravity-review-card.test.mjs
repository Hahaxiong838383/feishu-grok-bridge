import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import net from 'node:net'
import { runSeatTurn } from '../lib/antigravity-acp.mjs'
import path from 'node:path'
import { createRunnerWorkerClient, createRunnerWorkerServer } from '../lib/runner-worker-ipc.mjs'
import { humanReview } from '../lib/antigravity-runner.mjs'
import { clickToolReview, sendToolReview } from '../lib/antigravity-review-card.mjs'

const ctx={kind:'user',uid:'rayman.chen',executionSite:'dev198'}
const cred={appId:'cli_test',openId:'ou_owner'}
const target={actor:cred.openId,chat:'oc_dm',chatType:'p2p',source:'om_123456789'}
const args={Path:'/h-workspace/FEISHU_TASKLOG.md',StartLine:1}
const tool={sessionId:'test',toolCall:{toolCallId:'view',title:'查看本人任务日志',rawInput:args},options:[{kind:'allow_once'}]}

async function fixture(t) {
  const root=await mkdtemp(path.join(os.tmpdir(),'h-review-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const dirs={pending:path.join(root,'requests'),decisions:path.join(root,'decisions')}
  for (const dir of Object.values(dirs)) await mkdir(dir)
  return {root,dirs}
}

function event(value,message) {
  return {operator:{open_id:cred.openId},context:{open_chat_id:target.chat,open_message_id:message},action:{value}}
}

async function task({root,dirs}, overrides={}, request=tool, signal) {
  const controller=new AbortController()
  const message='om_'+randomUUID()
  let card,ref,sent,progress
  const client={im:{message:{create:async({data,params})=>{
    assert.equal(params.receive_id_type,'chat_id')
    assert.equal(data.receive_id,target.chat)
    assert.equal(data.uuid,ref.id)
    card=JSON.parse(data.content)
    return {code:0,data:{message_id:message}}
  }}}}
  const published=new Promise(resolve=>{sent=resolve})
  const options={chatId:target.chat,seatDelivery:{sender:target.actor,messageId:target.source},
    onProgress:text=>{progress=text;sent()},
    onUserActionRequired:async request=>{
      ref=request
      return sendToolReview(client,ctx,cred,target,request,root)
    },...overrides}
  const result=humanReview(request,signal || controller.signal,options,dirs,cred.appId,ctx.uid)
  // A failed or missing IPC delivery must never be mistaken for a published interactive card.
  await Promise.race([published,result])
  const buttons=card?.elements.at(-1).actions || []
  return {result,ref,card,message,controller,progress,
    click:choice=>clickToolReview(ctx,cred,event(buttons.find(b=>b.text.content===(choice==='allow'?'单次允许':'拒绝')).value,message),root)}
}

for (const choice of ['allow','deny']) test('本人原私聊的'+choice+'只结算该次等待中的操作',async t=>{
  const f=await fixture(t), active=await task(f)
  assert.match(active.progress,/飞书私聊/)
  assert.equal(active.card.config.enable_forward,false)
  assert.match(JSON.stringify(active.card),/FEISHU_TASKLOG\.md/)
  assert.doesNotMatch(JSON.stringify(active.card),/https?:\/\/|席位控制台/)
  const first=await active.click(choice)
  assert.equal(first.toast.type,'success')
  assert.ok(first.card.data.elements.every(e=>e.tag!=='action'))
  assert.equal((await active.click(choice)).toast.type,'error')
  assert.equal(await active.result,choice==='allow')
  assert.deepEqual(await readdir(f.dirs.pending),[])
  assert.deepEqual(await readdir(f.dirs.decisions),[])
})

test('并行任务互不串单，校验席位、发起消息、Bot、私聊、原卡、期限和摘要',async t=>{
  const f=await fixture(t)
  const [a,b]=await Promise.all([task(f),task(f)])
  const value=a.card.elements.at(-1).actions.find(b=>b.text.content==='单次允许').value
  const original=event(value,a.message)
  const click=(e,c=cred,context=ctx)=>clickToolReview(context,c,e,f.root)
  for(const bad of [
    {...original,operator:{open_id:'ou_else'}},
    {...original,context:{...original.context,open_chat_id:'oc_else'}},
    {...original,context:{...original.context,open_message_id:b.message}},
    event({...value,sha:'0'.repeat(64)},a.message),event({...value,id:'../wrong'},a.message),
    event({...value,choice:'always'},a.message),
  ]) assert.equal((await click(bad)).toast.type,'error')
  assert.equal((await click(original,{...cred,appId:'cli_other'})).toast.type,'error')
  assert.equal((await click(original,cred,{...ctx,uid:'other'})).toast.type,'error')
  for (const patch of [{chatType:'group'},{source:'om_wrong'},{chat:'oc_wrong'}]) {
    await assert.rejects(sendToolReview(null,ctx,cred,{...target,...patch},a.ref,f.root))
  }
  const file=path.join(f.dirs.pending,a.ref.id+'.dm.json')
  const req=JSON.parse(await readFile(file))
  await writeFile(file,JSON.stringify({...req,expires:Date.now()-1}))
  assert.equal((await click(original)).toast.type,'error')
  a.controller.abort()
  const votes=await Promise.all([b.click('deny'),b.click('allow')])
  assert.equal(votes.filter(v=>v.toast.type==='success').length,1)
  assert.deepEqual(await Promise.all([a.result,b.result]),[false,votes[1].toast.type==='success'])
  assert.equal((await click(original)).toast.type,'error')
})

test('旧回执不能被飞书覆盖，发卡失败或回执失配时清理请求',async t=>{
  const f=await fixture(t)
  const a=await task(f)
  await writeFile(path.join(f.dirs.decisions,a.ref.id+'.json'),JSON.stringify({...a.ref,allow:false}),{flag:'wx'})
  assert.equal((await a.click('allow')).toast.type,'error')
  assert.equal(await a.result,false)
  for(const notify of [async()=>{throw Error('飞书未送达')},async()=>({id:randomUUID(),message:'om_false'})]){
    assert.equal(await (await task(f,{onUserActionRequired:notify})).result,false)
    assert.deepEqual(await readdir(f.dirs.pending),[])
  }
})

test('网关和执行器通过实际 IPC 传递飞书回执，审批卡隐藏凭据',async t=>{
  const {root,dirs}=await fixture(t), socketPath=path.join(root,'worker.sock')
  const controller=new AbortController()
  const privateTool={...tool,toolCall:{...tool.toolCall,rawInput:{...args,password:'example-private-value'}}}
  const server=await createRunnerWorkerServer({socketPath,createAppExecutor:async()=>({
    execute:(_method,{options})=>humanReview(privateTool,controller.signal,options,dirs,cred.appId,ctx.uid),
  })})
  const ipc=createRunnerWorkerClient({socketPath})
  try {
    await ipc.registerApp('app',{engine:'fixture',sessionMapPath:path.join(root,'map.json')})
    let received
    const onUserActionRequired=request=>sendToolReview({im:{message:{create:async({data})=>{
      assert.ok(!data.content.includes('example-private-value'))
      const buttons=JSON.parse(data.content).elements.at(-1).actions
      received=event(buttons.find(b=>b.text.content==='单次允许').value,'om_ipctest')
      return {code:0,data:{message_id:'om_ipctest'}}
    }}}},ctx,cred,target,request,root)
    let bound
    const ready=new Promise(resolve=>{bound=resolve})
    const run=ipc.forApp('app').execute('runText',{prompt:'fixture',options:{
      chatId:target.chat,seatDelivery:{sender:target.actor,messageId:target.source},
      onUserActionRequired,onProgress:bound,
    }})
    await Promise.race([ready,run])
    assert.equal((await clickToolReview(ctx,cred,received,root)).toast.type,'success')
    assert.equal(await run,true)
  } finally { controller.abort(); ipc.close(); await server.close() }
})

test('按卡面文字区分两条回调，篡改拒绝、交换凭据或旧卡重放都不能放行',async t=>{
  const f=await fixture(t), a=await task(f), b=await task(f)
  const buttons=a.card.elements.at(-1).actions
  const allow=buttons.find(x=>x.text.content==='单次允许')
  const deny=buttons.find(x=>x.text.content==='拒绝')
  assert.equal(allow.value.cmd,'agy_review_allow_once')
  assert.equal(deny.value.cmd,'agy_review_deny')
  assert.match(allow.confirm.title.content,/允许/)
  assert.equal(deny.confirm,undefined)
  assert.ok(deny.value.proof && allow.value.proof && deny.value.proof!==allow.value.proof)
  const other=b.card.elements.at(-1).actions.find(x=>x.text.content==='单次允许')
  for (const value of [
    {...deny.value,choice:'allow'}, {...deny.value,cmd:allow.value.cmd},
    {...allow.value,proof:deny.value.proof}, {...allow.value,proof:other.value.proof},
    {...allow.value,proof:undefined}, {...allow.value,cmd:'agy_review_once'},
  ]) {
    const result=await clickToolReview(ctx,cred,event(value,a.message),f.root)
    assert.equal(result.toast.type,'error')
    assert.deepEqual(await readdir(f.dirs.decisions),[])
  }
  assert.equal((await a.click('deny')).toast.content,'已拒绝')
  assert.equal((await a.click('allow')).toast.type,'error')
  assert.equal((await b.click('allow')).toast.content,'已单次允许')
  assert.deepEqual(await Promise.all([a.result,b.result]),[false,true])
})

test('执行器独立校验原卡和允许凭据，拒绝仅凭布尔值放行',async t=>{
  const f=await fixture(t)
  for(const mutate of [
    ack=>({id:ack.id,sha:ack.sha,allow:true}),
    ack=>({...ack,allow:true}), ack=>({...ack,allow:true,choice:'allow',cmd:'agy_review_allow_once'}),
    (ack,yes)=>({...yes,message:'om_wrong'}), (ack,yes)=>({...yes,allow:false}),
  ]) {
    const a=await task(f)
    const vote=label=>({...a.card.elements.at(-1).actions.find(b=>b.text.content===label).value,
      message:a.message,allow:label==='单次允许'})
    await writeFile(path.join(f.dirs.decisions,a.ref.id+'.json'),JSON.stringify(mutate(vote('拒绝'),vote('单次允许'))),{flag:'wx'})
    assert.equal(await a.result,false)
  }
})

// Observe the actual protocol response on a private socket. Never infer an ACP
// option from the toast, from a button's position, or from model-generated text.
test('拒绝传至 ACP 后只选 reject_once，缺少该项时取消，不会回退为允许',async t=>{
  const f=await fixture(t)
  const socketPath=path.join(f.root,'acp.sock')
  const sessionId=randomUUID(), model='gemini-test'
  const configOptions=[{category:'model',id:'model',currentValue:model,options:[{value:model}]}]
  const options=[{kind:'allow_always',optionId:'always'},{kind:'allow_once',optionId:'once'},
    {kind:'reject_once',optionId:'no'}]
  const answers=[]
  const server=net.createServer(socket=>{
    const send=msg=>socket.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n')
    let buffer='',promptId
    socket.setEncoding('utf8')
    socket.on('data',chunk=>{
      const lines=(buffer+chunk).split('\n')
      buffer=lines.pop()
      for(const line of lines){
        const {method,id,result}=JSON.parse(line)
        if(method==='initialize') send({id,result:{protocolVersion:1}})
        else if(method==='session/new'||method==='session/set_config_option') send({id,result:{sessionId,configOptions}})
        else if(method==='session/prompt'){
          promptId=id
          send({id:99,method:'session/request_permission',params:{...tool,sessionId,
            options:answers.length===1?options.slice(0,2):options}})
        }else if(id===99){
          answers.push(result.outcome)
          send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',
            content:{type:'text',text:'done'}}}})
          send({id:promptId,result:{stopReason:'end_turn'}})
        }
      }
    })
  })
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socketPath,resolve)})
  try {
    for(const choice of ['deny','deny','allow']){
      await runSeatTurn({socketPath,cwd:'/work',prompt:'fixture',model,servers:[],timeoutMs:5000,
        review:async (params,signal)=>{
          const active=await task(f,{},params,signal)
          assert.equal((await active.click(choice)).toast.type,'success')
          return active.result
        }})
    }
    assert.deepEqual(answers,[{outcome:'selected',optionId:'no'},{outcome:'cancelled'},
      {outcome:'selected',optionId:'once'}])
  } finally {server.close()}
})
