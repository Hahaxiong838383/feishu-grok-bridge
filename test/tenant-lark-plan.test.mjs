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
