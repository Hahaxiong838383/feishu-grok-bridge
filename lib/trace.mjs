/**
 * H-F1 · 统一任务轨迹层（append-only JSONL）。
 *
 * 落盘：`<userRootHost>/traces/<yyyy-mm-dd>/<chatId>.jsonl`，每任务两行：
 *   task_begin —— 引擎/模型/来源 + 注入 prompt 全文（构成可回放）
 *   task_end   —— 结果（回复全文/退出码/耗时）+ 归一 usage 三桶
 * 两行共享 taskId；begin 先落盘，任务中途崩溃至少留下「谁在跑、注了什么」。
 * 目录树即索引（penguin trace-service 模式）：日期目录 + 每会话一文件，
 * 天然按天轮转，浏览端点只需 readdir，不引入任何 DB。
 *
 * 与 lib/task-trace.mjs 的分工（名字近，职责完全不同，别合并）：
 *  - task-trace.mjs = **只读展示层**：读 grok 自己的 unified.jsonl 重建
 *    「怎么跑的」时间线给白盒页，隐私走字段白名单（不放行正文/sid 原值）；
 *  - 本模块 = **执行路径记录层**：bridge 亲手落「注了什么 / 回了什么 /
 *    花了多少」，是排障回放与 token 记账的原始层。
 *
 * 隐私边界（红线）：轨迹含用户对话**全文**，只落在用户自己的树
 * `<userRoot>/traces/`（与 chat-history 同一隐私域），不进 git、不出境。
 * 未来任何**展示端点**：用户看自己的可以给全文；管理员看他人的必须走
 * task-trace 式字段白名单——那边实测过 grok 日志会夹带正文
 * （ctx.output_preview），「白名单而非黑名单」的教训在这里同样成立。
 *
 * 铁律：
 *  - 写失败绝不阻塞任务主链路，但必须 log —— 吞错红线：不许 .catch(()=>{})
 *    静默（「以后靠这条轨迹下结论」的记账不能建在静默吞错上）。
 *  - 仅 user ctx（sandbox 非空）写轨迹；owner 路径零变化。
 *  - 大字段截断带 `[...N chars dropped]` 标记（penguin CappedTextBuffer
 *    思想）：消费方永远知道自己少看了多少，而不是拿到貌似完整的假全文。
 *  - usage 归一为 {input, output, cacheRead, cacheWrite, total, reasoning}：
 *    三引擎原生落盘完全不同（2026-07-27 dev198 实测），采集口径各自注释；
 *    拿不到就如实记 null，绝不编数（no-guessing）。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { summarizeZeroReply } from './zero-reply.mjs'

/** 单字段截断上限：prompt/reply 全文进轨迹是排障刚需，但要防极端大回复。 */
export const TRACE_FIELD_MAX = 64 * 1024

/** 文件名白名单（chatId 直接进路径，必须在拼路径前清洗——防穿越）。 */
function safeName(s) {
  const cleaned = String(s || 'unknown').replace(/[^A-Za-z0-9_-]/g, '_')
  return cleaned.slice(0, 80) || 'unknown'
}

/** 截断并带丢弃量标记（尾部保留：错误原因/结论通常在结尾）。 */
export function capField(text, max = TRACE_FIELD_MAX) {
  const s = String(text ?? '')
  if (s.length <= max) return s
  const dropped = s.length - max
  return `[...${dropped} chars dropped...]${s.slice(dropped)}`
}

function localDate(d = new Date()) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * 开始一条任务轨迹：立即 append task_begin，返回 end() 收尾器。
 * 任何一步失败 → log 后返回 no-op end（主链路零影响）。
 */
