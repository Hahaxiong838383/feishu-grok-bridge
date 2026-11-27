import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buildSandboxSpec } from '../lib/sandbox.mjs'
import { inspectDocumentYears } from '../lib/document-year-inventory.mjs'

test('跨年查询只走本人只读搜索，真实零、缺失和未查分开；一律不是全文交付', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'year-inventory-'))
  const locator = path.join(dir, 'wrapper'), receipt = path.join(dir, 'calls')
  const uid = 'fixture.user', creatorId = 'ou_0000000000000001'
  const spec = buildSandboxSpec({ kind: 'user', uid, engine: 'grok', allowedRoots: [dir] }, { bwrapBin: locator, larkAudit: false })
  try {
    await fs.writeFile(locator, '#!' + process.execPath + '\n' + `const fs=require('node:fs');const args=process.argv.slice(2);const flags=args.slice(args.indexOf('lark-cli'));const filter=JSON.parse(flags[flags.indexOf('--filter')+1]);fs.appendFileSync(${JSON.stringify(receipt)},JSON.stringify({flags,filter})+'\\n');const year=Number(filter.create_time.start.slice(0,4));const data=year===2021?{total:19,results:[{}]}:year===2022?{results:[]}:{total:0,results:[]};console.log(JSON.stringify({ok:true,data}));`, { mode: 0o700 })
    const report = await inspectDocumentYears({ spec, creatorId, startYear: 2020, endYear: 2023 })
    assert.equal(report.complete, false)
    assert.deepEqual(report.years, [{ year: 2020, reportedTotal: 0 }, { year: 2021, reportedTotal: 19 }, { year: 2022, reason: 'invalid_snapshot' }, { year: 2023, reason: 'not_sampled' }])
    const calls = (await fs.readFile(receipt, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    assert.equal(calls.length, 3)
    for (const call of calls) {
      assert.deepEqual(call.flags.slice(0, 3), ['lark-cli', 'docs', '+search'])
      assert.equal(call.flags[call.flags.indexOf('--page-size') + 1], '1')
      assert.deepEqual(call.filter.creator_ids, [creatorId])
    }
    for (const bad of [{ creatorId: '' }, { endYear: 2050 }, { spec: { ...spec, kind: 'owner' } }]) {
      await assert.rejects(inspectDocumentYears({ spec, creatorId, startYear: 2020, endYear: 2021, ...bad }), /invalid_scope/)
    }
    await fs.writeFile(locator, '#!/bin/sh\nexit 7')
    assert.equal((await inspectDocumentYears({ spec, creatorId, startYear: 2020, endYear: 2021 })).years[0].reason, 'search_unavailable')
    await assert.rejects(inspectDocumentYears({ spec, creatorId, startYear: 2020, endYear: 2021, signal: AbortSignal.abort() }), /stopped by user/)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
