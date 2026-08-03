import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('Bridge 定时把脱敏聚合指标上报控制面，失败不阻断主流程', async () => {
  const bridge = await readFile(new URL('../bridge.mjs', import.meta.url), 'utf8')
  const client = await readFile(new URL('../lib/control-client.mjs', import.meta.url), 'utf8')
  assert.match(client, /pushRuntimeReport\(report\)/)
  assert.match(client, /fetchRuntimeStatus\(\)/)
  assert.match(client, /'\/internal\/runtime-status'/)
  assert.match(client, /\/internal\/runtime-report/)
  assert.match(bridge, /createSystemMetricsCollector/)
  assert.match(bridge, /H_RUNTIME_REPORT_INTERVAL_MS \|\| 30_000/)
  assert.match(bridge, /runtime report fail/)
  assert.doesNotMatch(bridge.match(/const pushRuntimeReport = async \(\) => \{[\s\S]*?\n    \}/)?.[0] || '', /throw /)
})
