/**
 * 网关层确定性记忆捕获（H-P6.2，2026-07-26）——沙箱内跑不了 hooks 的补位。
 *
 * 为什么必须有：沙箱里没有 lifecycle hooks，此前的方案是在 AGENTS.md 里写指令
 * 让助手「自己主动写记忆」。但**指令是概率性的、hooks 是确定性的**：模型可能记、
 * 可能忘、可能记成流水账。川哥要求"指令式自路由必须起到 hooks 的效果"，那就
 * 不能只靠指令 —— 在**网关层**补一条确定性通道：每轮任务结束后，由 bridge 自己
 * 判断这一轮有没有值得长期记住的东西，有就写进去。
 *
 * 与指令式自路由并存、互为冗余：
 *   - 助手当轮主动写（快，带上下文判断）
 *   - 网关兜底捕获（稳，不依赖模型自觉）
 * 两边都写同一个作用域，重复内容靠 dedupe 的哈希挡掉。
 *
 * 隐私：复用 memory-sync 的 HR 门（人事/薪酬/面试类一律不入库），门内不过的
 * 内容直接丢弃且**不记录原文**。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { classifyHr } from './memory-sync.mjs'
import { findMemoryFiles } from './memory-seed.mjs'

const LLM_URL = process.env.H_MEMORY_LLM_URL || 'http://127.0.0.1:18241/v1'
const LLM_MODEL = process.env.H_MEMORY_LLM_MODEL || 'proxy'
const MEMORY_ROOT = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory'
/**
 * 太短的对话不值得过一次 LLM。**阈值按中文密度定**：真机实测川哥的消息
 * 「以后都要这样好好的哦」(10字)、「这事就定成这样吧，你不定期的自我检测一下」(20字)
 * —— 都是该记的内容，却被第一版 24 字的门全挡在外面、连判断都没进。
 * 中文 20 字足够承载一个完整决定，别按英文的话痨程度设阈值。
 */
const MIN_CHARS = 8

/**
 * 记忆信号词：出现这些句式说明用户在**立规矩/下结论/派活**，
 * 无视长度直接送判断。对应 PROMPT 里点名要记的四类。
 * 长度门只用来挡纯闲聊，不该挡住「以后都…」这种六个字的硬约束。
 */
const SIGNAL_RE =
  /以后|今后|下次|每次|都要|都得|别再|不要再|记住|记一下|我习惯|我一般|默认|就定|定成|决定|说好|约定|规矩|待办|回头|有空|不定期|定期/
/** 单条捕获上限，防止把整段回复灌进记忆。 */
const MAX_ITEM_CHARS = 300

const PROMPT = `判断下面这轮对话里有没有**值得长期记住**的信息。

只认这四类，且必须是对话里明确出现过的：
1. 用户的稳定偏好或工作习惯（"以后都…"、"我习惯…"、"别再…"）
2. 拍板的决定及其理由
3. 项目背景、约定、长期有效的事实
4. 明确的待办或未决事项
5. 近期完成的重要工作、可复用结果、当前进度或阻塞（以后继续任务时有用）

不认：纯寒暄、对助手自身的提问、无后续价值的临时查询、你的推测。
助手回复只能作为“任务确实完成了什么、得到什么结果”的证据；偏好、决定和待办
仍必须来自用户明确表达，不能把助手自己的建议写成用户事实。

输出要求：
- 有 → 每条一行，以「- 」开头，直述事实，不加"用户说"这类前缀，总共不超过 3 条。
- 没有 → 只输出两个字：无
- 不得编造。不得出现任何模型名或引擎名。

对话：
`

/**
 * 让 LLM 判断并提炼。失败绝不能影响主流程（捕获是增益），但**失败必须与「无内容」
 * 可区分**：
 *   ''   → LLM 正常应答，判定这段对话没什么值得记的
 *   null → 调用失败（上游 502 / 超时 / 网络），什么都没判过
 *
 * 2026-07-31 实测代价：记忆抽取 LLM 连续 502 共 54 次，第一版两种情况都返回 ''，
 * 于是全被记成 `skipped: nothing-worth`。某租户 161 次会话只捕获 4 条，日志里
 * 19 次「没什么值得记的」其中 16 次其实是上游挂了——**故障被伪装成了正常判定**，
 * 既看不出来，也无从重试或补偿。
 */
