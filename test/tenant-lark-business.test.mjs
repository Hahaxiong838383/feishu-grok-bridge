import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {runLarkBusiness} from '../lib/tenant-lark-business.mjs'

async function setup(t){
 const directory=await mkdtemp(path.join(tmpdir(),'lark-business-test-'))
 t.after(()=>rm(directory,{recursive:true,force:true}))
 const calls=[]
 const options={name:'方案',fields:[{type:'text',name:'情景'}]}
 const req={mode:'run',command:['base','+table-create'],options}
 const planned={method:'POST',url:'/open-apis/base/v3/bases/Fake/tables',body:options}
 let risk='write',allow=true,human=false,uncertain=false
 const run=(request=req)=>runLarkBusiness({directory,origin:['tenant','dm','message'],request,
   check:async()=>{if(!allow)throw Error('revoked')},
   confirm:async()=>human,plan:async argv=>argv.includes('--help')?'Risk: '+risk:JSON.stringify({ok:true,identity:'user',dry_run:true,data:{api:[planned]}}),
   cli:async argv=>{calls.push(argv);if(uncertain)throw Error('lost');return {table_id:'tblNew'}}})
 return {run,calls,req,planned,revoke:()=>allow=false,high:()=>risk='high-risk-write',confirm:()=>human=true,lose:()=>uncertain=true}
}
test('official plans forward business JSON with tenant user identity and suppress duplicate submissions',async t=>{
 const f=await setup(t)
 assert.ok((await f.run({...f.req,mode:'preview'})).verified)
 await Promise.all([f.run(),f.run()]);assert.equal(f.calls.length,1)
 assert.deepEqual(f.calls[0],['api','POST',f.planned.url,'--as','user','--data',JSON.stringify(f.req.options)])
 assert.equal((await f.run()).data.table_id,'tblNew')
 f.revoke();await assert.rejects(f.run(),/revoked/)
})
test('high risk operations require independent approval of the exact plan, lost responses are not retried',async t=>{
 const f=await setup(t);f.high()
 assert.equal((await f.run()).verified,false);assert.equal(f.calls.length,0)
 f.confirm();f.lose();assert.equal((await f.run()).verified,false)
 assert.equal((await f.run()).verified,false);assert.equal(f.calls.length,1)
})
test('discovery works without authority to run auth commands, change identity or read host files',async t=>{
 const f=await setup(t)
 assert.ok((await f.run({mode:'help',command:[]})).domains.includes('sheets'))
 for(const request of [{...f.req,command:['auth','token']},...['yes','profile','file','as','jq'].map(key=>({...f.req,options:{[key]:'x'}})),{...f.req,options:{fields:'@/tmp/secret'}}]){
  assert.equal((await f.run(request)).verified,false)
 }
 for(const url of ['https://other.invalid/open-apis/base/v3/bases/a','/open-apis/auth/v3/app_access_token/internal','/open-apis/base/v3/../v3/bases/a']){
  f.planned.url=url;assert.equal((await f.run()).verified,false)
 }
 assert.equal(f.calls.length,0)
})

