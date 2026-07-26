/**
 * H · 任务执行轨迹（管理员/用户白盒 A 档 · **只读**）。
 *
 * 回答：「**这次任务是怎么跑完的？**走了几轮、调了哪些工具、哪一步慢、哪一步失败。」
 *
 * ## 为什么是只读版
 *
 * 不在 grok-runner 的执行路径上埋任何点 —— 观测不该有能力拖垮被观测的系统。
 * 数据全部来自 grok 自己已经在写的 `<用户沙箱>/.grok/logs/unified.jsonl`，
 * 我们只是读它。engine 换版本或不再写这个文件，这里退化成「没有数据」，
 * 不影响任何主流程。
 *
 * ## 它记了什么（实测 grok 0.2.112）
 *
 *   shell.handle_prompt.start      一次用户输入开始
 *   shell.turn.build_request_done  build_request_ms
 *   shell.turn.inference_done      ttft_ms 首字延迟 / model_elapsed_ms / attempts 重试
 *                                  / prompt_tokens / cached_prompt_tokens / completion_tokens
 *   shell.tool.exec_done           tool_name / elapsed_ms / success
 *   ctx.loop_index                 agent 循环第几轮
 *
 * ## 隐私：白名单，不是黑名单
 *
 * ⚠️ 实测发现 `ctx.output_preview` 里有**最长 200 字符的模型输出正文**。
 * 这个文件是 grok 写的，它将来加什么字段我们控制不了 —— 所以取数必须是
 * **只放行已知安全的字段**，而不是「排除几个已知危险的」。黑名单在上游
 * 加字段那天就会漏。
 *
 * 放行的只有：数值遥测 + 工具名 + 模型名。
 * 明确不放行：output_preview（正文）、prompt_id / task_id / sid 原值（可关联）、
 * path（文件路径，暴露沙箱内结构）、scope、reason。
 * 错误文本是例外 —— 「哪步失败」离了它没法查，所以放行但**过 scrubSecrets
 * 再硬截断**，且在界面上标明它可能包含任务内容片段。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { scrubSecrets } from './memory-digest.mjs'

const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
/** 只读文件尾部，避免日志涨大后整读。 */
const MAX_BYTES = Number(process.env.H_TRACE_MAX_BYTES || 512 * 1024)
/** 最多回溯几次任务。 */
const MAX_TASKS = Number(process.env.H_TRACE_MAX_TASKS || 10)
const MAX_TOOLS_PER_TASK = 60
const MAX_ERR_CHARS = 160

/** 数值遥测白名单：只有这些 ctx 字段会被读出来。 */
const NUM_FIELDS = new Set([
  'loop_index',
  'elapsed_since_turn_start_ms',
  'build_request_ms',
  'model_elapsed_ms',
  'ttft_ms',
  // itl_p50_ms 实测出现 25 次、非零 0 次 —— 恒为 0 的指标不收，展示它只会误导
  'attempts',
  'prompt_tokens',
  'cached_prompt_tokens',
  'completion_tokens',
  'reasoning_tokens',
  'tokens_per_sec',
  'elapsed_ms',
])

