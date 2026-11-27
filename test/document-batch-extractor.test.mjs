import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { documentBatchPrompt, parseDocumentBatch, extractDocumentBatch } from '../lib/document-batch-extractor.mjs'

const items = [{ id: 'first', text: '原始材料说明了第二阶段的验收条件。' }, { id: 'second', text: '每次恢复都必须先回读已经落盘的结果。' }]
const rows = items.map(({ id, text }) => ({ id, value: '描述', evidence: text }))

test('摘要必须逐条核对该条来源；有效 JSON、条数或标题本身不够', () => {
  assert.deepEqual(parseDocumentBatch(JSON.stringify(rows.toReversed()), items), rows)
  for (const bad of [[rows[0]], [rows[1], rows[1]], [rows[0], { ...rows[1], evidence: rows[0].evidence }], [rows[0], { ...rows[1], evidence: '每次' }]]) {
    assert.throws(() => parseDocumentBatch(JSON.stringify(bad), items), /document_batch_/)
  }
  assert.throws(() => documentBatchPrompt([items[0], items[0]]), /input_invalid/)
  assert.throws(() => documentBatchPrompt([{ ...items[0], text: ' '.repeat(100) }]), /input_invalid/)
})

test('当前订阅仅经私有 FD 注入；不挂租户目录，正文和凭据不进 argv；超时和取消不产结果', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'doc-extract-test-'))
  const binary = path.join(dir, 'bwrap-stub')
  const receipt = path.join(dir, 'argv.json')
  const spec = { kind: 'user', runtime: 'bwrap', engine: 'grok', uid: 'test', grokBinHost: process.execPath,
    grokHomeHost: path.join(dir, 'private-config'), bwrapBin: binary, home: '/home/agent' }
  const subscription = { ok: true, xaiMode: 'device', xaiApiKey: randomUUID(), xaiExpiresAt: new Date(Date.now() + 3600000).toISOString() }
  const common = { spec, model: 'fixture', items, subscription }
  try {
    await fs.writeFile(binary, '#!' + process.execPath + '\n' + `const fs=require('node:fs');const prompt=fs.readFileSync(0,'utf8');const auth=Object.values(JSON.parse(fs.readFileSync(3,'utf8')))[0];fs.writeFileSync(${JSON.stringify(receipt)},JSON.stringify(process.argv.slice(2)));if(!prompt.includes('原始材料')||auth.auth_mode!=='oidc'||auth.key!==${JSON.stringify(subscription.xaiApiKey)}||auth.refresh_token!=='')process.exit(3);console.log(prompt.startsWith('独立核对')?${JSON.stringify(JSON.stringify(items.map(({id})=>({id,verdict:'supported'}))))}:${JSON.stringify(JSON.stringify(rows))})`, { mode: 0o700 })
    assert.deepEqual(await extractDocumentBatch(common), rows)
    const args = JSON.parse(await fs.readFile(receipt))
    assert.equal(args.includes(spec.grokHomeHost), false)
    assert.ok(!args.join(' ').includes(spec.grokHomeHost))
    assert.ok(!args.join(' ').includes(subscription.xaiApiKey))
    assert.deepEqual(args.slice(args.indexOf('--ro-bind-data'), args.indexOf('--ro-bind-data') + 3), ['--ro-bind-data', '3', '/home/agent/.grok/auth.json'])
    assert.equal(args[args.indexOf('--tools') + 1], 'todo_write')
    assert.equal(args[args.indexOf('--deny') + 1], '*')
    assert.ok(!args.some(arg => arg.includes('原始材料')))
    const corrected = { ...rows[1], value: '回读落盘结果是恢复前提' }
    const initial = [{ ...rows[0] }, { ...rows[1], value: '无依据的肯定结论' }]
    const audit = [{ id: items[0].id, verdict: 'supported' }, { ...corrected, verdict: 'unsupported' }]
    for (const finalVerdict of ['supported', 'unsupported']) {
      await fs.writeFile(binary, '#!' + process.execPath + '\n' + `const fs=require('node:fs');const prompt=fs.readFileSync(0,'utf8');fs.readFileSync(3);const value=prompt.includes('只判定，不改写')?[${JSON.stringify({ id: items[1].id, verdict: finalVerdict })}]:prompt.startsWith('独立核对')?${JSON.stringify(audit)}:${JSON.stringify(initial)};console.log(JSON.stringify(value))`)
      if (finalVerdict === 'supported') assert.deepEqual(await extractDocumentBatch(common), [rows[0], corrected])
      else await assert.rejects(extractDocumentBatch(common), /document_batch_unsupported_claim/)
    }
    await fs.writeFile(binary, '#!' + process.execPath + '\nsetInterval(()=>{},1000)')
    await assert.rejects(extractDocumentBatch({ ...common, timeoutMs: 80 }), /document_batch_timeout/)
    await assert.rejects(extractDocumentBatch({ ...common, signal: AbortSignal.timeout(60) }), /document_batch_cancelled/)
    await assert.rejects(extractDocumentBatch({ ...common, subscription: { ...subscription, stale: true } }), /subscription_unavailable/)
    await assert.rejects(extractDocumentBatch({ spec: { ...spec, runtime: 'native' }, model: 'fixture', items }), /unsupported_runtime/)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
