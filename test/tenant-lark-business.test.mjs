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
