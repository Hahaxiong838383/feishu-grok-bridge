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
  const calls=[];const cli=async argv=>{calls.push(argv);return argv[1]==='+workbook-info' ? {sheets:[{sheet_id:'tab1',title:'private'},{sheet_id:'tab2',title:'active',row_count:1000,column_count:80}]} : {ranges:[{range:'O23:O25',actual_range:'O23:O25',row_indices:[23,24,25],col_indices:['O'],cells:[[{value:'X'}],[{}],[{value:0}]]}]}}
  const r=await run('sheets/Workbook?sheet=tab2&range=C3%3AO25',{page:'3'},cli)
  assert.deepEqual(r.values,[['X'],[null],[0]]);assert.equal(calls[1][1],'+cells-get');assert.equal(r.range,'O23:O25');assert.equal(r.more,false);assert.equal(calls[1].includes('tab2'),true);assert.equal(r.tabs,undefined)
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
test('readback rejects clipped or shifted Sheets results and preserves empty cells',async()=>{
  const part={range:'A1:A1',actual_range:'A1:A1',row_indices:[1],col_indices:['A'],cells:[[{value:false}]]}
  const read=body=>run('sheets/Workbook?sheet=tab1&range=A1',{},async argv=>argv[1]==='+workbook-info'?
    {sheets:[{sheet_id:'tab1',sheet_name:'工作表一',row_count:20,column_count:20}]}:body)
  const r=await read({ranges:[part]});assert.equal(r.sheet,'工作表一');assert.deepEqual(r.values,[[false]])
  for(const body of [{ranges:[part],has_more:true},{ranges:[{...part,truncated:true}]},{ranges:[{...part,row_indices:[2]}]},
    {ranges:[{...part,col_indices:['B']}]},{ranges:[{...part,actual_range:'A2:A2'}]},{ranges:[{...part,cells:[]}]}])
    await assert.rejects(read(body))
})

test('完整的小文档直接读取 Markdown，保留表格结构，不为每页重扫前缀',async()=>{
  let calls=0
  const text='标题\n|列一|列二|\n|1|2|'
  const r=await run('docx/Example',{},async argv=>{
    calls++
    assert.deepEqual(argv,['docs','+fetch','--doc','Example','--doc-format','markdown','--as','user','--format','json'])
    return {document:{document_id:'Example',content:text}}
  })
  assert.deepEqual(r,{kind:'document',page:0,text,more:false})
  assert.equal(calls,1)
})
test('文档正文过长或被截断时回到原分块读取，始终校验权限和对象',async()=>{
  for(const extra of [{has_more:true},{truncated:true},{document:{document_id:'Example',content:'文'.repeat(15000)}}]){
    const r=await run('docx/Example',{},async argv=>argv[0]==='docs'?
      {document:{document_id:'Example',content:'前缀'},...extra}:{items:[],has_more:true,page_token:'next'})
    assert.deepEqual(r,{kind:'document',page:0,blocks:[],more:true})
  }
  await assert.rejects(run('docx/Example',{},async()=>({document:{document_id:'Other',content:'x'}})))
})
