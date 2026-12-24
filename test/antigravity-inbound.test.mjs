import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,rm,readFile,symlink,realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {projectInboundFiles} from '../lib/antigravity-inbound.mjs'
test('copy only the current message file into the native seat',async()=>{
 const base=await mkdtemp(path.join(await realpath(tmpdir()),'agy-input-'))
 try {
  const id='om_qualification', day='20261207', dir=path.join(base,'.inbound-media',day,id)
  const job=path.join(base,'job'), file=path.join(dir,'01-测试.txt')
  await mkdir(dir,{recursive:true,mode:0o700})
  await writeFile(file,'sample',{mode:0o600})
  await projectInboundFiles([{path:file,bytes:6}],[id],base,job)
  assert.equal(await readFile(path.join(job,'inputs',day,id,'01-测试.txt'),'utf8'),'sample')
  await assert.rejects(projectInboundFiles([{path:file,bytes:6}],['om_other'],base,job))
  await assert.rejects(projectInboundFiles([{path:file,bytes:7}],[id],base,job))
  const alias=path.join(dir,'02-link')
  await symlink(file,alias)
  await assert.rejects(projectInboundFiles([{path:alias,bytes:6}],[id],base,job))
 } finally {await rm(base,{recursive:true,force:true})}
})

import {createArrivalBatches} from '../lib/inbound-debounce.mjs'
import {acquireSeatTurn} from '../lib/antigravity-runner.mjs'
test('forwarded file events and instruction retain receipt order when downloads finish later', async () => {
  const batches = createArrivalBatches({delayMs:0,maxBatch:3})
  const a=batches.reserve('owner-chat',true), b=batches.reserve('owner-chat',true), text=batches.reserve('owner-chat',false)
  const seen=[]
  const send=(s,id,files)=>s.push('session',{messageId:id,text:id,meta:{mediaFiles:files}},batch=>seen.push(batch))
  const done=[send(text,'instruction',[]), send(b,'csv',['sheet.csv'])]
  await new Promise(r=>setTimeout(r,10))
  assert.equal(seen.length,0)
  done.push(send(a,'xlsx',['orders.xlsx']))
  await Promise.all(done)
  assert.equal(seen.length,1)
  assert.deepEqual(seen[0].messageIds,['xlsx','csv','instruction'])
  assert.deepEqual(seen[0].meta.mediaFiles,['orders.xlsx','sheet.csv'])
})
test('independent seat turns keep separate workspaces and a duplicate message cannot re-enter', () => {
  const a=acquireSeatTurn('primary',['file-a']), b=acquireSeatTurn('primary',['file-b'])
  try {
    assert.equal(a.parallel,false)
    assert.equal(b.parallel,true)
    assert.notEqual(a.workKey,b.workKey)
    assert.throws(()=>acquireSeatTurn('primary',['file-b']),/已在处理中/)
    assert.throws(()=>acquireSeatTurn('primary',null),/任务在运行/)
  } finally {b.release();a.release()}
  const next=acquireSeatTurn('primary',['new'])
  assert.equal(next.workKey,'primary');next.release()
})

test('Word attachments expose only readable main-body text; invalid files leave their originals available',async()=>{
  const {execFileSync}=await import('node:child_process')
  const base=await mkdtemp(path.join(await realpath(tmpdir()),'agy-word-'))
  const msg='om_word_fixture', folder=path.join(base,'.inbound-media','20261209',msg),job=path.join(base,'job')
  try {
    await mkdir(folder,{recursive:true})
    const name='01-资料.DOCX',file=path.join(folder,name)
    const pack=xml=>{execFileSync('/usr/bin/python3',['-IB','-c',[
      'import sys,zipfile',
      'with zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED) as z:',
      ' z.writestr("word/document.xml",sys.stdin.buffer.read())',
      ' z.writestr("word/comments.xml","PRIVATE-COMMENT")',
    ].join('\n'),file],{input:xml})}
    const project=async()=>projectInboundFiles([{path:file,bytes:(await readFile(file)).length}],[msg],base,job)
    pack('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>')
    const [ok]=await project()
    assert.equal(await readFile(path.join(job,ok.text),'utf8'),'Hello\n表格')
    pack('<!DOCTYPE x [<!ENTITY a "ignored">]><x/>')
    const [invalid]=await project()
    assert.ok(invalid.error && !invalid.text)
    assert.deepEqual(await readFile(path.join(job,'inputs',invalid.file)), await readFile(file))
  } finally {await rm(base,{recursive:true,force:true})}
})

