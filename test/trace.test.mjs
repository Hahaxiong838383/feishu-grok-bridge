/**
 * H-F1 · 统一轨迹层测试。
 *
 * 锁五件事：①begin/end 两行落盘且 taskId 关联；②大字段截断带丢弃量标记
 * （消费方必须能看出「不完整」）；③chatId 进文件名前白名单清洗（防穿越）；
 * ④容错读取跳过截断尾行不抛（bwrap kill 场景）；⑤三引擎 usage 采集器
 * 按实测口径归一（fixture 用 2026-07-27 dev198 真机抄下的真实结构）。
 *
 * 跑：node --test test/trace.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  beginTaskTrace,
  capField,
  collectGrokUsage,
  collectOmpUsage,
  grokUsageOffset,
  readTraceLines,
  TRACE_FIELD_MAX,
} from '../lib/trace.mjs'

async function tmpRoot() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'h-trace-'))
}

test('begin/end 各落一行、taskId 关联、字段齐全', async () => {
  const root = await tmpRoot()
  const t = await beginTaskTrace(root, {
    engine: 'minimax',
    model: 'minimax-code-cn/MiniMax-M2.7',
    uid: 'u-test',
    chatId: 'oc_abc123',
    sessionKey: 'sk1',
    prompt: 'PROMPT-FULL-TEXT',
    historyText: 'HIST-FULL',
    systemAppend: 'SYS-APPEND-FULL',
  })
  assert.ok(t.taskId, 'taskId 缺失')
  await t.end({ ok: true, exitCode: 0, durationMs: 1234, reply: 'REPLY', usage: { input: 10 } })

  const day = new Date()
  const dateDir = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
  const file = path.join(root, 'traces', dateDir, 'oc_abc123.jsonl')
  const lines = await readTraceLines(file)
  assert.equal(lines.length, 2)
  const [b, e] = lines
  assert.equal(b.type, 'task_begin')
  assert.equal(e.type, 'task_end')
  assert.equal(b.taskId, e.taskId, 'begin/end taskId 不关联')
  assert.equal(b.engine, 'minimax')
  assert.equal(b.prompt, 'PROMPT-FULL-TEXT')
  assert.equal(b.historyText, 'HIST-FULL')
  assert.equal(b.historyChars, 9)
  assert.equal(b.systemAppend, 'SYS-APPEND-FULL')
  assert.equal(b.systemAppendChars, 15)
  assert.equal(e.ok, true)
  assert.equal(e.reply, 'REPLY')
  assert.equal(e.usage.input, 10)
})

test('大字段截断保尾部并带丢弃量标记', () => {
  const big = 'x'.repeat(TRACE_FIELD_MAX + 500) + 'TAIL'
  const capped = capField(big)
  assert.ok(capped.startsWith('[...'), '缺丢弃量标记')
  assert.ok(capped.includes('chars dropped'), '标记格式变了')
  assert.ok(capped.endsWith('TAIL'), '截断必须保尾部（错误原因在结尾）')
})

test('chatId 白名单清洗：路径穿越字符进不了文件名', async () => {
  const root = await tmpRoot()
  const t = await beginTaskTrace(root, { chatId: '../../etc/passwd', prompt: 'p' })
  await t.end({ ok: true })
  // 不允许在 root 之外产生任何文件；清洗后的文件必须仍在 traces/ 树内
  const entries = await fs.readdir(path.join(root, 'traces'), { recursive: true })
  const files = entries.filter((f) => String(f).endsWith('.jsonl'))
  assert.equal(files.length, 1)
  assert.ok(!String(files[0]).includes('..'), `文件名含穿越序列: ${files[0]}`)
})

test('容错读取：截断尾行/坏行跳过不抛', async () => {
  const root = await tmpRoot()
  const file = path.join(root, 'x.jsonl')
  await fs.writeFile(
    file,
    `${JSON.stringify({ a: 1 })}\nnot-json-at-all\n${JSON.stringify({ b: 2 })}\n{"trunc`,
    'utf8',
  )
  const lines = await readTraceLines(file)
  assert.deepEqual(lines, [{ a: 1 }, { b: 2 }])
})

test('写失败不阻塞：userRootHost 为文件（不可 mkdir）时返回 no-op end', async () => {
  const root = await tmpRoot()
  const asFile = path.join(root, 'not-a-dir')
  await fs.writeFile(asFile, 'x', 'utf8')
  const t = await beginTaskTrace(asFile, { chatId: 'c', prompt: 'p' })
  assert.equal(t.taskId, null)
  await t.end({ ok: true }) // 不抛即过
})

test('collectOmpUsage：真实结构 fixture 归一三桶 + 取最后一条 assistant usage', async () => {
  const root = await tmpRoot()
  const dir = path.join(root, '.omp', 'agent', 'sessions', '-workspace')
  await fs.mkdir(dir, { recursive: true })
  // 结构照抄 2026-07-27 dev198 真机实测样本（数值改造）
  const mk = (usage, out) =>
    JSON.stringify({
      type: 'message',
      message: {
        role: 'assistant',
        content: out,
        model: 'MiniMax-M2.7',
        provider: 'minimax-code-cn',
        stopReason: 'stop',
        ttft: 900,
        duration: 5000,
        usage,
      },
    })
  const lines = [
    JSON.stringify({ type: 'session' }),
    mk({ input: 100, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 105, reasoningTokens: 2 }, 'a'),
    mk({ input: 23728, output: 414, cacheRead: 7, cacheWrite: 3, totalTokens: 24142, reasoningTokens: 149 }, 'b'),
  ].join('\n')
  await fs.writeFile(path.join(dir, '2026-07-27T00-00-00-000Z_x.jsonl'), lines, 'utf8')
  const u = await collectOmpUsage(root, Date.now() - 60_000)
  assert.ok(u, '采集返回 null')
  assert.equal(u.input, 23728, '该取最后一条 assistant 的 usage')
  assert.equal(u.output, 414)
  assert.equal(u.total, 24142)
  assert.equal(u.reasoning, 149)
  assert.equal(u.cacheRead, 7)
  assert.equal(u.via, 'omp-session-jsonl')
  // 窗口外（sinceMs 在未来）→ null，绝不拿旧会话冒充本任务
  assert.equal(await collectOmpUsage(root, Date.now() + 60_000), null)
})

test('collectGrokUsage：offset 增量窗口只聚合新增 inference_done', async () => {
  const root = await tmpRoot()
  const dir = path.join(root, '.grok', 'logs')
  await fs.mkdir(dir, { recursive: true })
  const file = path.join(dir, 'unified.jsonl')
  const ev = (pt, ct, cached, sid) =>
    JSON.stringify({
      ts: 'x',
      msg: 'shell.turn.inference_done',
      sid,
      ctx: {
        prompt_tokens: pt,
        completion_tokens: ct,
        cached_prompt_tokens: cached,
        reasoning_tokens: 1,
        ttft_ms: 800,
      },
    })
  // 旧内容（任务开始前已存在）→ 不该被算进来
  await fs.writeFile(file, `${ev(999, 999, 0, 'old')}\n`, 'utf8')
  const offset = await grokUsageOffset(root)
  // 任务窗口内两轮推理 + 一条无关日志
  await fs.appendFile(
    file,
    `${JSON.stringify({ msg: 'other' })}\n${ev(100, 20, 30, 's1')}\n${ev(50, 10, 0, 's1')}\n`,
    'utf8',
  )
  const u = await collectGrokUsage(root, offset)
  assert.ok(u)
  assert.equal(u.input, 150, '旧行混进了聚合')
  assert.equal(u.output, 30)
  assert.equal(u.cacheRead, 30)
  assert.equal(u.turns, 2)
  assert.deepEqual(u.sids, ['s1'])
  assert.equal(u.via, 'grok-unified-jsonl')
  // 无新增 → null
  assert.equal(await collectGrokUsage(root, await grokUsageOffset(root)), null)
})

test('task_end 记跑完后的实际模型；不传则 null 不编（2026-09-22，task_begin 落后一格的自述错修复）', async () => {
  const root = await tmpRoot()
  const t = await beginTaskTrace(root, { engine: 'grok', model: 'grok-4.6', uid: 'u-test', chatId: 'oc_m1', prompt: 'p' })
  await t.end({ ok: true, reply: 'r', durationMs: 1, model: 'grok-4.7' })
  const t2 = await beginTaskTrace(root, { engine: 'grok', model: 'grok-4.6', uid: 'u-test', chatId: 'oc_m2', prompt: 'p' })
  await t2.end({ ok: true, reply: 'r', durationMs: 1 })
  const dir = path.join(root, 'traces')
  const [day] = await fs.readdir(dir)
  const read = async (name) =>
    (await fs.readFile(path.join(dir, day, name), 'utf8')).trim().split('\n').map((l) => JSON.parse(l))
  const a = await read('oc_m1.jsonl')
  assert.equal(a[0].type, 'task_begin')
  assert.equal(a[0].model, 'grok-4.6')
  assert.equal(a[1].type, 'task_end')
  assert.equal(a[1].model, 'grok-4.7', 'task_end 必须原样记 end() 传入的实际模型')
  const b = await read('oc_m2.jsonl')
  assert.equal(b[1].type, 'task_end')
  assert.equal(b[1].model, null, '没传就 null，不许拿 task_begin 的值编')
})
