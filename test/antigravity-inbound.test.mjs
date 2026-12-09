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
