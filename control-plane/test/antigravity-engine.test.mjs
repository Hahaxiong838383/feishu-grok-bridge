import test from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdtemp, rm, readdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createAntigravityEngine } from '../lib/antigravity-engine.mjs'
import { dashboardPage } from '../lib/html.mjs'
import { createSessions } from '../lib/session.mjs'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import net from 'node:net'
import { once } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const user = {uid:'rayman.chen',appId:'cli_test',openId:'ou_fixture',engine:'antigravity',active:true,executionSite:'dev198'}
const {uid,appId,openId:actor} = user
const checkedAt = '2026-12-15T06:00:00.000Z'

async function fixture(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(),'h-engine-'))
  t.after(() => rm(dataDir,{recursive:true,force:true}))
  const config = {dataDir,lookup:key => key===uid ? user : null,ready:async () => true,now:()=>Date.parse(checkedAt)}
  const call = (channel,body,who) => createAntigravityEngine(config)(channel,body,who)
  return {
    config,
    web:(body={},who=uid) => call('web',{appId,op:'get',...body},who),
    chat:(body={}) => call('engine',{uid,appId,actor,op:'get',...body}),
    report:(fields={}) => call('updates',{uid,appId,checkedAt,current:'1.5.9',latest:'1.5.31',status:'idle',...fields}),
  }
}

test('默认只影响已验证的本人助手，网页和私聊双向同步，Turbo 必须明确确认', async t => {
  const {web,chat,config} = await fixture(t)
  assert.deepEqual((await chat()).body,{ok:true,mode:'accept-edits'})
  assert.equal((await web()).body.mode,'accept-edits')
  for (const request of [web,chat]) {
    for (const mode of ['auto','other',null,'turbo']) assert.equal((await request({op:'mode',mode})).code,400)
    assert.equal((await request({op:'mode',mode:'turbo',confirmTurbo:'true'})).code,400)
  }
  const original = {...user}
  for (const mode of ['default','plan','accept-edits','turbo']) {
    const first = mode==='plan' || mode==='turbo' ? web : chat
    assert.equal((await first({op:'mode',mode,confirmTurbo:mode==='turbo'})).body.mode,mode)
    assert.equal((await web()).body.mode,mode)
    assert.deepEqual((await chat()).body,{ok:true,mode})
  }
  assert.deepEqual(user,original)
  const dir = path.join(config.dataDir,'antigravity-engine')
  const files = await readdir(dir)
  assert.equal(files.length,1)
  assert.equal((await stat(path.join(dir,files[0]))).mode & 0o777,0o600)
  config.lookup = () => ({...user,appId:'cli_replaced'})
  assert.equal((await chat()).code,403)
  assert.equal((await web({appId:'cli_replaced'})).body.mode,'accept-edits')
})

test('两个已验证租户共享 Turbo 规则，各自的网页、私聊和任务只读写本人的选择',async t=>{
  const {chat,web,config}=await fixture(t)
  const other={...user,uid:'u-second',appId:'cli_second',openId:'ou_second'}
  config.lookup=id=>[user,other].find(u=>u.uid===id)
  const second={uid:other.uid,appId:other.appId,actor:other.openId}
  const on={op:'mode',mode:'turbo',confirmTurbo:true}
  assert.equal((await chat({...second,...on})).body.mode,'turbo')
  assert.equal((await web({appId:other.appId},other.uid)).body.mode,'turbo')
  assert.equal((await chat()).body.mode,'accept-edits')
  assert.equal((await web({...on,appId:other.appId})).code,403)
  assert.equal((await chat({...second,actor})).code,403)
  assert.equal((await web(on)).body.mode,'turbo')
  assert.equal((await web({appId:other.appId,op:'mode',mode:'default'},other.uid)).body.mode,'default')
  assert.equal((await chat(second)).body.mode,'default')
  assert.equal((await chat()).body.mode,'turbo')
})

test('跨用户、非活跃助手、错 Bot、错站点、未通过执行验证和错操作人均不能读写',async t => {
  const {chat,web,report,config} = await fixture(t)
  for (const body of [{actor:'ou_else'},{actor:''},{uid:'else'},{appId:'cli_else'}]) {
    assert.equal((await chat(body)).code,403)
  }
  assert.equal((await web({},'else')).code,403)
  assert.equal((await web({appId:'cli_else'})).code,403)
  assert.equal((await web({uid})).code,400)
  assert.equal((await report({appId:'cli_else'})).code,403)
  for (const patch of [{active:false},{executionSite:'mini'},{openId:''}]) {
    config.lookup = () => ({...user,...patch})
    for (const req of [chat,web,report]) assert.equal((await req()).code,403)
  }
  config.lookup=()=>user
  config.ready=async()=>false
  for (const req of [chat,web,report]) assert.equal((await req()).code,403)
})

