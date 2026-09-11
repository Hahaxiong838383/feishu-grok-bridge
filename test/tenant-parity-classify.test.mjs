import assert from 'node:assert/strict'
import test from 'node:test'

import { ACTIONABLE_FORK_KINDS, classifyForkBody, describeForkClass, recordedForkSourceSha } from '../lib/tenant-parity-classify.mjs'

const SRC = 'c510dc67' + 'a'.repeat(56)

test('classifyForkBody：一致 / 跟随失效 / 空壳 / 个性化 四类，边界按共享版长度 30% 算', () => {
  assert.equal(classifyForkBody({ bodySha: SRC, srcSha: SRC.toUpperCase() }), 'in_sync', '大小写不敏感')
  assert.equal(classifyForkBody({ bodySha: '5d4a6001' + 'b'.repeat(56), srcSha: SRC, recordedSourceSha: '5d4a6001' }), 'frozen', '正文仍等于记录的原版前缀 = 用户没动过')
  assert.equal(classifyForkBody({ bodySha: 'f7a76acf' + 'c'.repeat(56), srcSha: SRC, forkLength: 200, srcLength: 1000 }), 'shell', '200 < 300')
  assert.equal(classifyForkBody({ bodySha: 'f7a76acf' + 'c'.repeat(56), srcSha: SRC, forkLength: 300, srcLength: 1000 }), 'personalized', '刚好 30% 不算空壳')
  assert.equal(classifyForkBody({ bodySha: 'd4c2dc23' + 'd'.repeat(56), srcSha: SRC, forkLength: 5000, srcLength: 1000 }), 'personalized', '比共享版长 = 增量')
  // 负锚：没有共享版长度信息时不能把任何东西判成空壳
  assert.equal(classifyForkBody({ bodySha: 'x'.repeat(64), srcSha: SRC, forkLength: 1, srcLength: 0 }), 'personalized')
  // 记录的原版 sha 与正文不符 → 用户改过，不是 frozen
  assert.equal(classifyForkBody({ bodySha: '12fc5db8' + 'e'.repeat(56), srcSha: SRC, recordedSourceSha: '5d4a6001', forkLength: 900, srcLength: 1000 }), 'personalized')
})

test('只有 frozen 与 shell 进待办；personalized 只报告', () => {
  assert.deepEqual([...ACTIONABLE_FORK_KINDS].sort(), ['frozen', 'shell'])
  assert.equal(ACTIONABLE_FORK_KINDS.has('personalized'), false)
  assert.equal(ACTIONABLE_FORK_KINDS.has('in_sync'), false)
})

test('recordedForkSourceSha：从 fork 注释抠「原版 sha256」，没有就空串', () => {
  assert.equal(recordedForkSourceSha('---\nname: x\n---\n<!--\n复制自 H 平台共享 skill「x」（系统全局层）\n原版 sha256: 5D4A6001abcdef\n-->\n# x'), '5d4a6001abcdef')
  assert.equal(recordedForkSourceSha('<!--\n复制自 H 平台共享 skill「x」\n-->\n# x'), '')
  assert.equal(recordedForkSourceSha(''), '')
})

test('describeForkClass：三类文案各自可区分，且带 key 与 sha 前缀', () => {
  const ctx = { bodySha: '5d4a6001ffff', srcSha: 'c510dc67ffff', recordedSourceSha: '5d4a6001', forkLength: 120, srcLength: 900 }
  const frozen = describeForkClass('user:u-1/lark-calendar', 'frozen', ctx)
  const shell = describeForkClass('user:u-1/lark-calendar', 'shell', ctx)
  const personal = describeForkClass('user:u-1/lark-calendar', 'personalized', ctx)
  assert.match(frozen, /跟随失效/)
  assert.match(frozen, /5d4a6001/)
  assert.match(frozen, /c510dc67/)
  assert.match(shell, /空壳/)
  assert.match(shell, /120 字 vs 共享版 900 字/)
  assert.match(personal, /个性化增量/)
  assert.match(personal, /不进待办/)
  assert.equal(new Set([frozen, shell, personal]).size, 3)
})
