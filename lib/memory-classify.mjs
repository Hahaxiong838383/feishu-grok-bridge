/**
 * H-0065 · 记忆自动分类器（执行面）。
 *
 * 为什么在执行面：分类 LLM 通道（H_MEMORY_LLM_URL，默认 dev198 本机代理）
 * 控制面够不着；而记忆写入本来就是「控制面入队 → 执行面在用户实例上执行」的
 * 异步模型，分类挂在执行时刻是唯一不引入新跨机依赖的位置。
 *
 * 三态返回，语义必须区分（memory-capture 2026-07-31 的教训同型——
 * 故障不得伪装成正常判定）：
 *   null                                → LLM 不可用（超时/HTTP 错/网络）
 *   { ok:false, reason, suggestion? }   → LLM 答了但不可采纳（形状坏 / 置信不足）
 *   { ok:true, lifecycle, cognitiveType, kind, confidence, reason }
 *
 * 调用方对 null 与 ok:false 的落点相同（保守默认 long/semantic/fact——
 * 宁长勿短：错标 short 的长期记忆会被到期清理真删，错标 long 只是多留一阵），
 * 但日志必须分开记，否则「模型判不准」和「通道挂了」在运维眼里同形。
 */
import {
  MEMORY_COGNITIVE_TYPES,
  MEMORY_KINDS,
  MEMORY_LIFECYCLES,
} from './memory-lifecycle.mjs'

const LLM_URL = process.env.H_MEMORY_LLM_URL || 'http://127.0.0.1:18241/v1'
const LLM_MODEL = process.env.H_MEMORY_LLM_MODEL || 'proxy'
/** 低于此置信度不采纳建议（落默认值）。 */
export const CLASSIFY_CONFIDENCE_MIN = 0.6
const MAX_INPUT_CHARS = 2400
const TIMEOUT_MS = 30_000

const PROMPT = `给下面这条个人记忆打分类标签。只输出一个 JSON 对象，不要任何其它文字。

字段与取值（只能从枚举里选）：
- lifecycle: "short"（几天内就过时的临时信息）| "mid"（一段时期内有用的经历/进展）| "long"（长期有效的偏好/规则/事实）
- cognitiveType: "episodic"（具体经历、某次事件）| "semantic"（一般知识、稳定事实）
- kind: "fact"（事实）| "rule"（规矩/偏好/约定）| "decision"（拍板的决定）| "gotcha"（踩过的坑/教训）
- confidence: 0 到 1 的小数，你对这组标签的把握
- reason: 一句话依据，不超过 40 字

拿不准时倾向 lifecycle="long"（错删的代价远大于多保留）。

记忆内容：
`

function clip(text, max) {
  return String(text || '').slice(0, max)
}

/** 剥掉 LLM 常见的 \`\`\`json 围栏后严格解析；解析不出返回 null。 */
function parseJsonLoose(raw) {
  const text = String(raw || '').trim()
  const unfenced = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const start = unfenced.indexOf('{')
  const end = unfenced.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(unfenced.slice(start, end + 1))
  } catch {
    return null
  }
}

/**
 * @param {string} text 记忆正文（含标题）
 * @returns {Promise<null | {ok:false, reason:string, suggestion?:object}
 *   | {ok:true, lifecycle:string, cognitiveType:string, kind:string, confidence:number, reason:string}>}
 */
export async function classifyMemory(text, { log = () => {}, fetchImpl = fetch } = {}) {
  let raw
  try {
    const res = await fetchImpl(`${LLM_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: LLM_MODEL,
        messages: [{ role: 'user', content: PROMPT + clip(text, MAX_INPUT_CHARS) }],
        max_tokens: 220,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const d = await res.json()
    raw = String(d?.choices?.[0]?.message?.content || '')
  } catch (err) {
    log('memory classify llm fail', String(err?.message || err).slice(0, 120))
    return null // 通道故障 ≠ 模型判不准，见文件头
  }

  const parsed = parseJsonLoose(raw)
  if (!parsed) return { ok: false, reason: 'bad-shape' }
  // LLM 散文是系统边界输入：枚举逐项校验，任一非法即整体拒绝，
  // 绝不把「差不多对」的脏值写进 store。
  const lifecycle = String(parsed.lifecycle || '')
  const cognitiveType = String(parsed.cognitiveType || '')
  const kind = String(parsed.kind || '')
  const confidence = Number(parsed.confidence)
  if (
    !MEMORY_LIFECYCLES.has(lifecycle) ||
    !MEMORY_COGNITIVE_TYPES.has(cognitiveType) ||
    !MEMORY_KINDS.has(kind) ||
    !Number.isFinite(confidence) || confidence < 0 || confidence > 1
  ) {
    return { ok: false, reason: 'bad-shape' }
  }
  const suggestion = {
    lifecycle,
    cognitiveType,
    kind,
    confidence: Math.round(confidence * 100) / 100,
    reason: clip(parsed.reason, 120),
  }
  if (confidence < CLASSIFY_CONFIDENCE_MIN) {
    return { ok: false, reason: 'low-confidence', suggestion }
  }
  return { ok: true, ...suggestion }
}
