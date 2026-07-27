import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

test('没有 Grok 原生目录的 Kimi 用户仍会执行向量补算', async () => {
  const source = await fs.readFile(new URL('../lib/memory-sync.mjs', import.meta.url), 'utf8')
  const start = source.indexOf('export async function syncUserGrokMemory')
  const end = source.indexOf('\n}', start) + 2
  const body = source.slice(start, end)

  assert.ok(body.indexOf('const mem = await ensureUserMemory') < body.indexOf('await fs.access(memDir)'))
  assert.match(body, /catch \{[\s\S]*继续做 ai-memory 向量补算[\s\S]*\}/)
  assert.match(body, /await backfillEmbeddings\(uid, mem,/)
  assert.doesNotMatch(body, /no grok memory yet/)
})
