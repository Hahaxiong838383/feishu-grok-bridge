import { driveOperation, grokDriveMount } from '../lib/grok-drive.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createGrokRunner } from '../lib/grok-runner.mjs'
import { sessionDirFor } from '../lib/grok-session.mjs'
import { createSeatModeCommand } from '../lib/antigravity-mode.mjs'
import { estimateRunnerRpcTimeoutMs } from '../lib/runner-timeout.mjs'
import { createGrokMode } from '../control-plane/lib/grok-mode.mjs'
import { dashboardPage } from '../control-plane/lib/html.mjs'

function temporary(t) {
  const root = mkdtempSync(path.join(tmpdir(),'grok-mode-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  return root
}
const user = {kind:'user',active:true,executionSite:'dev198',uid:'u-one',engine:'xai',appId:'app1',openId:'actor1'}
test('双端切换按本人、助手和租户隔离，拒绝跨助手、转发、群聊和非本人指令',async t=>{
  const other={...user,uid:'u-two',appId:'app2',openId:'actor2',engine:'grok'}
  const db = new Map([[user.uid,user],[other.uid,other]])
  const service=createGrokMode({dataDir:temporary(t),lookup:uid=>db.get(uid)})
  const web=(u,args={})=>service({appId:u.appId,op:'get',...args},u.uid)
  const chat=createSeatModeCommand({ctx:{...user,engine:'grok'},cred:user,
    grokCall:async body=>(await service(body)).body})
  const dm=(text,msg={},actor=user.openId)=>chat({actor,senderType:'user',message:{
    message_type:'text',content:JSON.stringify({text}),message_id:randomUUID(),chat_type:'p2p',chat_id:'chat1',...msg}})
  assert.equal((await web(user)).body.mode,'turbo')
  assert.equal((await web(user,{op:'mode',mode:'plan'})).body.mode,'plan')
  assert.match(await dm('/mode'),/Plan/)
  assert.match(await dm('执行模式 accept edits'),/Accept Edits/)
  assert.equal((await web(user)).body.mode,'accept-edits')
  assert.equal((await web(other)).body.mode,'turbo')
  assert.equal((await web(user,{appId:other.appId})).code,403)
  assert.equal((await web(user,{uid:other.uid})).code,400)
  assert.equal((await web(user,{op:'mode',mode:'turbo'})).code,400)
  assert.equal((await web(user,{op:'update'})).code,400)
  assert.equal((await service({op:'get',uid:user.uid,appId:user.appId,actor:other.openId})).code,403)
  assert.equal(await dm('/mode plan',{},other.openId),null)
  for (const msg of [{chat_type:'group'},{forwarded:true},{parent_id:'quoted'}])
    assert.equal(await dm('/mode plan',msg),null)
  const confirmation=(await dm('/mode turbo')).match(/执行模式 确认 Turbo [0-9a-f]+/)[0]
  assert.match(await dm(confirmation,{chat_id:'other'}),/无效/)
  assert.match(await dm(confirmation),/已开启/)
  assert.match(await dm(confirmation),/无效/)
  db.set(user.uid,{...user,engine:'kimi'})
  assert.equal((await web(user)).code,403)
})

test('Grok 引擎页执行脚本可读写模式，取消 Turbo 不保存，不出现共用 CLI 安装按钮',async()=>{
  const html=dashboardPage(user,{grokModeReady:true,grokVersion:{current:'1.0.100',latest:'1.0.104'},mySkills:[],sharedSkills:[]})
  for (const block of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(block[1])
  assert.match(html,/当前 1\.0\.100 · 检测到 1\.0\.104/)
  assert.doesNotMatch(html,/id="grok-update"/)
  const start=html.indexOf("const panel = document.getElementById('grok-engine')")
  assert.ok(start>0)
  const script=html.slice(html.lastIndexOf(';(function ()',start),html.indexOf('})()',start)+4)
  const fields=Object.fromEntries([...html.matchAll(/id="(grok-[a-z-]+)"/g)].map(m=>[m[1],{style:{}}]))
  fields['grok-engine'].dataset={app:user.appId}
  const mode=fields['grok-mode'], save=fields['grok-save-mode'], calls=[]
  mode.options=['default','plan','accept-edits','turbo'].map(value=>({value,textContent:value}))
  let accept=false
  new Function('api','window','document','setInterval',script)(async (url,body)=>{
    assert.equal(url,'/api/grok/mode')
    calls.push(body)
    return {ok:true,mode:body.mode||'plan'}
  },{confirm:()=>accept},{getElementById:id=>fields[id]},()=>{})
  await new Promise(r=>setImmediate(r))
  assert.equal(mode.value,'plan')
  mode.value='turbo'
  mode.onchange()
  save.onclick()
  assert.equal(calls.length,1)
  accept=true
  save.onclick()
  assert.deepEqual(calls[1],{appId:user.appId,op:'mode',mode:'turbo',confirmTurbo:true})
})

const unknown = "Couldn't set model 'grok-4.7': Invalid params: \"unknown model id\"."
function fixture(t, steps, modes=['turbo']) {
  const home=temporary(t), cwd=path.join(home,'workspace'), sid=randomUUID()
  const original={HOME:process.env.HOME,GROK_HOME:process.env.GROK_HOME}
  t.after(()=>{for (const [k,v] of Object.entries(original)) v==null?delete process.env[k]:process.env[k]=v})
  process.env.HOME=home
  process.env.GROK_HOME=path.join(home,'.grok')
  mkdirSync(cwd)
  const dir=sessionDirFor(cwd,sid)
  mkdirSync(dir,{recursive:true})
  writeFileSync(path.join(home,'.grok','models_cache.json'),JSON.stringify({models:{'grok-4.7':{}}}))
  const calls=[],waits=[],progress=[]
  let n=0
  const runner=createGrokRunner({
    readGrokMode: async()=>modes[Math.min(n++,modes.length-1)],
    waitForModelCatalogRetry:async ms=>{waits.push(ms)},
    spawn(bin,args) {
      const step = steps[calls.length]
      assert.ok(step,'unexpected replay')
      calls.push(args)
      const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),kill:()=>true})
      queueMicrotask(()=>{
        const put=(name,obj)=>appendFileSync(path.join(dir,name+'.jsonl'),JSON.stringify(obj)+'\n')
        if (step.action) {
          const id=randomUUID()
          put('events',{type:'tool_started',tool_name:'read_file'})
          put('chat_history',{type:'assistant',tool_calls:[{id,name:'read_file',arguments:step.action}]})
          if (!step.pending) {
            put('events',{type:'tool_completed',tool_call_id:id,outcome:step.failed?'error':'success'})
            put('chat_history',{type:'tool_result',tool_call_id:id,content:'private-output'})
          }
        }
        if (step.stdout) child.stdout.write(step.stdout)
        if (step.stderr) child.stderr.write(step.stderr)
        child.emit('close',step.stderr?1:0)
      })
      return child
    },
  })
  const run=(patch={})=>runner.runGrok('逐项核对清单',{
    cwd,sessionKey:'dm1',chatId:'chat1',grokTurn:{sender:user.openId,messageIds:['m1']},
    model:'grok-4.7',taskMode:{mode:'full',maxTurns:100},
    mapStore:{resolveEntry:async()=>({entry:{sessionId:sid}}),setEntry:async()=>assert.fail('session rotated')},
    onProgress:v=>progress.push(v),...patch,
  })
  return {run,calls,waits,sid,progress}
}