const shareCommand=['drive','permission.public','patch']
const token='FakeDocument123'
const target='/open-apis/drive/v1/permissions/'+token+'/public'
async function sharing(t,{risk='high-risk-write (requires explicit user confirmation to execute)',status='open',alter,deny=false}={}){
  const directory=await mkdtemp(path.join(tmpdir(),'h-share-test-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const calls=[],reviews=[]
  const run=(options,mode='run',command=shareCommand)=>runLarkBusiness({
    directory,origin:['tenant','dm','message'],request:{mode,command,options},
    check:async()=>{},confirm:async d=>{reviews.push(d);return !deny},
    plan:async args=>{
      if(args.includes('--help'))return 'Update common settings\n\nRisk: '+risk+'\n'
      const get=k=>args.find(a=>a.startsWith('--'+k+'='))?.slice(k.length+3)
      const call={method:'PATCH',url:target,params:{type:get('type')},body:JSON.parse(get('data'))}
      alter?.(call)
      return JSON.stringify({ok:true,identity:'user',dry_run:true,data:{api:[call]}})
    },
    cli:async args=>{
      calls.push(args)
      if(args[0]==='api')return {permission_public:{external_access:true}}
      if(status instanceof Error)throw status
      return {permission_public:{external_access_entity:status}}
    },
  })
  return {run,calls,reviews}
}

test('分享开关使用本人身份单次 PATCH，核对回读，预览不写，重复提交不重写',async t=>{
  const f=await sharing(t)
  for(const type of ['sheet','bitable','file','docx']){
    const options={token,type,data:{external_access:true}}
    const preview=await f.run(options,'preview')
    assert.equal(preview.risk,'high-risk-write')
    assert.deepEqual(preview.plan,[{method:'PATCH',url:target,params:{type},body:options.data}])
    const result=await f.run(options)
    assert.equal(result.verified,true)
    assert.equal(result.data.permission_public.external_access_entity,'open')
    assert.deepEqual(await f.run({params:{token,type},data:{external_access_entity:'open'}}),result)
    assert.deepEqual(f.calls.slice(-2),[
      ['api','PATCH',target,'--as','user','--params',JSON.stringify({type}),'--data','{"external_access":true}'],
      ['drive','+permission-get-setting','--token',token,'--type',type,'--as','user'],
    ])
  }
  assert.equal(f.reviews.length,4)
  assert.equal(f.calls.length,8)
})

test('只允许开启外分享，不能夹带链接公开、改变协作者、替换目标或放开其他命令',async t=>{
  const opts={token,type:'sheet',data:{external_access:true}}
  const f=await sharing(t)
  for(const patch of [{yes:true},{as:'bot'},{params:{token,type:'file'}},{token:'../alias'},{type:'wiki'},
    {data:{external_access:false}},{data:{external_access:'true'}},{data:{external_access_entity:'closed'}},
    {data:{external_access:true,link_share_entity:'anyone_editable'}},{data:'@sensitive'}])
    assert.equal((await f.run({...opts,...patch})).verified,false)
  assert.equal((await f.run(opts,'run',['drive','permission.members','create'])).verified,false)
  assert.equal(f.calls.length+f.reviews.length,0)
  for(const alter of [c=>c.url=target+'?extra=true',c=>c.method='POST',c=>c.body.invite_external=true,
      c=>c.params.type='file',c=>c.url=target.replace(token,'Other')]){
    const g=await sharing(t,{alter})
    assert.equal((await g.run(opts)).verified,false)
    assert.equal(g.calls.length+g.reviews.length,0)
  }
})

test('拒绝审批、读回关闭和读回权限不足都不能返回假成功',async t=>{
  const opts={token,type:'file',data:{external_access:true}}
  const denied=await sharing(t,{deny:true})
  assert.equal((await denied.run(opts)).verified,false)
  assert.equal(denied.reviews.length,1)
  assert.equal(denied.calls.length,0)
  for(const status of ['closed','partner',new Error('timeout')]){
    const f=await sharing(t,{status})
    assert.equal((await f.run(opts)).verified,false)
    assert.equal((await f.run(opts)).verified,false)
    assert.equal(f.calls.filter(a=>a[1]==='PATCH').length,1)
  }
  const err=Object.assign(new Error('scope'),{code:'H_LARK_PERMISSION_REQUIRED'})
  const g=await sharing(t,{status:err})
  await assert.rejects(g.run(opts),{code:err.code})
  await g.run(opts).catch(()=>{})
  assert.equal(g.calls.filter(a=>a[1]==='PATCH').length,1)
})

test('飞书 91011 是安全标签禁止，按文档回执返回，不发授权卡、不重复提交或泄露诊断',async t=>{
  const {buildSandboxSpec}=await import('../lib/sandbox.mjs')
  const {createTenantLarkCli}=await import('../lib/tenant-lark-cli.mjs')
  const spec=buildSandboxSpec({kind:'user',uid:'one',allowedRoots:['/tmp/one']})
  const directory=await mkdtemp(path.join(tmpdir(),'h-label-test-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  let writes=0,auth=0
  const diagnostic=JSON.stringify({ok:false,error:{type:'api',subtype:'unknown',code:91011,message:'sensitive message',log_id:'sensitive log'}})
  for(const failedExit of [true,false]){
    const cli=createTenantLarkCli(spec,undefined,{onPermission:()=>auth++,executeCli:async()=>{
      writes++
      if(failedExit)throw Object.assign(new Error('private'),{code:1,stderr:diagnostic})
      return {stdout:diagnostic}
    }})
    const options={token,type:'sheet',data:{external_access:true}}
    const call={method:'PATCH',url:target,body:options.data,params:{type:options.type}}
    const run=()=>runLarkBusiness({directory,origin:['tenant',failedExit],cli,check:async()=>{},confirm:async()=>true,
      request:{command:shareCommand,mode:'run',options},
      plan:async args=>args.includes('--help')?'Risk: high-risk-write (confirm)':JSON.stringify({ok:true,identity:'user',dry_run:true,data:{api:[call]}})})
    const result=await run()
    assert.equal(result.verified,false)
    assert.equal(result.providerCode,91011)
    assert.match(result.message,/安全标签/)
    assert.ok(!JSON.stringify(result).includes('sensitive'))
    assert.match(result.message,/外部受控/)
  }
  assert.equal(writes,2)
  assert.equal(auth,0)
})

test('同一条任务在密级调整后可重试已明确拒绝的外分享，成功后仍去重',async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'h-reclassify-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const options={token,type:'sheet',data:{external_access:true}}
  const call={method:'PATCH',url:target,body:options.data,params:{type:options.type}}
  let writes=0
  const run=()=>runLarkBusiness({directory,origin:['tenant','same-message'],check:async()=>{},confirm:async()=>true,
    request:{command:shareCommand,mode:'run',options},
    plan:async args=>args.includes('--help')?'Risk: high-risk-write':JSON.stringify({ok:true,identity:'user',dry_run:true,data:{api:[call]}}),
    cli:async args=>{
      if(args[0]==='api' && ++writes===1)throw Object.assign(Error(),{providerCode:91011})
      return {permission_public:{external_access_entity:'open'}}
    }})
  assert.equal((await run()).providerCode,91011)
  assert.equal((await run()).verified,true)
  assert.equal((await run()).verified,true)
  assert.equal(writes,2)
})

test('飞书要求密级审批时标记文档待审批，不触发 OAuth，不循环提交',async t=>{
  const {buildSandboxSpec}=await import('../lib/sandbox.mjs')
  const {createTenantLarkCli}=await import('../lib/tenant-lark-cli.mjs')
  const directory=await mkdtemp(path.join(tmpdir(),'h-label-approval-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  let writes=0
  const cli=createTenantLarkCli(buildSandboxSpec({kind:'user',uid:'one',allowedRoots:['/tmp/one']}),undefined,{
    executeCli:async()=>{writes++;return {stdout:JSON.stringify({ok:false,error:{type:'api',code:1063013}})}}})
  const call={method:'PATCH',url:'/open-apis/drive/v2/files/'+token+'/secure_label',body:{id:'123'},params:{type:'sheet'}}
  const run=()=>runLarkBusiness({directory,origin:['seat','msg'],cli,check:async()=>{},confirm:async()=>true,
    request:{command:['drive','+secure-label-update'],mode:'run',options:{token,type:'sheet','label-id':'123'}},
    plan:async args=>args.includes('--help')?'Risk: write':JSON.stringify({ok:true,identity:'user',dry_run:true,data:{api:[call]}})})
  assert.equal((await run()).providerCode,1063013)
  assert.match((await run()).message,/审批/)
  assert.equal(writes,1)
})