function num(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** 只取白名单里的数值 + 少数已知安全的短标识。 */
function pickCtx(ctx) {
  if (!ctx || typeof ctx !== 'object') return {}
  const out = {}
  for (const [k, v] of Object.entries(ctx)) {
    if (NUM_FIELDS.has(k)) {
      const n = num(v)
      if (n != null) out[k] = n
    } else if (k === 'tool_name' || k === 'model') {
      // 工具名/模型名是标识符不是内容，但仍限长防意外
      out[k] = String(v).slice(0, 48)
    } else if (k === 'success') {
      out.success = Boolean(v)
    }
    // 其余一律丢弃 —— 包括 output_preview（含正文）、path、prompt_id 等
  }
  return out
}

/** 读文件尾部若干字节（大日志不整读）。 */
async function tailBytes(file, maxBytes) {
  const fh = await fs.open(file, 'r')
  try {
    const { size } = await fh.stat()
    const start = Math.max(0, size - maxBytes)
    const buf = Buffer.alloc(Math.min(size, maxBytes))
    await fh.read(buf, 0, buf.length, start)
    let text = buf.toString('utf8')
    // 起点可能落在半行中间，丢掉第一行残片
    if (start > 0) text = text.slice(text.indexOf('\n') + 1)
    return text
  } finally {
    await fh.close()
  }
}

/**
 * 还原该用户最近几次任务的执行轨迹。
 *
 * @returns {Promise<{ok:boolean, tasks:Array<object>, reason?:string}>}
 *          读不到日志返回 ok:false + reason（**不是空数组**——
 *          「没数据」和「没跑过任务」在排障时是两回事）
 */
export async function buildTaskTrace(uid, { maxTasks = MAX_TASKS } = {}) {
  const logFile = path.join(USERS_ROOT, uid, '.grok', 'logs', 'unified.jsonl')
  let text
  try {
    text = await tailBytes(logFile, MAX_BYTES)
  } catch (err) {
    return { ok: false, tasks: [], reason: `读不到引擎日志（${String(err.code || err.message).slice(0, 40)}）` }
  }

  /** @type {Array<object>} */
  const tasks = []
  let cur = null
  const finish = () => {
    if (cur && (cur.tools.length || cur.turns || cur.errors.length)) tasks.push(cur)
    cur = null
  }

  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let d
    try {
      d = JSON.parse(line)
    } catch {
      continue
    }
    const msg = String(d.msg || '')
    const c = pickCtx(d.ctx)
    const ts = String(d.ts || '').slice(0, 24)

    if (msg === 'shell.handle_prompt.start' || msg === 'shell.prompt.queued') {
      if (!cur) cur = { startedAt: ts, endedAt: ts, turns: 0, tools: [], errors: [], tokens: {}, ttftMs: null, ttftSamples: 0, totalMs: 0, wallMs: 0 }
      continue
    }
    if (!cur) {
      // 日志尾部可能从半途开始，没看到 start 也要能拼出一段
      cur = { startedAt: ts, endedAt: ts, turns: 0, tools: [], errors: [], tokens: {}, ttftMs: null, ttftSamples: 0, totalMs: 0, wallMs: 0, partial: true }
    }
    cur.endedAt = ts

    if (msg === 'shell.turn.inference_done') {
      cur.turns += 1
      // ttft_ms 实测只有约 1/6 的推理轮带这个字段，且个别为 0。
      // 取"第一个非零"并记录覆盖度 —— 直接取第一个会采到 0，展示成"首字 0ms"。
      if (c.ttft_ms) {
        if (cur.ttftMs == null) cur.ttftMs = c.ttft_ms
        cur.ttftSamples = (cur.ttftSamples || 0) + 1
      }
      if (c.model_elapsed_ms) cur.totalMs += c.model_elapsed_ms
      // 墙钟时长用引擎自己的 elapsed_since_turn_start_ms 取最大值：
      // 累加 model_elapsed_ms 只是模型侧耗时，不含工具执行与等待
      if (c.elapsed_since_turn_start_ms != null) {
        cur.wallMs = Math.max(cur.wallMs || 0, c.elapsed_since_turn_start_ms)
      }
      for (const k of ['prompt_tokens', 'cached_prompt_tokens', 'completion_tokens', 'reasoning_tokens']) {
        if (c[k] != null) cur.tokens[k] = (cur.tokens[k] || 0) + c[k]
      }
      if (c.attempts != null && c.attempts > 1) {
        cur.errors.push({ at: ts, kind: 'retry', detail: `模型调用重试 ${c.attempts} 次` })
      }
      if (c.model) cur.model = c.model
      continue
    }
    if (msg === 'shell.tool.exec_done') {
      if (cur.tools.length < MAX_TOOLS_PER_TASK) {
        cur.tools.push({
          name: c.tool_name || '?',
          ms: c.elapsed_ms ?? null,
          ok: c.success !== false, // 缺字段时按成功处理，但下面 warn/error 仍会记
          round: c.loop_index ?? null,
        })
      }
      continue
    }
    // 引擎自己报的 warn/error —— 「哪步出问题」的主要线索
    if (d.lvl === 'warn' || d.lvl === 'error') {
      if (cur.errors.length < 20) {
        const raw = typeof d.ctx?.error === 'string' ? d.ctx.error : ''
        cur.errors.push({
          at: ts,
          kind: d.lvl,
          // 错误文本可能夹带任务内容片段 → 过 secret 脱敏 + 硬截断
          detail: scrubSecrets(`${msg}${raw ? `: ${raw}` : ''}`).slice(0, MAX_ERR_CHARS),
        })
      }
      continue
    }
    if (msg === 'shell.turn.complete' || msg === 'shell.handle_prompt.done') {
      finish()
    }
  }
  finish()

  // 最近的排前面
  tasks.reverse()
  return { ok: true, tasks: tasks.slice(0, maxTasks) }
}