test('超过三轮仍按真实新增进展接续，逐片应用模式，保留模型和原会话',async t=>{
  const modes=['turbo','default','accept-edits','plan','turbo']
  const f=fixture(t,[{action:'a',stdout:'[[H_CONTINUE]]'},{action:'b',stderr:'max turns reached'},
    {action:'c',stderr:'grok timeout after 30000ms'},{action:'d',stdout:'[[H_CONTINUE]]'},{stdout:'完成'}],modes)
  assert.match(await f.run(),/完成.*\s+（已自动续跑 4 轮）/)
  assert.equal(f.calls.length,5)
  f.calls.forEach((args,i)=>{
    assert.equal(args.at(-1),f.sid)
    assert.equal(args.at(-2),'-r')
    assert.equal(args[args.indexOf('-m')+1],'grok-4.7')
    assert.equal(args[args.indexOf('--permission-mode')+1],['bypassPermissions','default','acceptEdits','plan','bypassPermissions'][i])
    assert.equal(args.includes('--always-approve'),modes[i]==='turbo')
    assert.equal(args.includes('--allow'),modes[i]==='turbo')
    if(i) assert.match(args[1],/先回读实际状态/)
    assert.doesNotMatch(args.join(' '),/private-output/)
  })
  assert.ok(estimateRunnerRpcTimeoutMs('批处理',{engine:'grok',grokInteractive:true})>5*3600000)
})

for (const [name,steps] of Object.entries({
  '无进展':[{}], '回执未决':[{action:'a',pending:true}], '工具失败':[{action:'a',failed:true}],
  '重复操作':[{action:'a'},{action:'a'}],
})) test(name+'不会陷入循环',async t=>{
  const f=fixture(t,steps.map(step=>({...step,stdout:'[[H_CONTINUE]]'})))
  await assert.rejects(f.run(),/暂停续跑/)
  assert.equal(f.calls.length,steps.length)
})