async function extract(text, { log = () => {} } = {}) {
  try {
    const res = await fetch(`${LLM_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: LLM_MODEL,
        messages: [{ role: 'user', content: PROMPT + text }],
        max_tokens: 400,
        temperature: 0.1,
      }),
      signal: AbortSignal.timeout(45_000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const d = await res.json()
    const out = String(d?.choices?.[0]?.message?.content || '').trim()
    if (!out || out === '无' || /^无[。.]?$/.test(out)) return ''
    return out
  } catch (err) {
    log('memory capture llm fail', String(err.message || err).slice(0, 120))
    return null // ≠ ''，见函数头：故障不得伪装成「无内容」
  }
}

/** 已捕获过的内容哈希，防同一条反复追加。 */
async function seenPath(uid) {
  return path.join(MEMORY_ROOT, uid, 'capture-seen.json')
}

async function loadSeen(uid) {
  try {
    return new Set(JSON.parse(await fs.readFile(await seenPath(uid), 'utf8')))
  } catch {
    return new Set()
  }
}

async function saveSeen(uid, set) {
  const arr = [...set].slice(-500) // 只留最近 500 条哈希
  await fs.writeFile(await seenPath(uid), JSON.stringify(arr), 'utf8').catch(() => {})
}

function hashOf(line) {
  return crypto.createHash('sha1').update(line.replace(/\s+/g, '')).digest('hex').slice(0, 16)
}

/**
 * 捕获一轮对话。**永不抛**，失败只记日志。
 *
 * @param {string} uid
 * @param {{userText:string, replyText:string, log?:Function}} o
 * @returns {Promise<{written:number, skipped?:string}>}
 */
export async function captureExchange(uid, { userText = '', replyText = '', log = () => {} } = {}) {
  try {
    const u = String(userText || '').trim()

    // 隐私门必须**排在长度检查之前**：自测时"帮我看下张三的绩效考核和薪酬调整
    // 方案"只有 20 字，被 too-short 提前返回，压根没走到隐私判定 —— 短文本一样
    // 可能是他人 HR 数据，短≠安全。任何提前 return 都不得越过这道门。
    // ⚠️ classifyHr 返回的是**命中词数组**，不是 {hit}。第一版写成 `.hit` 恒为
    // undefined，隐私门形同虚设 —— 用返回值前必须先看它到底返回什么。
    if (classifyHr(u).length > 0 || classifyHr(String(replyText || '')).length > 0) {
      log('memory capture blocked by privacy gate', uid) // 只记命中，不记原文
      return { written: 0, skipped: 'privacy' }
    }

    // 有信号词就无视长度；否则才用长度门挡闲聊
    if (u.length < MIN_CHARS && !SIGNAL_RE.test(u)) {
      return { written: 0, skipped: 'too-short' }
    }

    // 用户发言决定偏好/决定/待办；助手回复只用于确认任务结果与项目进度。
    // 回复截到 1200 字，避免只留下开场白、把真正结果切掉。
    const convo = `用户：${u.slice(0, 1500)}\n助手完成情况（只可提炼任务结果，不可反推用户偏好）：${String(replyText || '').slice(0, 1200)}`
    const extracted = await extract(convo, { log })
    // null = 上游没答上来，和「答了、判定没价值」是两回事。混成一个标签会让
    // 「这段对话不值得记」与「记忆服务当时挂了」在日志里完全同形，运维只能看到
    // 一片 nothing-worth，既不会去查故障，也不知道该补偿谁。
    if (extracted === null) {
      log('memory capture llm unavailable', uid)
      return { written: 0, skipped: 'llm-unavailable' }
    }
    if (!extracted) return { written: 0, skipped: 'nothing-worth' }

    const lines = extracted
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('- ') && l.length > 4)
      .map((l) => l.slice(0, MAX_ITEM_CHARS))
      .slice(0, 3)
    if (!lines.length) return { written: 0, skipped: 'no-lines' }

    // 去重要按**输入**哈希，不能只按产出行：LLM 每次措辞略有差异，只哈希产出
    // 会让同一句话被反复写进去（自测第一版就是这么漏的）。两个维度都查。
    const seen = await loadSeen(uid)
    const inputKey = hashOf(u)
    if (seen.has(inputKey)) return { written: 0, skipped: 'dup-input' }

    const files = await findMemoryFiles(uid)
    const target = files.project[0] || files.global[0]
    if (!target) return { written: 0, skipped: 'no-target' }

    let cur = await fs.readFile(target, 'utf8').catch(() => '')
    // 最后一道：目标文件里已经有高度相似的行就不再追加（去标点后包含即算）
    const norm = (t) => t.replace(/[\s，。、；：,.;:·\-*]/g, '')
    const curNorm = norm(cur)
    const fresh = lines.filter((l) => {
      if (seen.has(hashOf(l))) return false
      const body = norm(l).slice(1) // 去掉开头的「-」
      return body.length > 6 && !curNorm.includes(body)
    })
    if (!fresh.length) {
      seen.add(inputKey)
      await saveSeen(uid, seen)
      return { written: 0, skipped: 'dup' }
    }
    const HEAD = '## 自动记录'
    if (!cur.includes(HEAD)) cur = `${cur.replace(/\s*$/, '')}\n\n${HEAD}\n`
    // 追加到「自动记录」小节末尾（不动用户自己写的其它小节）
    cur = `${cur.replace(/\s*$/, '')}\n${fresh.join('\n')}\n`
    await fs.writeFile(target, cur, 'utf8')

    seen.add(inputKey)
    for (const l of fresh) seen.add(hashOf(l))
    await saveSeen(uid, seen)
    log('memory captured', uid, `+${fresh.length} 条`, path.basename(path.dirname(target)))
    return { written: fresh.length }
  } catch (err) {
    log('memory capture fail', String(err.message || err).slice(0, 140))
    return { written: 0, skipped: 'error' }
  }
}
