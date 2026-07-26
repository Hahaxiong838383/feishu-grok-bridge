import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 上下文报告的 org 必须一路传到底 —— 这是**静态**测试，盯的是源码里的调用点。
 *
 * 为什么值得写死一个源码扫描：2026-07-26 修「早上 8 点旧数据」时，我在
 * runMemorySync 上面写了段注释声明「org 要一路带下来」，然后**漏掉了两个
 * 调用点**（30 分钟兜底定时器、memory-ops 轮询），注释和代码矛盾了一天没人发现。
 * 当时也没暴露，因为 /srv/h-platform/orgs 还是空的、l1 两条路都是 null。
 * 等哪天真建了部门 skills 目录，白盒页面的「部门共享 skills」就会随
 * 哪条定时器先推而在「有 N 个」和「无」之间反复横跳 —— 极难查。
 *
 * 行为测试盖不到（要真起两个定时器 + 真建 orgs 目录），所以用源码断言兜。
 * 参见记忆 feedback_early_return_swallows_appended_tail_call。
 */
const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(HERE, '..', 'bridge.mjs')

// 形如 foo(a, b) 的调用；(?<!function ) 排掉函数声明本身
const CALL = /(?<!function )\b(pushMirror|runMemorySync)\(([^)]*)\)/g

test('pushMirror / runMemorySync 的每个调用点都必须传 org', async () => {
  const src = await fs.readFile(SRC, 'utf8')
  const bad = []
  for (const m of src.matchAll(CALL)) {
    const [whole, fn, args] = m
    const line = src.slice(0, m.index).split('\n').length
    const parts = args.split(',').map((s) => s.trim()).filter(Boolean)
    if (parts.length < 2 || !/org/.test(parts[1])) {
      bad.push(`bridge.mjs:${line} ${whole.trim()}`)
    }
  }
  assert.deepEqual(bad, [], '这些调用点漏了 org（报告里 l1 会恒 null 并与其他路径打架）:\n' + bad.join('\n'))
})

test('扫描器本身有效：能认出调用点，且不把函数声明当调用', async () => {
  const src = await fs.readFile(SRC, 'utf8')
  const hits = [...src.matchAll(CALL)]
  // 至少 4 个真实调用点（runMemorySync x2 + pushMirror x3 中的若干）
  assert.ok(hits.length >= 4, `只匹配到 ${hits.length} 个调用点，扫描器可能失效了`)
  for (const m of hits) {
    assert.ok(!/^\s*(async )?function/.test(src.slice(Math.max(0, m.index - 20), m.index)), '把声明当成调用了')
  }
})
