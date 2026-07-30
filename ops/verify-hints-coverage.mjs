#!/usr/bin/env node
/**
 * 覆盖面验证：注入是否对**每一条引擎腿**都生效。
 *
 * 「分流层」是入册过的坑——grok 走 memory-routing 写 .grok/AGENTS.md，
 * kimi/omp 走 omp-harness 写 workspace/AGENTS.md，只补一条腿就会静默漏掉另一条。
 * task-hints 接在 runner-adapter，理论上三条腿共用，但**理论要验**。
 */
import { createRunnerAdapter } from '/home/chuan/feishu-grok-bridge/lib/runner-adapter.mjs'
import fs from 'node:fs/promises'

const USER_SAYS = '帮我建一个明天晚上的日程，标题「测试」。不要约会议室。'

console.log('=== ① 逐引擎：注入是否都发生 ===')
for (const engine of ['grok', 'kimi', 'zhipu', 'minimax']) {
  let seen = null
  const adapter = createRunnerAdapter({
    engine,
    runner: { run: async (p) => ((seen = p), { text: 'ok' }) },
    sessionRuntime: null,
    log: () => {},
  })
  await adapter.run({ prompt: USER_SAYS, options: {} })
  const ok = seen?.includes('平台要求') && seen?.includes('先加载 skill')
  console.log(`  ${engine.padEnd(9)} → ${ok ? '注入 ✓' : '❌ 没注入'}  (${seen?.length || 0} 字)`)
}

console.log()
console.log('=== ② 全平台租户名单与引擎分布 ===')
const users = JSON.parse(await fs.readFile('/srv/h-platform/users.json', 'utf8'))
const list = Array.isArray(users) ? users : users.users || Object.values(users)
const byEngine = {}
for (const u of list) {
  const e = u.engine || 'grok'
  byEngine[e] = (byEngine[e] || 0) + 1
}
console.log(`  共 ${list.length} 人：${Object.entries(byEngine).map(([k, v]) => `${k}×${v}`).join('  ')}`)
console.log('  注入点在 runner-adapter.run()，与 uid / appId / 姓名无关 —— 所有人同一条路径。')

console.log()
console.log('=== ③ 反证：确认没有任何按 uid 的分支 ===')
const src = await fs.readFile('/home/chuan/feishu-grok-bridge/lib/task-hints.mjs', 'utf8')
const bad = /uid|appId|rayman|u-[0-9a-f]{10}/i.test(src)
console.log(`  task-hints.mjs 是否含租户标识分支：${bad ? '❌ 含（违反共享机制铁律）' : '否 ✓'}`)
const src2 = await fs.readFile('/home/chuan/feishu-grok-bridge/lib/runner-adapter.mjs', 'utf8')
const inHot = src2.includes('applyTaskHints(rawPrompt)')
console.log(`  adapter 里是无条件调用：${inHot ? '是 ✓' : '❌ 有条件'}`)
