import assert from 'node:assert/strict'
import test from 'node:test'
import {readLinkedOffice} from '../lib/antigravity-linked-office.mjs'
const root='https://team.feishu.cn/'
function run(path,args,cli,check=async()=>{}) {
  return readLinkedOffice({original:{msg_type:'text',body:{content:JSON.stringify({text:root+path})}},args:{link:'0',page:'0',...args},cli,check})
}
test('wiki document uses the resolved object, honours a block anchor and revocation',async()=>{
  const calls=[]
  const cli=async argv=>{
    calls.push(argv)
    if(argv.includes('/open-apis/wiki/v2/spaces/get_node'))return {node:{obj_type:'docx',obj_token:'Actual'}}
    return {block:{block_id:'Block',text:{elements:[{text_run:{content:'正文'}}]}}}
  }
  const r=await run('wiki/Node#Block',{},cli)
  assert.equal(r.text,'正文');assert.ok(calls[1].includes('/open-apis/docx/v1/documents/Actual/blocks/Block'))
  await assert.rejects(run('wiki/Node?table=tblOther',{},cli))
  await assert.rejects(run('docx/Actual',{},cli,async()=>{throw Error('off')}))
})
test('sheet pages never leave the linked tab or cell range',async()=>{
  const calls=[];const cli=async argv=>{calls.push(argv);return argv[1]==='+info' ? {sheets:[{sheet_id:'tab1',title:'private'},{sheet_id:'tab2',title:'active',row_count:1000,column_count:80}]}:{values:[['X']]}}
  const r=await run('sheets/Workbook?sheet=tab2&range=C3%3AO25',{page:'3'},cli)
  assert.equal(r.range,'O23:O25');assert.equal(r.more,false);assert.equal(calls[1].includes('tab2'),true);assert.equal(r.tabs,undefined)
  await assert.rejects(run('sheets/Workbook?sheet=tab2',{tab:'1'},cli))
  await assert.rejects(run('sheets/Workbook?sheet=tab2&range=a1',{},cli))
})
test('document pagination stays on the bound document',async()=>{
  let calls=0
  const r=await run('docx/A',{page:'1'},async argv=>{
    assert.ok(argv.includes('/open-apis/docx/v1/documents/A/blocks'))
    if(++calls===1)return {items:[],has_more:true,page_token:'next'}
    assert.ok(argv.at(-1).includes('next'))
    return {items:[{block_type:2,text:{elements:[{text_run:{content:'第二页'}}]}}],has_more:false}
  })
  assert.equal(r.blocks[0].text,'第二页');assert.equal(r.more,false)
})
