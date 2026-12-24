import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {randomUUID} from 'node:crypto'
import {runSeatTurn} from '../lib/antigravity-acp.mjs'

const model='gemini-4-neon',chosen=model+'-high'
async function fixture(t,steps,{fresh=false,preference=chosen,stop=false}={}){
  const dir=await mkdtemp(path.join(os.tmpdir(),'h-cfg-'))
  const socketPath=path.join(dir,'s'),sid=randomUUID()
  const seen={connections:0,loads:[],models:[],prompts:0,ready:0,children:0,closes:0}
  const server=net.createServer(s=>{
    const which=steps[Math.min(seen.connections++,steps.length-1)]
    const send=m=>s.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n')
    s.on('error',()=>{})
    if(which==='disconnect'){s.destroy();return}
    let buffer='',mode='default',level='low'
    const all=()=>[
      {category:'model',id:'model',currentValue:model,options:[{value:model}]},
      {category:'thought_level',id:'thought_level',currentValue:level,options:[{value:'high'},{value:'low'}]},
      {category:'mode',id:'mode',currentValue:mode,options:[{value:'accept-edits'}]},
    ]
    s.on('data',chunk=>{
      buffer+=chunk
      while(buffer.includes('\n')){
        const pos=buffer.indexOf('\n')
        const {id,method,params}=JSON.parse(buffer.slice(0,pos));buffer=buffer.slice(pos+1)
        if(method==='initialize')send({id,result:{protocolVersion:1}})
        else if(['session/new','session/load'].includes(method)){
          seen.loads.push(params.sessionId||'new')
          if(params.sessionId)assert.equal(params.sessionId,sid)
          if(which==='internal'){send({id,error:{code:-32603}});continue}
          const configOptions=all()
          const result={sessionId:sid,configOptions}
          if(which==='empty')result.configOptions=[]
          if(which==='partial')configOptions[0].options=[{value:'gemini-4-carbon'}]
          if(which==='groups')configOptions[0].options=[{group:'Gemini',options:[{value:model}]}]
          if(which==='no-level')configOptions[1].options=[]
          if(which==='empty-model')configOptions[0].options=[]
          if(which==='confirmed'){
            level='high'
            result.models={currentModelId:chosen,availableModels:[{modelId:chosen}]}
            result.configOptions=[configOptions[2]]
          }
          if(which==='foreign')result.sessionId=randomUUID()
          send({id,result})
        }else if(method==='session/set_config_option'){
          if(params.configId==='model')seen.models.push(params.value)
          if(params.configId==='thought_level')level=params.value
          if(params.configId==='mode'){mode=params.value;if(which==='drift')level='low'}
          const configOptions=all()
          if(which==='no-level')configOptions[1].options=[]
          send({id,result:{configOptions}})
        }else if(method==='session/prompt'){
          seen.prompts++
          assert.equal(params.sessionId,sid)
          if(which==='tool-network')send({method:'session/update',params:{sessionId:sid,update:{sessionUpdate:'tool_call',toolCallId:'write'}}})
          if(which==='drop-after-prompt'){s.destroy();return}
          send({method:'session/update',params:{sessionId:sid,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:which==='network'||which==='tool-network'?warning:which==='explain'?'解释：'+warning:'ok'}}}})
          send({id,result:{stopReason:'end_turn'}})
        }
      }
    })
  })
  await new Promise((ok,bad)=>server.once('error',bad).listen(socketPath,ok))
  t.after(async()=>{server.close();await rm(dir,{recursive:true,force:true})})
  const turn=runSeatTurn({socketPath,previousId:fresh?null:sid,cwd:'/work',servers:[],model:preference,mode:'turbo',prompt:'check',timeoutMs:5000,
    onReady:()=>{seen.ready++},onChild:task=>{seen.children++;task.once('close',()=>seen.closes++);if(stop)setTimeout(()=>task.kill('SIGTERM'),40)},
    setupDelays:stop?[500]:[5,10]})
  return {turn,seen,sid}
}

test('续片时模型目录暂空或只有其他模型，重连原会话并只提交一次',async t=>{
  const {turn,seen,sid}=await fixture(t,['empty','partial','ok'])
  const result=await turn
  assert.equal(result.meta.model,chosen)
  assert.deepEqual(seen,{connections:3,loads:[sid,sid,sid],models:[model],ready:1,prompts:1,children:1,closes:1})
})

test('新建会话首个目录缺档位，后续重用同一 session，兼容分组模型列表',async t=>{
  const {turn,seen,sid}=await fixture(t,['no-level','groups'],{fresh:true})
  await turn
  assert.deepEqual(seen.loads,['new',sid])
  assert.equal(seen.prompts,1)
})

test('官方完整模型字段已确认偏好，模式设置后仍需核对模型与档位',async t=>{
  const {turn,seen}=await fixture(t,['confirmed'])
  assert.equal((await turn).meta.model,chosen)
  assert.equal(seen.connections,1)
  assert.equal(seen.prompts,1)
})

test('握手期间断线可重连，发出提示词之后掉线绝不重发',async t=>{
  const {turn,seen}=await fixture(t,['disconnect','drop-after-prompt','ok'])
  await assert.rejects(turn,/连接已关闭|执行器不可用/)
  assert.equal(seen.connections,2)
  assert.equal(seen.prompts,1)
})

test('目录持续不完整、确实缺少偏好、档位漂移都不能降级执行',async t=>{
  for(const [step,pattern] of [['empty-model',/模型列表/],['partial',/模型偏好/],['drift',/回读不一致/]]){
    const {turn,seen}=await fixture(t,[step])
    await assert.rejects(turn,pattern)
    assert.ok(seen.connections<=3)
    assert.equal(seen.ready,0)
    assert.equal(seen.prompts,0)
  }
})

test('用户停止中断退避，不新开连接；旧会话 ID 不匹配直接拒绝',async t=>{
  const a=await fixture(t,['empty','ok'],{stop:true})
  await assert.rejects(a.turn,/stopped by user/)
  assert.equal(a.seen.connections,1)
  assert.equal(a.seen.prompts,0)
  const b=await fixture(t,['foreign','ok'])
  await assert.rejects(b.turn,/会话无效/)
  assert.equal(b.seen.connections,1)
  assert.equal(b.seen.prompts,0)
})

test('初始化内部错误重连，不把未选择的其他模型当作默认值',async t=>{
  const a=await fixture(t,['internal','ok'])
  assert.equal((await a.turn).text,'ok')
  assert.equal(a.seen.connections,2)
  assert.equal(a.seen.prompts,1)
  const b=await fixture(t,['ok'],{preference:'other-provider'})
  await assert.rejects(b.turn,/模型偏好/)
  assert.equal(b.seen.prompts,0)
  assert.deepEqual(b.seen.models,[])
})

const warning='⚠ There was a network issue connecting to the server, please try again.'
test('网络提示即使带 end_turn 也不能交付成功，有工具活动时不可重试',async t=>{
  for(const step of ['network','tool-network']){
    const {turn,seen}=await fixture(t,[step])
    await assert.rejects(turn,e=>e.code==='H_AGY_NETWORK' && e.canContinue===(step==='network'))
    assert.equal(seen.prompts,1)
  }
  const {turn}=await fixture(t,['explain'])
  assert.equal((await turn).text,'解释：'+warning)
})