test('仅能请求检测到的新版本，模式保存、心跳与重复点击并发不丢请求，终态绑定任务与实机版本',async t => {
  const {chat,web,report} = await fixture(t)
  const update = {op:'update',version:'1.5.31'}
  assert.equal((await chat(update)).code,400)
  assert.equal((await web(update)).code,409)
  assert.deepEqual((await report()).body,{ok:true,request:null})
  assert.equal((await web()).body.canUpdate,true)
  assert.equal((await web({...update,version:'1.5.32'})).code,409)
  assert.equal((await web({...update,url:'https://invalid.example'})).code,400)
  const [a,b,c,d] = await Promise.all([web(update),chat({op:'mode',mode:'plan'}),report(),web(update)])
  assert.equal(a.body.pending,update.version)
  assert.equal(d.body.pending,update.version)
  assert.equal(b.body.mode,'plan')
  const request = c.body.request
  assert.equal(request.version,update.version)
  assert.ok(request.id)
  assert.deepEqual((await report()).body.request,request)
  assert.equal((await report({status:'error',requestId:'wrong'})).code,409)
  assert.equal((await report({status:'success',requestId:request.id})).code,409)
  assert.deepEqual((await report({status:'updating',requestId:request.id})).body.request,request)
  const done = {status:'success',requestId:request.id,current:update.version}
  assert.equal((await report(done)).body.request,null)
  assert.equal((await report(done)).body.request,null)
  assert.equal((await web()).body.canUpdate,false)
  assert.equal((await chat()).body.mode,'plan')
})

test('过期、错误和降级报告不开放更新，失败后能重新申请，旧回执不清除新请求', async t => {
  const {web,report,config} = await fixture(t)
  const up = {op:'update',version:'1.5.31'}
  for (const latest of ['1.4.55','1.5.9','1.5.1']) {
    await report({latest})
    assert.equal((await web()).body.canUpdate,false)
  }
  for (const invalid of [{latest:'1.5.90-beta'},{status:'running'},{checkedAt:'invalid'}]) {
    assert.equal((await report(invalid)).code,400)
  }
  await report()
  await web(up)
  const first = (await report()).body.request
  const failure = {requestId:first.id,status:'error',message:'验收未通过'}
  assert.equal((await report(failure)).body.request,null)
  assert.equal((await web(up)).code,409)
  await report()
  await web(up)
  const next = (await report()).body.request
  assert.notEqual(next.id,first.id)
  assert.deepEqual((await report(failure)).body.request,next)
  await report({...failure,requestId:next.id})
  await report()
  config.now=()=>Date.parse(checkedAt)+20*60_000
  assert.equal((await web()).body.stale,true)
  assert.equal((await web(up)).code,409)
})

