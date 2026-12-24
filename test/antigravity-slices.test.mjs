import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtemp,rm,readdir,readFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {openSeatCheckpoint,runSeatSlices,SLICE_MS,MAX_SLICES,JOB_MS} from '../lib/antigravity-slices.mjs'
import {estimateRunnerRpcTimeoutMs} from '../lib/runner-timeout.mjs'

const origin=['tenant','app','sender','chat','message']
const request=i=>({mode:'run',command:['drive','permission.public','patch'],options:{token:'token'+i,type:'sheet',data:{private:'never-store-this'}}})
const good={verified:true,kind:'external_access_verified',data:{private:'never-store-this'}}
const cut=()=>Object.assign(Error('Antigravity 任务超时'),{code:'H_AGY_SLICE_LIMIT'})
async function setup(t){
  const dir=await mkdtemp(path.join(os.tmpdir(),'h-slice-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const open=(who=origin)=>openSeatCheckpoint(dir,who)
  return {dir,open,checkpoint:await open()}
}

test('跨三片执行，按同一任务恢复会话，已完成操作不再计入新进度',async t=>{
  const {checkpoint}=await setup(t)
  const updates=[]
  const result=await runSeatSlices({checkpoint,onProgress:s=>updates.push(s),run:async ({index,resume})=>{
    if(!index){
      assert.equal(resume,'')
      await Promise.all([1,2,3].map(i=>checkpoint.record(request(i),good)))
      throw cut()
    }
    assert.match(resume,/token3/)
    if(index===1){
      await checkpoint.record(request(3),good)
      await checkpoint.record(request(4),good)
      return {text:'中间进度\n[[H_CONTINUE]]'}
    }
    return {text:'最终核对完成'}
  }})
  assert.equal(result.text,'最终核对完成')
  assert.equal(checkpoint.size,4)
  assert.equal(updates.length,2)
})

test('逐项落盘，重新打开保持断点，租户、应用、发送人、会话、消息各自隔离',async t=>{
  const {dir,open,checkpoint}=await setup(t)
  await checkpoint.record(request(1),good)
  const again=await open()
  assert.equal(again.size,1)
  for(let i=0;i<origin.length;i++)assert.equal((await open(origin.map((v,k)=>k===i?'other':v))).size,0)
  assert.ok(!(await readFile(path.join(dir,(await readdir(dir))[0]),'utf8')).includes('never-store-this'))
  const out=await runSeatSlices({checkpoint:again,run:async ({resume})=>({text:resume})})
  assert.match(out.text,/token1/)
})

test('无进展、重复回执、只有帮助或失败不自旋',async t=>{
  const {checkpoint}=await setup(t)
  await checkpoint.record(request(1),good)
  let attempts=0
  await assert.rejects(runSeatSlices({checkpoint,run:async()=>{
    attempts++
    await checkpoint.record(request(1),good)
    await checkpoint.record({...request(2),mode:'help'},good)
    await checkpoint.record(request(3),{verified:false})
    throw cut()
  }}),/超时/)
  assert.equal(attempts,1)
})

test('人为停止、审批或其他错误不重放，正常答复中提到标记不触发续跑',async t=>{
  const {checkpoint}=await setup(t)
  for(const reason of ['stopped by user','审批失败','协议错误']){
    let n=0
    await assert.rejects(runSeatSlices({checkpoint,run:async()=>{
      await checkpoint.record(request(reason),good)
      n++;throw Error(reason)
    }}),new RegExp(reason))
    assert.equal(n,1)
  }
  const r=await runSeatSlices({checkpoint,run:async()=>({text:'说明 [[H_CONTINUE]] 结束'})})
  assert.ok(r.text.includes('说明'))
})

test('有进展也受总片数约束，RPC 覆盖每片和清理时间',async t=>{
  const {checkpoint}=await setup(t)
  let n=0
  await assert.rejects(runSeatSlices({checkpoint,run:async()=>{
    await checkpoint.record(request(++n),good);throw cut()
  }}),/分片上限/)
  assert.equal(n,MAX_SLICES)
  assert.ok(estimateRunnerRpcTimeoutMs('执行选项 3',{engine:'antigravity'})>JOB_MS)
  assert.ok(SLICE_MS<38*60000)
})

test('单片达到条数时返回分片提示，保留当前回执，待查项不得当作完成',async t=>{
  const {checkpoint}=await setup(t)
  await runSeatSlices({checkpoint,run:async()=>{
    let last
    for(let i=0;i<100;i++)last=await checkpoint.record(request(i),good)
    assert.match(last.timeNotice,/H_CONTINUE/)
    assert.equal(last.kind,good.kind)
    return {text:'一百条已完成'}
  }})
})

test('总时间受限，不能通过反复提前换片无限执行',async t=>{
  const {checkpoint}=await setup(t)
  let n=0,ms=0
  await assert.rejects(runSeatSlices({checkpoint,now:()=>ms,run:async()=>{
    await checkpoint.record(request(++n),good)
    ms=JOB_MS-1
    throw cut()
  }}),/分片上限/)
  assert.equal(n,1)
})

import net from 'node:net'
import {randomUUID} from 'node:crypto'
import {runSeatTurn,createSeatBudget} from '../lib/antigravity-acp.mjs'
import {runLarkBusiness} from '../lib/tenant-lark-business.mjs'

test('真实 ACP 连接中途超时，换连接恢复原 session，重复命令只产生一次远程写入',async t=>{
  const {dir,checkpoint}=await setup(t)
  const socketPath=path.join(dir,'sock'),sid=randomUUID(),model='gemini-test'
  const conf={sessionId:sid,configOptions:[{id:'model',category:'model',options:[{value:model}],currentValue:model}]}
  let connections=0,writes=0,prompts=0,previousId
  const server=net.createServer(socket=>{
    connections++
    const send=message=>socket.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n')
    let input=''
    socket.setEncoding('utf8')
    socket.on('data',chunk=>{
      input+=chunk
      while(input.includes('\n')){
        const pos=input.indexOf('\n')
        const {id,method,params}=JSON.parse(input.slice(0,pos))
        input=input.slice(pos+1)
        if(method==='initialize')send({id,result:{protocolVersion:1}})
        else if(method==='session/prompt'){
          if(++prompts===1)continue
          assert.match(params.prompt[0].text,/token1/)
          send({method:'session/update',params:{sessionId:sid,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'checked'}}}})
          send({id,result:{stopReason:'end_turn'}})
        }else{
          if(method==='session/load')assert.equal(params.sessionId,sid)
          if(method==='session/new')assert.equal(connections,1)
          send({id,result:conf})
        }
      }
    })
  })
  await new Promise((ok,bad)=>server.once('error',bad).listen(socketPath,ok))
  t.after(()=>server.close())
  const result=await runSeatSlices({checkpoint,run:({index,resume})=>runSeatTurn({
    socketPath,model,previousId,prompt:resume||'start',cwd:'/work',servers:[],
    budget:createSeatBudget(index?4000:350),
    onReady:async id=>{
      previousId=id
      const req=request(1)
      req.options.data={external_access:true}
      const r=await runLarkBusiness({directory:dir,origin,request:req,check:async()=>{},confirm:async()=>true,
        plan:async args=>args.includes('--help')?'Risk: high-risk-write':JSON.stringify({ok:true,identity:'user',dry_run:true,data:{api:[
          {method:'PATCH',url:'/open-apis/drive/v1/permissions/token1/public',params:{type:'sheet'},body:req.options.data}
        ]}}),
        cli:async args=>{if(args[0]==='api')writes++;return {permission_public:{external_access_entity:'open'}}}})
      assert.equal(r.verified,true)
      await checkpoint.record(req,r)
    }
  })})
  assert.equal(result.text,'checked')
  assert.equal(connections,2)
  assert.equal(prompts,2)
  assert.equal(writes,1)
  assert.equal(checkpoint.size,1)
})

