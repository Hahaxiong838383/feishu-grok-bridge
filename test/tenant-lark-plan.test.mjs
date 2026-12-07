import test from 'node:test'
import assert from 'node:assert/strict'
import {plannedLarkRead} from '../lib/tenant-lark-plan.mjs'
const original={msg_type:'text',body:{content:JSON.stringify({text:'https://example.feishu.cn/docx/Bound'})}}
const req={original,link:0,argv:['docs','+fetch','--doc-format','markdown'],check:async()=>{}}
test('use the installed CLI plan with a single bound resource and recheck revocation',async()=>{
  let called=0
  const cli=async args=>{called++;assert.ok(args.includes('Bound'));return args.includes('--dry-run')?
    {api:[{url:'/open-apis/docs_ai/v1/documents/Bound/fetch',method:'POST'}]}:{document:{content:'ok'}}}
  assert.equal((await plannedLarkRead({...req,cli})).data.document.content,'ok')
  assert.equal(called,2)
  const denied=[{method:'PATCH',url:'/open-apis/docs_ai/v1/documents/Bound/fetch'},
    {method:'GET',url:'/open-apis/docs_ai/v1/documents/Other'},{method:'GET',url:'https://untrusted.test/open-apis/docs_ai/v1/documents/Bound'}]
  for(const item of denied)await assert.rejects(plannedLarkRead({...req,cli:async()=>({api:[item]})}))
  await assert.rejects(plannedLarkRead({...req,argv:['docs','+fetch','--as','bot'],cli}))
  await assert.rejects(plannedLarkRead({...req,argv:['docs','+fetch','--keyword','@/home/user'],cli}))
})
test('only the matching official Sheets read tool on the linked workbook can execute',async()=>{
  const input={excel_id:'Bound',sheet_id:'tab1',ranges:['A1:B2'],cell_limit:1000000000,max_chars:500000}
  const plan={method:'POST',url:'/open-apis/sheet_ai/v2/spreadsheets/Bound/tools/invoke_read',body:{tool_name:'get_cell_ranges',input:JSON.stringify(input)}}
  const options={...req,original:{msg_type:'text',body:{content:'{"text":"https://example.feishu.cn/sheets/Bound"}'}},argv:['sheets','+cells-get','--sheet-id','tab1','--range','A1:B2']}
  const cli=step=>async a=>a.includes('--dry-run')?{api:[step]}:{ok:true}
  assert.equal((await plannedLarkRead({...options,cli:cli(plan)})).verified,true)
  for(const step of [{...plan,url:plan.url.replace('invoke_read','invoke_write')},{...plan,body:{...plan.body,tool_name:'set_cell_range'}},
    {...plan,body:{...plan.body,input:JSON.stringify({...input,excel_id:'Other'})}},{...plan,body:{...plan.body,input:JSON.stringify({...input,ranges:['G9:G9']})}}])
    await assert.rejects(plannedLarkRead({...options,cli:cli(step)}))
})
