import assert from 'node:assert/strict'
import test from 'node:test'
import {runTenantBase} from '../lib/tenant-lark-office.mjs'
const original={msg_type:'text',body:{content:JSON.stringify({text:'https://team.feishu.cn/wiki/N?table=blkA'})}}
test('official record update is pinned to the owner-shared base and read back under the same identity',async()=>{
  const calls=[],scopes=[]
  const args={original,link:0,action:'+record-upsert',options:{'table-id':'tblA','record-id':'rec1',json:{金额:9}},check:async s=>scopes.push(s),
    cli:async argv=>{calls.push(argv);return argv[0]==='api'?{node:{obj_type:'bitable',obj_token:'Base'}}:{fields:['金额'],record_id_list:['rec1'],data:[[9]]}}}
  await runTenantBase(args)
  assert.deepEqual(calls.slice(1).map(a=>a[1]),['+record-get','+record-upsert','+record-get'])
  assert.ok(calls.every(a=>a.includes('user')));assert.ok(calls.slice(1).every(a=>a.includes('Base')))
  await assert.rejects(runTenantBase({...args,options:{...args.options,'base-token':'Another'}}))
  await assert.rejects(runTenantBase({...args,action:'+record-delete'}))
  await assert.rejects(runTenantBase({...args,options:{...args.options,json:'@private-file'}}))
  await assert.rejects(runTenantBase({...args,check:async()=>{throw Error('off')}}))
})
test('read-only original dashboard scope cannot silently read its source tables',async()=>{
  await assert.rejects(runTenantBase({original,link:0,action:'+table-list',options:{},cli:async()=>({node:{obj_type:'bitable',obj_token:'Base'}}),check:async s=>{if(s==='office-base-write')throw Error('denied')}}))
})
