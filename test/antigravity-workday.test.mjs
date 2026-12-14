import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import test from 'node:test'
import { promisify } from 'node:util'
import { checkWorkday, runHours } from '../lib/antigravity-hours.mjs'

const exec = promisify(execFile)
const date = '2026-12-12'
const mark = (kind, flag) => `WORKDAY_STATUS: date=${date} dow=6 kind=${kind} workday=${flag}`
const child = (output, code) => () => exec('/bin/sh', ['-c', 'echo "$1"; exit "$2"', 'calendar', output, String(code)])

test('workday Skill exit code and receipt agree on all four calendar branches', async () => {
  for (const [kind, flag, code] of [['workday','yes',0], ['makeup','yes',0], ['weekend','no',1], ['holiday','no',1]]) {
    assert.equal(await checkWorkday(date, child(mark(kind, flag), code)), code === 0)
  }
})
test('non-working day finishes the scheduled task before any business call', async () => {
  const firedAt = date+'T18:30:00+08:00'
  const services = {workday: day => checkWorkday(day, child(mark('weekend','no'), 1))}
  assert.equal(await runHours({firedAt, now:()=>Date.parse(firedAt), services}), '今天非工作日，不催工时')
})
test('missing, conflicting, stale and abnormal calendar receipts remain errors', async () => {
  for (const [output,code] of [['',1],[mark('weekend','no'),0],[mark('workday','yes'),1],
    [mark('holiday','yes'),0],[mark('weekend','no').replace(date,'2026-12-13'),1],
    [mark('weekend','no')+'\nextra',1],[mark('weekend','no'),2]]) {
    await assert.rejects(checkWorkday(date, child(output,code)), /工作日历/)
  }
  await assert.rejects(checkWorkday(date, () => exec('/bin/sh',['-c','kill -TERM $$'])), /工作日历查询失败/)
})