test('引擎页面仅对已核验的执行席位提供双端模式与更新功能，脚本可解析', () => {
  const extras = {mySkills:[],sharedSkills:[],agyVerifySeat:true,agyExecutionReady:true,
    agyCatalog:{models:[],quota:[],checkedAt:Date.now()}}
  for (const patch of [{agyVerifySeat:false},{agyExecutionReady:false},{agyCatalog:null}]) {
    const hidden = dashboardPage(user,{...extras,...patch})
    assert.doesNotMatch(hidden,/id="agy-engine"|\/api\/antigravity\/engine/)
  }
  const standalone=dashboardPage({...user,uid:'u-second'}, {agyVerifySeat:false,agyExecutionReady:true})
  assert.match(standalone,/id="agy-mode"/)
  assert.ok(standalone.includes('/api/antigravity/engine'))
  assert.doesNotMatch(standalone,/id="agy-seat-frame"|agy-seat-01\.[^'"]+\/cli-/)
  const html = dashboardPage(user,extras)
  for (const id of ['agy-engine','agy-mode','agy-save-mode','agy-update']) assert.ok(html.includes('id="'+id+'"'))
  assert.match(html,/\/mode accept-edits/)
  assert.doesNotMatch(html,/<option value="auto">Auto/)
  for(const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(script[1])
})

test('执行渲染后的页面脚本，自动同步飞书设置，取消确认不提交，更新按钮只传展示版本',async t=>{
  const {web,chat,report}=await fixture(t)
  await report()
  const html = dashboardPage(user,{mySkills:[],sharedSkills:[],agyVerifySeat:true,
    agyExecutionReady:true,agyCatalog:{models:[],quota:[],checkedAt:Date.now()}})
  const start=html.indexOf("const panel = document.getElementById('agy-engine')")
  const script=html.slice(html.lastIndexOf(';(function ()',start),html.indexOf('async function saveAgyPreference',start))
  const fields=Object.fromEntries([...html.matchAll(/id="(agy-[a-z-]+)"/g)].map(m=>[m[1],{style:{}}]))
  fields['agy-engine'].dataset={app:appId}
  const mode=fields['agy-mode'], update=fields['agy-update'], save=fields['agy-save-mode']
  mode.options=['default','plan','accept-edits','turbo'].map(value=>({value,textContent:value}))
  const calls=[]
  let refresh,accept=false,done
  const api=async (url,body)=>{
    assert.equal(url,'/api/antigravity/engine')
    calls.push(body)
    done=web(body)
    return (await done).body
  }
  const flush=async()=>{await done; await delay(0)}
  new Function('api','window','document','setInterval',script)(
    api,{confirm:()=>accept},{getElementById:id=>fields[id]},cb=>{refresh=cb})
  await flush()
  assert.equal(mode.value,'accept-edits')
  assert.equal(update.disabled,false)
  await chat({op:'mode',mode:'plan'})
  refresh()
  await flush()
  assert.equal(mode.value,'plan')
  mode.value='turbo'
  mode.onchange()
  save.onclick()
  update.onclick()
  assert.deepEqual(calls.map(c=>c.op),['get','get'])
  accept=true
  save.onclick()
  await flush()
  assert.equal((await chat()).body.mode,'turbo')
  update.onclick()
  await flush()
  assert.equal(update.disabled,true)
  assert.deepEqual(calls.at(-1),{appId,op:'update',version:'1.5.31'})
})

test('隔离控制面 HTTP 核对登录、跨站请求、服务令牌，以及私聊与页面的双向回读',{timeout:20000},async t=>{
  for(const file of ['/srv/h-control/.env',new URL('../.env',import.meta.url)]) {
    await assert.rejects(lstat(file),{code:'ENOENT'},'必须在屏蔽真实控制面配置的隔离目录运行')
  }
  const dir=await mkdtemp(path.join(tmpdir(),'h-agy-http-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const second={...user,uid:'u-another',appId:'cli_another',openId:'ou_different'}
  const grok={...user,engine:'xai',uid:'u-grok',appId:'cli_grok',openId:'ou_grok'}
  const users={[uid]:user,[second.uid]:second,[grok.uid]:grok}
  await writeFile(path.join(dir,'users.json'),JSON.stringify({users}))
  // Stub only machine-bound attestation and QR generation. Exercise the real
  // session, user store, seat registration, bearer auth and HTTP routes.
  const hook=path.join(dir,'resolve.mjs'), loader=path.join(dir,'loader.mjs')
  await writeFile(hook,`export function resolve(s,c,next){
    const fake=code=>({url:'data:text/javascript,'+encodeURIComponent(code),shortCircuit:true})
    if(s==='qrcode')return fake('export default {}')
    if(c.parentURL?.endsWith('/server.mjs')){
      if(s==='./lib/antigravity-execution.mjs')return fake('export const canRunAntigravity=async()=>true')
      if(s==='./lib/runtime-release-provenance.mjs')return fake('export const createRuntimeReleaseProvenanceInspector=()=>({inspect:async()=>({state:"in_sync"})})')
    }
    return next(s,c)
  }`)
  await writeFile(loader,`import {register} from 'node:module';register(${JSON.stringify(pathToFileURL(hook).href)})`)
  const probe=net.createServer()
  await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve))
  const port=probe.address().port
  await new Promise(resolve=>probe.close(resolve))
  const origin='http://127.0.0.1:'+port,secret=()=>randomBytes(32).toString('base64url')
  const session=secret(), service=secret()
  const child=spawn(process.execPath,['--import',loader,fileURLToPath(new URL('../server.mjs',import.meta.url))],{
    cwd:dir,stdio:'ignore',env:{HOME:dir,PATH:path.dirname(process.execPath),HOST:'127.0.0.1',PORT:String(port),
      BASE_URL:origin,DATA_DIR:dir,VAULT_KEY_FILE:path.join(dir,'vault'),SERVICE_TOKEN:service,ADMIN_PASSWORD:secret(),
      SESSION_SECRET:session,H_AGY_SEAT01_VERIFY:'1',H_AGY_LOGIN_SEATS:JSON.stringify([user,second].map(u=>({owner:'agent:'+u.uid,seat:u.uid,site:'dev198',appId:u.appId})))},
  })
  try {
    let ready=false
    for(let n=0;n<90 && child.exitCode===null;n++){
      try {if ((await fetch(origin+'/healthz',{signal:AbortSignal.timeout(1800)})).ok) {ready=true;break}} catch {}
      await delay(70)
    }
    assert.ok(ready,'隔离控制面启动失败')
    const Cookie=createSessions({secret:session,baseUrl:origin}).issueCookie(uid).split(';')[0]
    const web={Cookie,Origin:origin}, auth={Authorization:'Bearer '+service}
    const get={appId,op:'get'}, query={...get,uid,actor}
    const post=(route,headers,body)=>fetch(origin+route,{method:'POST',headers:{'Content-Type':'application/json',...headers},
      body:JSON.stringify(body),signal:AbortSignal.timeout(3000)})
    const api='/api/antigravity/engine',internal='/internal/antigravity/engine',updates='/internal/antigravity/updates'
    const grokApi='/api/grok/mode', grokInternal='/internal/grok/mode'
    const grokWeb={...web,Cookie:createSessions({secret:session,baseUrl:origin}).issueCookie(grok.uid).split(';')[0]}
    const params={op:'get',appId:grok.appId}
    const bound={...params,uid:grok.uid,actor:grok.openId}
    assert.equal((await post(grokApi,web,params)).status,403)
    assert.equal((await post(grokApi,{...grokWeb,Origin:'https://other.example'},params)).status,403)
    assert.equal((await post(grokInternal,grokWeb,bound)).status,401)
    assert.equal((await post(grokInternal,auth,{...bound,actor})).status,403)
    assert.equal((await (await post(grokApi,grokWeb,params)).json()).mode,'turbo')
    assert.equal((await post(grokApi,grokWeb,{...params,op:'mode',mode:'default'})).status,200)
    assert.equal((await (await post(grokInternal,auth,bound)).json()).mode,'default')
    assert.equal((await post(grokInternal,auth,{...bound,op:'mode',mode:'accept-edits'})).status,200)
    assert.equal((await (await post(grokApi,grokWeb,params)).json()).mode,'accept-edits')
    assert.equal((await post(api,{},get)).status,401)
    assert.equal((await post(api,{...web,Origin:'https://other.example'},get)).status,403)
    assert.equal((await post(api,{...web,'Content-Type':'text/plain'},get)).status,403)
    assert.equal((await post(internal,web,query)).status,401)
    assert.equal((await post(updates,web,query)).status,401)
    assert.equal((await post(internal,auth,{...query,actor:'ou_other'})).status,403)
    assert.equal((await (await post(api,web,get)).json()).mode,'accept-edits')
    assert.equal((await post(api,web,{appId,op:'mode',mode:'turbo'})).status,400)
    assert.equal((await post(internal,auth,{...query,op:'mode',mode:'plan'})).status,200)
    assert.equal((await (await post(api,web,get)).json()).mode,'plan')
    assert.equal((await post(api,web,{appId,op:'mode',mode:'default'})).status,200)
    assert.equal((await (await post(internal,auth,query)).json()).mode,'default')
    const otherWeb={...web,Cookie:createSessions({secret:session,baseUrl:origin}).issueCookie(second.uid).split(';')[0]}
    const enable={appId:second.appId,op:'mode',mode:'turbo',confirmTurbo:true}
    assert.equal((await post(api,web,enable)).status,403)
    assert.equal((await post(api,otherWeb,enable)).status,200)
    const otherQuery={op:'get',uid:second.uid,appId:second.appId,actor:second.openId}
    assert.equal((await (await post(internal,auth,otherQuery)).json()).mode,'turbo')
    assert.equal((await (await post(internal,auth,query)).json()).mode,'default')
    const report={uid,appId,current:'1.5.22',latest:'1.5.31',status:'idle',checkedAt:new Date().toISOString()}
    assert.equal((await post(updates,auth,report)).status,200)
    assert.equal((await post(api,web,{appId,op:'update',version:report.latest})).status,200)
    assert.equal((await (await post(updates,auth,report)).json()).request.version,report.latest)
  } finally {
    if(child.exitCode===null && child.signalCode===null){
      const exit=once(child,'exit')
      child.kill('SIGTERM')
      await exit
    }
  }
})
