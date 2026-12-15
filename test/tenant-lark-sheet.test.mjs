import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { appendSheetRow } from '../lib/tenant-lark-sheet.mjs'

const original = url=>({msg_type:'text',body:{content:JSON.stringify({text:'https://example.feishu.cn/'+url})}})
async function fixture(t) {
  const directory=await mkdtemp(path.join(tmpdir(),'h-sheet-test-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const rows=[['ID','简介']]
  let posts=0,loseReceipt=false
  const args={original:original('wiki/Node?sheet=Tab1'),link:0,owner:['owner'],directory,
    request:{sheet:'测试',keyHeader:'ID',headers:[...rows[0]],values:['ID-01','虚构简介']},
    check:async s=>assert.equal(s,'office-sheet-append'),
    cli:async a=>{
      if (a.includes('/open-apis/wiki/v2/spaces/get_node')) return {node:{obj_type:'sheet',obj_token:'Book'}}
      if (a[1]==='+workbook-info') return {sheets:[{sheet_id:'Tab1',title:'测试',row_count:100,column_count:6}]}
      if (a[1]==='+cells-search') {
        assert.ok(a.includes('--match-entire-cell') && a.includes('--match-case'))
        const key=a.find(v=>v.startsWith('--find=')).slice(7)
        const matches=rows.flatMap((r,i)=>r[0]===key?[{sheet_id:'Tab1',address:'A'+(i+1),value:r[0]}]:[])
        return {has_more:false,total_matches:matches.length,matches}
      }
      if (a[1]==='GET') {
        const range=a[2].split('/').at(-1), n=Number(range.match(/!A(\d+):/)[1])
        return {spreadsheetToken:'Book',valueRange:{range,majorDimension:'ROWS',values:[rows[n-1]]}}
      }
      assert.equal(a[1],'POST')
      assert.deepEqual(JSON.parse(a[a.indexOf('--params')+1]),{insertDataOption:'INSERT_ROWS'})
      const {valueRange}=JSON.parse(a[a.indexOf('--data')+1])
      posts++;rows.push(...valueRange.values)
      if (loseReceipt) throw Error('response lost')
      return {spreadsheetToken:'Book',updates:{spreadsheetToken:'Book',updatedRange:'Tab1!A'+rows.length+':B'+rows.length,updatedRows:1}}
    }}
  return {run:extra=>appendSheetRow({...args,...extra}),rows,args,posts:()=>posts,lose:()=>{loseReceipt=true}}
}

test('new rows and concurrent repeats perform one append, confirmed against the real row shape',async t=>{
  const f=await fixture(t)
  await Promise.all([f.run(),f.run()])
  assert.equal(f.posts(),1);assert.equal(f.rows.length,2)
  assert.deepEqual(await f.run(),{verified:true,created:false,range:'Tab1!A2:B2'})
  const conflict=await f.run({request:{...f.args.request,values:['ID-01','更改']}})
  assert.equal(conflict.verified,false);assert.equal(conflict.created,false)
  assert.equal(conflict.status,'conflict');assert.equal(conflict.range,'Tab1!A2:B2')
  assert.deepEqual(f.rows[1],['ID-01','虚构简介'])
  assert.equal(f.posts(),1)
})

test('a lost append response is reconciled by key and full-row readback without a second POST',async t=>{
  const f=await fixture(t);f.lose()
  assert.equal((await f.run()).verified,false)
  assert.equal((await f.run()).verified,true)
  f.rows.pop()
  assert.equal((await f.run()).verified,false)
  assert.equal(f.posts(),1)
})

test('existing grants, restricted links, multiple matching keys and mismatched headers cannot authorize an append',async t=>{
  const f=await fixture(t)
  await assert.rejects(f.run({check:async s=>{if(s!=='office-base-write')throw Error('not granted')}}))
  for(const url of ['base/Book','sheets/Book?range=A1','wiki/Node?sheet=Other','wiki/Node#Block'])
    await assert.rejects(f.run({original:original(url)}))
  await assert.rejects(f.run({request:{...f.args.request,headers:['ID','其他列']}}))
  await assert.rejects(f.run({request:{...f.args.request,values:['ID-01','=A1']}}))
  f.rows.push(['ID-01','虚构简介'],['ID-01','other']);await assert.rejects(f.run(),/多行/)
  assert.equal(f.posts(),0)
})