import {createForwardedMediaIntake,forwardedMembers} from '../lib/forwarded-media-batch.mjs'
const sourceTime=Date.parse('2026-12-09T07:12:13.668Z')
function mediaSource(i,ms,type) {
  return {message_id:'om_case'+i,chat_id:'dm',sender:{id:'owner',sender_type:'user'},create_time:String(sourceTime+ms),
    msg_type:type,body:{content:type==='text'?'{"text":"读取这些附件"}':'{}'}}
}
const forwarded=[0,7,14,21,28,34,660].map((ms,i)=>mediaSource(i,ms,['file','file','image','image','image','image','text'][i]))
test('source cohort waits for two late Feishu callbacks and starts a single task with all six files',async()=>{
  const flushes=[],late=[],pending=[]
  const intake=createForwardedMediaIntake({list:async()=>forwarded,onIncomplete:()=>assert.fail('unexpected timeout'),settleMs:0})
  for (const [i,arrivalLag] of [[6,0],[0,0],[2,0],[3,0],[4,0],[1,12733],[5,17855]]) {
    // These callbacks were separate, well beyond H’s original 1.2 s debounce. Dispatch must be driven by membership.
    if(arrivalLag) {assert.equal(flushes.length,0);late.push(arrivalLag)}
    const m=forwarded[i], s=await intake('dm','owner',{...m,content:m.body.content})
    pending.push(s.push('session',{messageId:m.message_id,text:'message '+i,meta:{mediaFiles:i===6?[]:[i]}},b=>flushes.push(b)))
    s.cancel()
    await Promise.resolve()
  }
  await Promise.all(pending)
  assert.equal(flushes.length,1)
  assert.deepEqual(flushes[0].messageIds,forwarded.map(m=>m.message_id))
  assert.deepEqual(flushes[0].meta.mediaFiles,[0,1,2,3,4,5]);assert.equal(late.length,2)
  const redelivery=await intake('dm','owner',forwarded[1])
  await redelivery.push('session',{},()=>assert.fail('duplicate'))
})
test('different sender, private chat, reply, command and later instruction cannot join a forwarded cohort',()=>{
  const extras=[{...mediaSource(7,700,'text'),sender:{id:'other',sender_type:'user'}},{...mediaSource(8,800,'image'),chat_id:'elsewhere'},
    {...mediaSource(9,900,'image'),parent_id:'om_reply'},mediaSource(10,5000,'text'),{...mediaSource(11,850,'text'),body:{content:'{"text":"/new"}'}}]
  const rows=[...forwarded,...extras]
  for(const row of extras)assert.deepEqual(forwardedMembers(rows,'dm','owner',row.message_id),[])
  assert.deepEqual(forwardedMembers(rows,'dm','owner',forwarded[0].message_id),forwarded.map(m=>m.message_id))
})
test('a missing callback reports a single incomplete batch; its late media never runs standalone',async()=>{
  let notices=0,runs=0
  const intake=createForwardedMediaIntake({list:async()=>forwarded,onIncomplete:(k,n,all)=>{assert.equal(n,1);assert.equal(all,7);notices++},settleMs:0,waitMs:30})
  const first=await intake('dm','owner',forwarded[0])
  await first.push('session',{text:'file'},()=>runs++)
  const late=await intake('dm','owner',forwarded[1]);await late.push('session',{text:'file'},()=>runs++)
  assert.equal(notices,1);assert.equal(runs,0)
})

test('私聊指向文档的指令等候随后发来的独立链接，不混入别的任务',async()=>{
  const input='<p>请读这个文档，整理成本表</p>', link='https://example.feishu.cn/docx/abc123?from=im'
  for(const [next,join] of [[link,true],['不要读了，查询会议室',false],['https://example.feishu.cn.untrusted.com/docx/abc',false]]){
    const batches=createArrivalBatches({delayMs:3,linkWaitMs:500})
    const seen=[]
    const send=text=>batches.reserve('dm',false,text).push('session',{text},b=>seen.push(b.texts))
    const first=send(input)
    await new Promise(r=>setTimeout(r,20))
    assert.equal(seen.length,0)
    await Promise.all([first,send(next)])
    assert.deepEqual(seen,join?[[input,link]]:[[input],[next]])
  }
})
