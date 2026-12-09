import test from 'node:test'
import assert from 'node:assert/strict'
import {linkedBases,readLinkedBase} from '../lib/antigravity-linked-base.mjs'
import {applyTaskHints} from '../lib/task-hints.mjs'

const host='https://tenant.feishu.cn'
const msg=text=>({msg_type:'text',body:{content:JSON.stringify({text})}})
const wiki=host+'/wiki/Node?table=blkTarget'
test('extract only current message links and reject ambiguous or unrecognised scopes',()=>{
  const original={msg_type:'post',body:{content:JSON.stringify({content:[[{tag:'a',href:wiki,text:'仪表盘'}]]})}}
  assert.deepEqual(linkedBases(original),[{kind:'wiki',key:'Node',table:'blkTarget',view:null}])
  for(const link of [wiki+'&table=tblOther',wiki+'&record=rec1',wiki+'&view=vew123',wiki.replace('tenant.feishu.cn','tenant.feishu.cn.attacker.test'),wiki.replace('https:', 'http:')])assert.deepEqual(linkedBases(msg(link)),[])
  assert.deepEqual(linkedBases({msg_type:'interactive',body:original.body}),[])
  const task='读取销售进展多维表格 '+wiki
  assert.match(applyTaskHints(task,{},'antigravity').prompt,/read_linked_office/)
  assert.doesNotMatch(applyTaskHints(task,{},'antigravity').prompt,/record-list/)
  assert.match(applyTaskHints(task,{},'grok').prompt,/record-list/)
})
test('dashboard reads only the bound dashboard, validating permission at each official request',async()=>{
  const calls=[];let checks=0
  const r=await readLinkedBase({args:{page:'0',link:'0'},original:msg(wiki),check:async()=>{checks++},cli:async a=>{
    calls.push(a)
    if(a[0]==='api')return {node:{obj_type:'bitable',obj_token:'Base'}}
    return {items:[{name:'销售',type:'line'}],has_more:false}
  }})
  assert.equal(checks,2);assert.equal(r.kind,'dashboard');assert.equal(r.blocks.length,1);assert.ok(calls[1].includes('blkTarget'))
  assert.equal(calls[1][1],'+dashboard-block-list')
})
test('records preserve table, view and pagination and never accept model-selected targets', async()=>{
  const original=msg(host+'/base/Base?table=tblA&view=vewA')
  let command
  const args={link:'0',page:'1'}
  const run=extra=>readLinkedBase({original,args,cli:async a=>{command=a;return {fields:['月份'],data:[['12']],has_more:false}},check:async()=>{},...extra})
  assert.equal((await run()).rows.length,1)
  for(const v of ['tblA','vewA','10'])assert.ok(command.includes(v))
  await assert.rejects(run({args:{...args,table:'tblOther'}}))
  await assert.rejects(run({args:{link:'1',page:'0'}}))
  await assert.rejects(run({check:async()=>{throw Error('revoked')}}))
})

test('a forwarded file batch resolves the owner’s wiki share in the instruction', async () => {
  const {currentOfficeMessage, linkedResources}=await import('../lib/antigravity-linked-base.mjs')
  const owner={sender_type:'user',id:'owner'}
  const file={message_id:'file',chat_id:'dm',sender:owner,msg_type:'file'}
  const original=text=>({...msg(text),message_id:'caption',chat_id:'dm',sender:owner})
  const wiki=host+'/wiki/Node?create_from=create_doc_to_wiki'
  const caption=original('<p>读取 '+wiki+'</p>')
  assert.equal(linkedResources(caption)[0].key,'Node')
  assert.equal(await currentOfficeMessage(file,['file','caption'],async()=>caption),caption)
  assert.deepEqual(linkedResources(original(wiki+'&unknown=1')),[])
  assert.deepEqual(linkedResources(original(wiki+'&create_from=other')),[])
  assert.deepEqual(linkedResources(original(wiki.replace('create_doc_to_wiki','other'))),[])
  assert.equal(linkedResources(original(wiki+'&sheet=Tab&range=A1'))[0].range,'A1')
  for(const unsafe of [{chat_id:'other'},{sender:{...owner,id:'other'}},{message_id:'unexpected'}]){
    await assert.rejects(currentOfficeMessage(file,['caption'],async()=>({...caption,...unsafe})),/本人身份/)
  }
  await assert.rejects(currentOfficeMessage(caption,['second'],async()=>({...caption,message_id:'second'})),/选择来源/)
})
