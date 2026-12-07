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
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

async function createFixture(t) {
  const createDirectory=await mkdtemp(path.join(tmpdir(),'h-base-create-'))
  t.after(()=>rm(createDirectory,{recursive:true,force:true}))
  const rows=new Map(), calls=[]
  const args={original:{msg_type:'text',body:{content:'{"text":"https://team.feishu.cn/base/One"}'}},
    link:0,action:'+record-upsert',options:{'table-id':'tblA','create-key':'order-1',json:{订单:'one',金额:12}},
    owner:['tenant','app','person','chat'],messageId:'one',createDirectory,check:async s=>assert.equal(s,'office-base-write'),
    cli:async argv=>{
      calls.push(argv)
      assert.ok(argv.includes('user') && argv.includes('One') && !argv.includes('--create-key'))
      if(argv[1]==='+record-upsert'){
        assert.ok(!argv.includes('--record-id'))
        const id='rec'+(rows.size+1)
        rows.set(id,JSON.parse(argv[argv.indexOf('--json')+1]))
        return {created:true,record:{record_id_list:[id]}}
      }
      assert.equal(argv[1],'+record-get')
      const id=argv[argv.indexOf('--record-id')+1],fields=rows.get(id)
      return {fields:Object.keys(fields),record_id_list:[id],data:[Object.values(fields)]}
    }}
  return {args,rows,calls}
}
test('create reads exact record back and repeated business keys survive new messages and JSON field order',async t=>{
  const {args,rows}=await createFixture(t)
  const first=await runTenantBase(args)
  assert.equal(first.verified,true)
  assert.equal(first.receipt.record_id,'rec1')
  const again=await runTenantBase({...args,messageId:'two',options:{...args.options,json:{金额:12,订单:'one'}}})
  assert.deepEqual(again,first)
  const conflict=await runTenantBase({...args,options:{...args.options,json:{金额:99}}})
  assert.equal(conflict.verified,false)
  assert.equal(rows.size,1)
  const distinct=await runTenantBase({...args,options:{...args.options,'create-key':'order-2'}})
  assert.equal(distinct.receipt.record_id,'rec2')
})
test('concurrent identical creates without explicit keys cannot issue two writes',async t=>{
  const {args,rows}=await createFixture(t)
  delete args.options['create-key']
  const results=await Promise.all(Array.from({length:8},()=>runTenantBase(args)))
  assert.ok(results.some(r=>r.verified))
  assert.equal(rows.size,1)
  assert.equal((await runTenantBase(args)).verified,true)
})
test('lost POST response never reissues create, and missing grant never consumes intent',async t=>{
  const {args,rows,calls}=await createFixture(t)
  await assert.rejects(runTenantBase({...args,check:async()=>{throw Error('off')}}))
  assert.equal(calls.length,0)
  const lost=await runTenantBase({...args,cli:async a=>{await args.cli(a);throw Error('transport')}})
  assert.equal(lost.verified,false)
  assert.equal((await runTenantBase(args)).verified,false)
  assert.equal(rows.size,1)
  assert.equal(calls.length,1)
})
test('invalid field arrays, caller supplied targets and keys on updates fail without a write',async t=>{
  const {args,calls}=await createFixture(t)
  for(const extra of [{json:[]},{'base-token':'X'},{'record-id':'rec1'},{'create-key':' '},{'record-id':''}]){
    await assert.rejects(runTenantBase({...args,options:{...args.options,...extra}}))
  }
  assert.equal(calls.length,0)
})

test('ambiguous native id lists cannot verify or post again',async t=>{
  const {args,rows}=await createFixture(t)
  const result=await runTenantBase({...args,cli:async a=>{
    const {record}=await args.cli(a)
    return {created:true,record:{record_id_list:[...record.record_id_list,'recElse']}}
  }})
  assert.equal(result.verified,false)
  assert.equal((await runTenantBase(args)).verified,false)
  assert.equal(rows.size,1)
})

test('single select returns one name inside an array and matches by field id as well as name',async t=>{
  const {args}=await createFixture(t)
  const nativeGet=async argv=>{
    if(argv[1]==='+record-upsert')return {created:true,record:{record_id_list:['recSelect']}}
    return {fields:['型号','金额'],field_id_list:['fldA','fldB'],field_type_list:['select','number'],
      record_id_list:['recSelect'],data:[[['新型号'],3348.25]]}
  }
  for(const field of ['型号','fldA']){
    const options={'table-id':'tblA','create-key':field,json:{[field]:'新型号','金额':3348.25}}
    assert.equal((await runTenantBase({...args,options,cli:nativeGet})).verified,true)
  }
})