export async function beginTaskTrace(userRootHost, meta, { log = () => {} } = {}) {
  const noop = { taskId: null, end: async () => {} }
  if (!userRootHost) return noop
  const taskId = `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const file = path.join(
    userRootHost,
    'traces',
    localDate(),
    `${safeName(meta.chatId || meta.sessionKey)}.jsonl`,
  )
  const beginRec = {
    ts: new Date().toISOString(),
    type: 'task_begin',
    taskId,
    engine: meta.engine || null,
    model: meta.model || null,
    providerModel: meta.providerModel || null,
    uid: meta.uid || null,
    source: meta.source || 'feishu',
    sessionKey: meta.sessionKey || null,
    // prompt 三分量分字段记全文 = 判别性证据源：身份/内容层排障靠回放这里。
    // 分字段而非拼接串：回答「注了什么历史/system 里声明了什么」不用再切分
    prompt: capField(meta.prompt),
    promptChars: String(meta.prompt ?? '').length,
    historyText: meta.historyText ? capField(meta.historyText) : null,
    historyChars: meta.historyText ? String(meta.historyText).length : 0,
    systemAppend: meta.systemAppend ? capField(meta.systemAppend) : null,
    systemAppendChars: meta.systemAppend ? String(meta.systemAppend).length : 0,
    // 2026-09-06 服务端召回注入：注了什么记忆块、几条。没注入时 null/0（仪表按这两列数）。
    recallText: meta.recallText ? capField(meta.recallText) : null,
    recallChars: meta.recallText ? String(meta.recallText).length : 0,
    recallItems: Number(meta.recallItems) || 0,
  }
  try {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.appendFile(file, `${JSON.stringify(beginRec)}\n`, 'utf8')
  } catch (err) {
    log('trace begin fail', String(err.message || err).slice(0, 120))
    return noop
  }
  return {
    taskId,
    /** 收尾：result = {ok, exitCode, durationMs, reply, error, usage, model} */
    async end(result = {}) {
      const endRec = {
        ts: new Date().toISOString(),
        type: 'task_end',
        taskId,
        ok: result.ok === true,
        exitCode: result.exitCode ?? null,
        durationMs: result.durationMs ?? null,
        reply: capField(result.reply ?? ''),
        replyChars: String(result.reply ?? '').length,
        error: result.error ? capField(String(result.error), 2000) : null,
        // 归一三桶；采集失败为 null（如实，不编数）
        usage: result.usage ?? null,
        // 2026-09-22：跑完后的实际模型（grok 为真正传给 -m 的值）。task_begin 的 model 是
        // 起跑前的最佳已知值，两者不一致就是「自述错」的信号。不传则 null，不编。
        model: result.model ?? null,
      }
      try {
        await fs.appendFile(file, `${JSON.stringify(endRec)}\n`, 'utf8')
      } catch (err) {
        log('trace end fail', String(err.message || err).slice(0, 120))
      }
      // 零回复观测（2026-09-04）。放在**记账之后**：这行挂了不能连累 trace 落盘。
      // 这里是三引擎共同的终态汇聚点，也是**唯一拿得到 usage 的地方**——
      // out_tok/turns 回答的是「模型到底干没干活」，即「用户等了十分钟的空白，
      // 背后是烧了两万 token 还是刚起步就挂」。
      // ⚠️ 本进程（runner-worker）没有飞书 client，发不了卡：**告警在 bridge 侧**
      // （见 bridge.mjs「零回复 owner 告警」），这里只落日志，别在这儿加发送。
      if (endRec.replyChars === 0) {
        const z = summarizeZeroReply({
          error: result.error,
          usage: result.usage,
          durationMs: result.durationMs,
          uid: meta.uid,
          model: meta.model,
          engine: meta.engine,
        })
        log('zero reply', `task=${taskId}`, z.ownerText)
      }
    },
  }
}

/**
 * 容错读取：逐行 JSON.parse，坏行（含被 kill 留下的截断尾行）跳过不抛。
 * 未来 dashboard 浏览端点与测试共用。
 */
export async function readTraceLines(file) {
  let raw
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch {
    return []
  }
  const out = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line))
    } catch {
      // 截断尾行 / 损坏行：容忍并跳过（penguin readTraceTolerant 语义）
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// 三引擎 usage 采集器（口径实测于 2026-07-27，见 h-byos 项目记忆）
// ---------------------------------------------------------------------------

/**
 * omp：会话落盘 `.omp/agent/sessions/<cwd-slug>/<ts>_<uuid>.jsonl` 内
 * assistant message 自带完整 usage（input/output/cacheRead/cacheWrite/
 * totalTokens/reasoningTokens + ttft/duration/stopReason/model/provider）。
 * 不猜 slug 规则：扫全部子目录里 mtime >= sinceMs 的文件（目录数很少），
 * 取时间窗内最后一条带 usage 的 assistant 消息。
 */
export async function collectOmpUsage(userRootHost, sinceMs, { log = () => {} } = {}) {
  try {
    const base = path.join(userRootHost, '.omp', 'agent', 'sessions')
    let dirs
    try {
      dirs = await fs.readdir(base)
    } catch {
      return null
    }
    const candidates = []
    for (const d of dirs) {
      const dir = path.join(base, d)
      let files
      try {
        files = await fs.readdir(dir)
      } catch {
        continue
      }
      for (const f of files) {
        if (!f.endsWith('.jsonl')) continue
        const full = path.join(dir, f)
        const st = await fs.stat(full).catch(() => null)
        if (st && st.mtimeMs >= sinceMs) candidates.push({ full, mtime: st.mtimeMs })
      }
    }
    if (!candidates.length) return null
    candidates.sort((a, b) => a.mtime - b.mtime)
    // 最新文件 = 本次任务的会话（omp 每次 -p 新开一个会话文件）
    const lines = await readTraceLines(candidates[candidates.length - 1].full)
    let picked = null
    for (const rec of lines) {
      const m = rec?.message
      if (rec?.type === 'message' && m?.role === 'assistant' && m?.usage) picked = m
    }
    if (!picked) return null
    const u = picked.usage
    return {
      input: u.input ?? null,
      output: u.output ?? null,
      cacheRead: u.cacheRead ?? null,
      cacheWrite: u.cacheWrite ?? null,
      total: u.totalTokens ?? null,
      reasoning: u.reasoningTokens ?? null,
      ttftMs: picked.ttft ?? null,
      stopReason: picked.stopReason ?? null,
      sourceModel: picked.model ?? null,
      via: 'omp-session-jsonl',
    }
  } catch (err) {
    log('omp usage collect fail', String(err.message || err).slice(0, 120))
    return null
  }
}

/** grok：unified.jsonl 增量窗口起点（任务开始时调，记当前字节数）。 */
export async function grokUsageOffset(userRootHost) {
  try {
    const st = await fs.stat(path.join(userRootHost, '.grok', 'logs', 'unified.jsonl'))
    return st.size
  } catch {
    return 0 // 文件还不存在 = 从头读
  }
}

/**
 * grok：读 unified.jsonl 从 offset 起的增量，聚合本任务窗口内全部
 * `shell.turn.inference_done` 事件（一任务多轮推理 → 求和）。
 * ctx 字段实测：prompt_tokens/completion_tokens/cached_prompt_tokens/
 * reasoning_tokens/tokens_per_sec/ttft_ms，记录带 sid 可关联会话。
 * ⚠️ 口径注记：prompt_tokens 是否已含 cached_prompt_tokens 未从官方确认，
 * input 先记原值、cacheRead 单独记，消费端算成本时再定口径。
 */
export async function collectGrokUsage(userRootHost, offset, { log = () => {} } = {}) {
  try {
    const file = path.join(userRootHost, '.grok', 'logs', 'unified.jsonl')
    const st = await fs.stat(file).catch(() => null)
    if (!st || st.size <= offset) return null
    const fh = await fs.open(file, 'r')
    let chunk
    try {
      const len = st.size - offset
      const buf = Buffer.alloc(len)
      await fh.read(buf, 0, len, offset)
      chunk = buf.toString('utf8')
    } finally {
      await fh.close()
    }
    const agg = { input: 0, output: 0, cacheRead: 0, reasoning: 0, turns: 0 }
    let actualModel = null
    const sids = new Set()
    let lastTtft = null
    for (const line of chunk.split('\n')) {
      if (!line.includes('inference_done') && !line.includes('model changed')) continue
      let rec
      try {
        rec = JSON.parse(line)
      } catch {
        continue // 增量窗口首行可能是半截（offset 落在行中间）：跳过
      }
      // CLI 每次进程启动都会打一条「model changed」（含 resume），ctx.model
      // 是本次进程真实生效的模型——这才是「实际调用」，与 config/trace 的
      // 钉定意图分开记（2026-08-03：意图 4.5 / 实际 4.20 的纸面账教训）。
      if (rec?.msg === 'model changed' && rec.ctx?.model) {
        actualModel = String(rec.ctx.model)
        continue
      }
      if (rec?.msg !== 'shell.turn.inference_done' || !rec.ctx) continue
      agg.input += rec.ctx.prompt_tokens || 0
      agg.output += rec.ctx.completion_tokens || 0
      agg.cacheRead += rec.ctx.cached_prompt_tokens || 0
      agg.reasoning += rec.ctx.reasoning_tokens || 0
      agg.turns += 1
      if (rec.sid) sids.add(rec.sid)
      if (rec.ctx.ttft_ms != null) lastTtft = rec.ctx.ttft_ms
    }
    if (!agg.turns) return null
    return {
      input: agg.input,
      output: agg.output,
      cacheRead: agg.cacheRead,
      cacheWrite: null, // grok 无此桶
      total: agg.input + agg.output,
      reasoning: agg.reasoning,
      turns: agg.turns,
      ttftMs: lastTtft,
      actualModel,
      sids: [...sids],
      via: 'grok-unified-jsonl',
    }
  } catch (err) {
    log('grok usage collect fail', String(err.message || err).slice(0, 120))
    return null
  }
}

/**
 * kimi：平台尚无真实 kimi 会话（2026-07-27），落盘位置未实测——二进制
 * 字段全套存在（input_tokens/output_tokens/cached_tokens），此处按已知
 * 候选路径探测；全部落空如实返回 null。首个真实会话后据实补口径，
 * 禁止在此之前编造字段映射（no-guessing）。
 */
export async function collectKimiUsage(kimiHomeHost, sinceMs, { log = () => {} } = {}) {
  try {
    for (const sub of ['sessions', 'logs']) {
      const dir = path.join(kimiHomeHost, sub)
      let files
      try {
        files = await fs.readdir(dir)
      } catch {
        continue
      }
      for (const f of files) {
        const full = path.join(dir, f)
        const st = await fs.stat(full).catch(() => null)
        if (!st || !st.isFile() || st.mtimeMs < sinceMs) continue
        // 只探测存在性并留证：字段口径未实测，不做映射
        log('kimi usage candidate found (口径待实测)', path.join(sub, f))
      }
    }
    return null
  } catch {
    return null
  }
}
