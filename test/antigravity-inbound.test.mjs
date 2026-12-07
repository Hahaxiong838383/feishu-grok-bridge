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
