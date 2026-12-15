import test from 'node:test'
import assert from 'node:assert/strict'
import {editSheet, editDoc} from '../lib/tenant-lark-edit.mjs'

const original=path=>({msg_type:'text',body:{content:JSON.stringify({text:'https://example.feishu.cn/'+path})}})
const opt=(a,k)=>a[a.indexOf('--'+k)+1]
function fixture() {
  const cells=[['编号','分类','说明'],['ID1','保留','旧'],['ID2','保留','旧']]
  const writes=[];let allowed=true, lost=false
  const cli=async a=>{
    if(a[1]==='+workbook-info')return {sheets:[{sheet_id:'Tab',title:'测试',row_count:20,column_count:10}]}
    if(a[1]==='+cells-search'){
      const key=a.find(x=>x.startsWith('--find=')).slice(7)
      const matches=cells.flatMap((r,i)=>r[0]===key?[{sheet_id:'Tab',address:'A'+(i+1),value:key}]:[])
      return {matches,total_matches:matches.length,has_more:false}
    }
    function box(r){
      const [,a,b,c,d]=/^([A-Z])(\d+):([A-Z])(\d+)$/.exec(r)
      return {rr:Array.from({length:d-b+1},(_,i)=>i+Number(b)),cc:Array.from({length:c.charCodeAt(0)-a.charCodeAt(0)+1},(_,i)=>a.charCodeAt(0)-65+i)}
    }
    if(a[1]==='+cells-get'){
      const range=opt(a,'range'),{rr,cc}=box(range)
      return {has_more:false,ranges:[{range,actual_range:range,row_indices:rr,col_indices:cc.map(i=>String.fromCharCode(65+i)),cells:rr.map(n=>cc.map(i=>({value:cells[n-1]?.[i]??null})))}]}
    }
    assert.equal(a[1],'+cells-set')
    const regions=a.includes('--writes')?JSON.parse(opt(a,'writes')):[{range:opt(a,'range'),cells:JSON.parse(opt(a,'cells'))}]
    for(const {range,cells:data} of regions){
      const {rr,cc}=box(range)
      rr.forEach((n,r)=>cc.forEach((i,c)=>{if(Object.hasOwn(data[r][c],'value'))cells[n-1][i]=data[r][c].value}))
    }
    writes.push(regions);if(lost)throw Error('response lost')
    return {}
  }
  const request={sheet:'测试',headers:cells[0].slice(),keyHeader:'编号',rows:['ID1','ID2'].map((key,i)=>({key,expected:{说明:'旧'},changes:{说明:i+1}}))}
  const run=(q=request,link='sheets/Book?sheet=Tab',check=async s=>{assert.equal(s,'office-sheet-edit');if(!allowed)throw Error('revoked')})=>
    editSheet({original:original(link),link:0,request:q,check,cli})
  return {cells,writes,request,run,revoke:()=>allowed=false,lose:()=>lost=true}
}
test('changes only named fields in multiple keyed rows, reconciles lost reply and retry',async()=>{
  const f=fixture();f.lose()
  const [first,second]=await Promise.all([f.run(),f.run()])
  assert.equal(first.verified,true);assert.equal(first.receipt,false);assert.equal(second.status,'already_matches')
  assert.deepEqual(f.writes[0].map(x=>x.range),['C2:C2','C3:C3'])
  assert.deepEqual(f.cells.slice(1),[['ID1','保留',1],['ID2','保留',2]]);assert.equal(f.writes.length,1)
})
test('duplicate keys, stale old values, mismatched header, row selection outside a linked rectangle',async()=>{
  const f=fixture();f.cells[2][2]='已编辑'
  assert.equal((await f.run()).status,'conflict')
  await assert.rejects(f.run({...f.request,headers:['编号','其他','说明']}),/表头/)
  f.cells.push(f.cells[1].slice());await assert.rejects(f.run(),/重复/)
  await assert.rejects(f.run(f.request,'sheets/Book?sheet=Tab&range=C2:C3'),/范围/)
  assert.equal(f.writes.length,0)
})
test('a bounded region supports typed edits and rejects overlap, out of range and old scopes',async()=>{
  const f=fixture();const link='sheets/Book?sheet=Tab&range=B2:C2'
  const q={sheet:'Tab',ranges:[{range:'B2:C2',expected:[['保留','旧']],values:[[false,'0010']]}]}
  await assert.rejects(f.run({...q,ranges:[...q.ranges,...q.ranges]},link),/重叠/)
  await assert.rejects(f.run(q,'sheets/Book?sheet=Tab&range=C2'),/越界/)
  await assert.rejects(f.run(q,'sheets/Book?sheet=Other'),/范围/)
  assert.equal((await f.run(q,link)).verified,true);assert.deepEqual(f.cells[1],['ID1',false,'0010'])
  f.revoke();await assert.rejects(f.run(q,link),/revoked/)
})
test('document updates pin revision, verify the addressed block, retain style and respect link anchor',async()=>{
  let text='旧文',writes=0
  const cli=async a=>{
    if(a[2].endsWith('/Doc'))return {document:{document_id:'Doc',revision_id:5}}
    if(a[1]==='GET')return {block:{block_id:'Block',block_type:2,text:{elements:[{text_run:{content:text,text_element_style:{bold:true}}}]}}}
    assert.equal(a[1],'PATCH');assert.equal(JSON.parse(opt(a,'params')).document_revision_id,5)
    const run=JSON.parse(opt(a,'data')).update_text_elements.elements[0].text_run
    assert.equal(run.text_element_style.bold,true);text=run.content;writes++;return {}
  }
  const request={action:'replace',block:'Block',expected:'旧文',text:'新文'}
  const go=q=>editDoc({original:original('docx/Doc#Block'),link:0,request:q,cli,check:async s=>assert.equal(s,'office-doc-edit'),messageId:'test'})
  await assert.rejects(go({...request,block:'Other'}),/超出/)
  assert.equal((await go({...request,expected:'别的原文'})).status,'conflict')
  assert.equal((await go(request)).verified,true);assert.equal((await go(request)).status,'already_matches');assert.equal(writes,1)
})
