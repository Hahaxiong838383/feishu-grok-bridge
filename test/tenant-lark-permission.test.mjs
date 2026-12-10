import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtemp, rm} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {tenantLarkPermission} from '../lib/tenant-lark-permission.mjs'
import {createTenantLarkCli} from '../lib/tenant-lark-cli.mjs'
import {buildSandboxSpec} from '../lib/sandbox.mjs'
import {normalizeRunnerError} from '../lib/runner-adapter.mjs'
import {authorizationPlanForPermission, buildPermissionCard, classifyThrown} from '../lib/feishu-permission.mjs'
import {createLarkPermissionWaits} from '../lib/lark-permission-waits.mjs'
import {runLarkBusiness} from '../lib/tenant-lark-business.mjs'
import {baseCatalog,linkedBaseCreateRequest} from '../lib/tenant-lark-office.mjs'

const doc={ok:false,error:{type:'authorization',subtype:'missing_scope',missing_scopes:['base:template:read'],identity:'user',message:'private diagnostic'}}
const argv=['api','GET','/open-apis/base/v3/templates','--as','user']
test('真实 CLI 格式经原租户调用、执行器和公共授权卡，仅带当前业务所缺 scope',async()=>{
 const spec=buildSandboxSpec({kind:'user',uid:'one',allowedRoots:['/tmp/one']})
 for(const failedExit of [true,false]){
  let captured
  const cli=createTenantLarkCli(spec,undefined,{onPermission:e=>{captured=e},executeCli:async()=>{
   if(failedExit)throw Object.assign(new Error('hidden'),{code:1,stderr:JSON.stringify(doc)})
   return {stdout:JSON.stringify(doc)}
  }})
  await assert.rejects(cli(argv),e=>e===captured)
  const normalized=normalizeRunnerError(captured,'antigravity')
  const cls=classifyThrown(JSON.parse(JSON.stringify(normalized)))
  assert.deepEqual(authorizationPlanForPermission(cls),{scopes:['base:template:read'],domains:[],recommend:false})
  const card=buildPermissionCard(cls,{appId:'cli_test',userAuthUrl:'https://accounts.feishu.cn/oauth/v1/device/verify?test'})
  assert.deepEqual(card.buttons.map(b=>b.text),['授权当前机器人'])
  assert.ok(!JSON.stringify(normalized).includes('private diagnostic'))
 }
})
test('应用身份、用户登录、资源 ACL 和不确定结果各走原有语义',()=>{
 const change=more=>tenantLarkPermission({ok:false,error:{...doc.error,...more}},argv)
 assert.equal(authorizationPlanForPermission(classifyThrown(change({identity:'bot',subtype:'app_scope_not_applied'}))),null)
 assert.deepEqual(authorizationPlanForPermission(classifyThrown(change({type:'authentication',subtype:'token_missing',missing_scopes:[]}))),{domains:['base'],scopes:[],recommend:false})
 for(const subtype of ['access_denied','not_found','forbidden','network_timeout'])assert.equal(change({subtype}),null)
 assert.equal(tenantLarkPermission({ok:true,data:doc},argv),null)
})
test('同一权限同一会话单卡，多个等待任务各续一次，其他会话和过期任务隔离',async()=>{
 let clock=0
 const q=createLarkPermissionWaits({now:()=>clock,ttl:1000})
 const events=[]
 const a=q.join('A','scope',()=>events.push(1)), b=q.join('A','scope',()=>events.push(2))
 const c=q.join('B','scope',()=>events.push(3))
 assert.ok(a.fresh&&!b.fresh&&c.fresh)
 a.entry.delivered(true);assert.equal(await b.entry.ready,true)
 await Promise.all([a.entry.resume(),b.entry.resume()])
 assert.deepEqual(events,[1,2]);assert.equal(q.forChat('A').length,0)
 clock=1000;await c.entry.resume();assert.deepEqual(events,[1,2])
})
test('明确拒绝的写请求在授权后可重试，已经确认的写入只出站一次',async t=>{
 const directory=await mkdtemp(path.join(tmpdir(),'tenant-scope-'))
 t.after(()=>rm(directory,{recursive:true,force:true}))
 let granted=false,attempts=0
 const args={request:{command:['base','+table-create'],options:{name:'test'},mode:'run'},plan:async x=>x.includes('--help')?'Risk: write':JSON.stringify({ok:true,identity:'user',dry_run:true,data:{api:[{method:'POST',url:'/open-apis/base/v3/bases/fixture/tables'}]}}),
 cli:async()=>{attempts++;if(!granted)throw tenantLarkPermission(doc,argv);return {id:'tblTest'}},check:async()=>{},directory,origin:['tenant','original-message']}
 await assert.rejects(runLarkBusiness(args),{code:'H_LARK_PERMISSION_REQUIRED'})
 granted=true;assert.ok((await runLarkBusiness(args)).verified);assert.ok((await runLarkBusiness(args)).verified)
 assert.equal(attempts,2)
})
test('旧工具目录和原消息链接能发现并调用统一的建表入口，禁止替换目标 Base',async()=>{
 const original={msg_type:'text',body:{content:JSON.stringify({text:'https://example.feishu.cn/base/Bascatalogsample1'})}}
 assert.ok(!baseCatalog(false).write.includes('+table-create'))
 assert.ok(baseCatalog(true).write.includes('+table-create')&&baseCatalog(true).write.includes('+field-create'))
 const src={original,link:0,action:'+table-create',options:{name:'test',fields:[{name:'情景',type:'text'}]},check:async s=>assert.equal(s,'office-business')}
 assert.deepEqual((await linkedBaseCreateRequest(src)).options,{...src.options,'base-token':'Bascatalogsample1'})
 await assert.rejects(linkedBaseCreateRequest({...src,options:{...src.options,'base-token':'other'}}))
})