test('网络告警只允许在无工具活动时回到同一会话续一次，不重放原请求',async t=>{
  const {checkpoint}=await setup(t)
  const network=canContinue=>Object.assign(Error('网络异常'),{code:'H_AGY_NETWORK',canContinue})
  const turns=[]
  await assert.rejects(runSeatSlices({checkpoint,run:async({index,resume})=>{
    turns.push(resume)
    if(!index){await checkpoint.record(request(1),good);throw cut()}
    throw network(true)
  }}),/网络异常/)
  assert.equal(turns.length,3)
  assert.match(turns[2],/网络/)
  assert.match(turns[2],/回读/)
  let calls=0
  await assert.rejects(runSeatSlices({checkpoint,run:async()=>{
    await checkpoint.record(request(2),good);calls++;throw network(false)
  }}),/网络异常/)
  assert.equal(calls,1)
})
test('首片无工具回执，网络提示后只续接一次，保留原任务上下文',async t=>{
  const {checkpoint}=await setup(t)
  const result=await runSeatSlices({checkpoint,run:async({index,resume})=>{
    if(!index)throw Object.assign(Error('网络异常'),{code:'H_AGY_NETWORK',canContinue:true})
    assert.match(resume,/网络/)
    return {text:'恢复成功'}
  }})
  assert.equal(result.text,'恢复成功')
})
