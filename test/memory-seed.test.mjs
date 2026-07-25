/**
 * 记忆播种测试。**命门是 looksUnseeded**：判错一次就会拿骨架覆盖掉用户
 * 真实的长期记忆，且不可逆（文件直接写）。所以正负样本都往死里锁。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { looksUnseeded, buildGlobalSeed, buildProjectSeed } from '../lib/memory-seed.mjs'

/** 引擎首次运行时脚手架出来的英文空壳（真机原样抄回） */
const ENGINE_GLOBAL = `---
tier: semantic
---
# Global Memory

> This file is automatically managed by Grok's memory system.
> You can also edit it manually — changes will be indexed on next session.

## Preferences

<!-- Add any cross-project preferences here -->
`
const ENGINE_PROJECT = `---
tier: semantic
---
# Project Memory — /home/agent/workspace

> Auto-populated by dream consolidation. Edit freely.
`

test('英文空壳与空文件判为「未播种」', () => {
  assert.equal(looksUnseeded(ENGINE_GLOBAL), true)
  assert.equal(looksUnseeded(ENGINE_PROJECT), true)
  assert.equal(looksUnseeded(''), true)
  assert.equal(looksUnseeded('   \n\n'), true)
  assert.equal(looksUnseeded('---\ntier: semantic\n---\n'), true)
})

test('有任何真实内容一律不覆盖（红线）', () => {
  const real = `${ENGINE_GLOBAL}\n晚上 10 点后不接会议。`
  assert.equal(looksUnseeded(real), false, '哪怕只多一行真内容也不能动')
  assert.equal(looksUnseeded('# Global Memory\n\n- 我叫川哥'), false)
  assert.equal(
    looksUnseeded('---\ntier: semantic\n---\n# Project Memory\n\n## 已定事项\n\n用 pnpm 不用 npm'),
    false,
  )
})

test('播种过的文件不会被二次播种（幂等）', () => {
  const seeded = buildGlobalSeed({ name: '川哥' })
  assert.equal(looksUnseeded(seeded), false, '骨架自带 h_seeded 标记，不该再被判未播种')
  assert.equal(looksUnseeded(buildProjectSeed({ name: '川哥' })), false)
})

test('骨架是中文、且不出现引擎名', () => {
  for (const s of [buildGlobalSeed({ name: '川哥', org: '技术部' }), buildProjectSeed({})]) {
    assert.ok(/[一-龥]/.test(s), '必须是中文')
    assert.doesNotMatch(s, /grok|kimi|claude|gpt/i, '记忆内容里不该出现引擎名')
    assert.doesNotMatch(s, /Global Memory|Project Memory|dream consolidation/i, '不该残留英文原文案')
    assert.ok(s.startsWith('---\ntier: semantic'), 'frontmatter 要保留，索引依赖它')
  }
})

test('全局骨架带上已知基础信息，缺失时给引导而不是留空', () => {
  const withInfo = buildGlobalSeed({ name: '川哥', org: '技术部' })
  assert.match(withInfo, /称呼：川哥/)
  assert.match(withInfo, /部门：技术部/)
  const empty = buildGlobalSeed({})
  assert.match(empty, /还没有记录/, '没信息时要有引导语，不能只剩空标题')
})