test('目录连续缺失两次后恢复，同会话同参数，不降档',async t=>{
  const f=fixture(t,[{stderr:unknown},{stderr:unknown},{stdout:'完成'}])
  assert.equal(await f.run(),'完成')
  assert.deepEqual(f.waits,[1000,3000])
  assert.deepEqual(f.calls[0],f.calls[2])
})
test('目录一直缺失，五次退避后停止',async t=>{
  const f=fixture(t,Array(6).fill({stderr:unknown}))
  await assert.rejects(f.run(),{code:'MODEL_CATALOG_UNAVAILABLE'})
  assert.deepEqual(f.waits,[1000,3000,8000,20000,40000])
})
test('有正文的业务失败不派生新会话、不重放',async t=>{
  const f=fixture(t,[{stderr:unknown,stdout:'已有输出'}])
  await assert.rejects(f.run(),/unknown model/)
  assert.equal(f.calls.length,1)
})
test('无法读取模式时不沿用旧 Turbo',async t=>{
  const f=fixture(t,[],[null])
  await assert.rejects(f.run(),/未能核对/)
  assert.equal(f.calls.length,0)
})

test('共用飞书外分享入口核验 v2，按消息幂等，不接受冒用身份或任意命令',async t=>{
  const directory=temporary(t)
  const request={mode:'run',command:['drive','permission.public','patch'],
    options:{token:'testfile',type:'sheet',data:{external_access:true}}}
  assert.deepEqual(grokDriveMount(null,'turbo'),[])
  for (const m of ['default','plan','accept-edits']) assert.deepEqual(grokDriveMount('a'.repeat(64),m),[])
  assert.ok(grokDriveMount('a'.repeat(64),'turbo').includes('/opt/h-drive/grok-drive.mjs'))
  const origin='a'.repeat(64)
  const calls=[]
  const run=async args=>{
    if (args.includes('--help')) return 'Risk: high-risk-write (requires explicit user confirmation)'
    assert.equal(args[args.indexOf('--as')+1],'user')
    assert.ok(!args.includes('--yes'))
    if (args.includes('--dry-run')) return JSON.stringify({ok:true,identity:'user',dry_run:true,
      data:{api:[{method:'PATCH',url:'/open-apis/drive/v1/permissions/testfile/public',
        params:{type:'sheet'},body:{external_access:true}}]}})
    calls.push(args[0])
    return JSON.stringify({ok:true,identity:'user',data:{permission_public:{external_access_entity:'open'}}})
  }
  const send=patch=>driveOperation({origin,request,directory,run,...patch})
  assert.equal((await send()).kind,'external_access_verified')
  assert.equal((await send()).kind,'external_access_verified')
  assert.deepEqual(calls,['api','drive'])
  await assert.rejects(send({origin:''}))
  await assert.rejects(send({request:{...request,command:['im','messages','create']}}))
  assert.equal((await send({request:{...request,options:{...request.options,as:'bot'}}})).verified,false)
  assert.deepEqual(calls,['api','drive'])
})
test('遇到授权等待不再发起下一轮',async t=>{
  const f=fixture(t,[{action:'a',stdout:'[[H_CONTINUE]]'}])
  const output=await f.run({authorizationPending:()=>f.calls.length>0})
  assert.match(output,/授权/)
  assert.equal(f.calls.length,1)
})
test('会话里有完成回执也不重试普通异常',async t=>{
  const f=fixture(t,[{action:'a',stderr:'unexpected upstream failure'}])
  await assert.rejects(f.run(),/unexpected upstream/)
  assert.equal(f.calls.length,1)
})
test('前一轮有进展，下一片的模式失效时不得沿用 Turbo',async t=>{
  const f=fixture(t,[{action:'a',stdout:'[[H_CONTINUE]]'}],['turbo',null])
  await assert.rejects(f.run(),/未能核对/)
  assert.equal(f.calls.length,1)
})
test('即使没有正文，工具已执行过也禁止按目录故障重发',async t=>{
  const f=fixture(t,[{action:'a',stderr:unknown}])
  await assert.rejects(f.run(),/已有执行记录/)
  assert.equal(f.calls.length,1)
  assert.deepEqual(f.waits,[])
})
test('首轮空会话冲突可以换新会话，已执行的分片不能自动换会话',async t=>{
  const conflict='Session ID reused is already in use.'
  const f=fixture(t,[{stderr:conflict},{stdout:'恢复'}])
  let minted
  assert.equal(await f.run({mapStore:{resolveEntry:async()=>({entry:{sessionId:f.sid}}),
    setEntry:async(_,entry)=>{minted=entry.sessionId}}}),'恢复')
  assert.equal(f.calls[1].at(-1),minted)
  assert.notEqual(minted,f.sid)
  assert.equal(f.calls[1].at(-2),'-s')
})
test('工具执行后即使遇到会话占用，也不得创建新会话重发',async t=>{
  const f=fixture(t,[{action:'a',stderr:'Session ID busy is already in use.'}])
  await assert.rejects(f.run(),/already in use/)
  assert.equal(f.calls.length,1)
})
