/**
 * h-control · grok 引擎的「URL + API key」绑定（v1.48.0）。
 *
 * 背景：grok 原生支持自定义推理端点，机制是两个环境变量——
 * `GROK_MODELS_BASE_URL` + `XAI_API_KEY`。源码 xai-org/grok-build @afbc0fb
 * (`crates/codegen/xai-grok-shell/src/agent/`) 三处坐实：
 *
 *  - `ModelFetchAuth::resolve()` —— custom_endpoint **优先级高于 session**，
 *    设了 URL 就强制走 API key 鉴权，不需要 `grok login`，也不会被残留的旧
 *    session 抢回去。
 *  - `resolve_model_list()` —— custom endpoint 激活时**跳过内置模型表**，
 *    模型全部来自远端 `{base}/models`。
 *  - `EndpointsConfig::from_config_value()` —— config.toml 的 `[endpoints]`
 *    会**覆盖**环境变量。所以 scaffold 千万别往 config 里写 `models_base_url`，
 *    否则这里注入的环境变量静默失效。
 *
 * 2026-08-08 真机探针（grok 1.0.0，隔离 GROK_HOME）：`You are using
 * XAI_API_KEY.` + 26 个模型全部来自网关 + `models_cache.json` 的
 * `auth_method=api_key`/`origin=<网关>/models` + 真实推理返回正文。
 *
 * 选这条路而不是 `[model.*]` 配置块，是因为后者要求把 `api_key` 明文写进
 * 执行机的 config.toml，直接撞平台既有的「用户 key 不落盘」设计
 * （见 control-client.mjs 的 apikey 分支注释）。环境变量走已有的
 * bwrap `--args FD` 通道，argv / env 快照 / 磁盘上都没有它。
 */

import dnsPromises from 'node:dns/promises'
import net from 'node:net'

/**
 * ## 灰度：默认谁都不开，放开只能由人显式动手
 *
 * 川哥 2026-08-08 拍板：先只给 owner 灰度，**代码里不许有任何自动放开路径**
 * （没有「用满 N 天转正」，没有「成功 N 次自动扩大」）。
 *
 * 形状照抄 `incident-watcher.mjs` 的 `resolveIncidentGate`：三种模式显式返回，
 * **不用「空值 = 全量」那套**。这个能力让用户把自己的 agent 指向任意第三方
 * 网关——对话内容会走那家的链路和账单，配置漏了就全员放开的代价太大，
 * 方向必须反过来：任何配不明白的情况都收敛到「谁都不开」。
 */
export function resolveEndpointGate(env = process.env) {
  if (String(env.H_GROK_ENDPOINT_BINDING || '') === '0') {
    return { mode: 'none', uids: [], reason: 'disabled' }
  }
  const raw = String(env.H_GROK_ENDPOINT_BINDING_UIDS || '').trim()
  if (!raw) return { mode: 'none', uids: [], reason: 'no-allowlist' }
  if (raw === 'all') return { mode: 'all', uids: [], reason: 'all' }
  const uids = raw.split(',').map((s) => s.trim()).filter(Boolean)
  return uids.length ? { mode: 'list', uids, reason: 'allowlist' } : { mode: 'none', uids: [], reason: 'no-allowlist' }
}

/** 该 uid 现在能不能用端点绑定。gate 由调用方解析一次传入，便于测试与日志。 */
export function endpointBindingAllowed(gate, uid) {
  if (!gate || gate.mode === 'none') return false
  if (gate.mode === 'all') return true
  return gate.uids.includes(uid)
}

/**
 * 禁止访问的 IPv4 段（CIDR）。控制面在 aliyun-hk 上，用户填的 URL 由控制面
 * 主动 fetch —— 不挡就是把控制面变成用户的内网扫描器（SSRF）。
 * 云元数据地址 169.254.169.254 落在 link-local 段里，一并被挡。
 */
const BLOCKED_V4 = [
  ['0.0.0.0', 8], // 本机/未指定
  ['10.0.0.0', 8], // 私网
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // 回环
  ['169.254.0.0', 16], // link-local（含云元数据 169.254.169.254）
  ['172.16.0.0', 12], // 私网
  ['192.0.0.0', 24], // IETF 协议专用
  ['192.168.0.0', 16], // 私网
  ['198.18.0.0', 15], // benchmark
  ['224.0.0.0', 4], // 组播
  ['240.0.0.0', 4], // 保留（含 255.255.255.255）
]

function v4ToInt(ip) {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]
}

function isBlockedV4(ip) {
  const addr = v4ToInt(ip)
  if (addr == null) return true // 解析不出来就当危险
  return BLOCKED_V4.some(([net4, bits]) => {
    const base = v4ToInt(net4)
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
    return (addr & mask) >>> 0 === (base & mask) >>> 0
  })
}

/**
 * IPv6 文本 → 16 字节。**必须按字节判，不能按文本形状判**：
 * `new URL()` 会把 `[::ffff:127.0.0.1]` 规范化成 `[::ffff:7f00:1]`，
 * 于是任何点分十进制的正则都永远匹配不到——第一版就是这么漏的，
 * 被测试当场抓住（[[feedback_criteria_must_match_object_variant]]：
 * 判据要套的是**它实际拿到手的那个形态**，不是用户敲进去的那个）。
 */
function parseV6(raw) {
  const ip = raw.toLowerCase().split('%')[0] // 去掉 zone id
  const out = new Uint8Array(16)
  let text = ip
  // 结尾可能是点分十进制（::ffff:127.0.0.1 这种没被规范化的写法）
  let tailV4 = null
  const dotted = text.match(/(\d+\.\d+\.\d+\.\d+)$/)
  if (dotted) {
    const n = v4ToInt(dotted[1])
    if (n == null) return null
    tailV4 = [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
    text = text.slice(0, dotted.index) + '0:0'
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : null
  const groups = []
  for (const g of head) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    groups.push(parseInt(g, 16))
  }
  if (tail) {
    const rest = []
    for (const g of tail) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null
      rest.push(parseInt(g, 16))
    }
    // 末尾的点分十进制上面已被换成两个 16 位组（'0:0'），所以这里不用额外补偿
    const fill = 8 - groups.length - rest.length
    if (fill < 0) return null
    for (let i = 0; i < fill; i += 1) groups.push(0)
    groups.push(...rest)
  }
  if (groups.length !== 8) return null
  for (let i = 0; i < 8; i += 1) {
    out[i * 2] = (groups[i] >> 8) & 0xff
    out[i * 2 + 1] = groups[i] & 0xff
  }
  if (tailV4) out.set(tailV4, 12)
  return out
}

function isBlockedV6(raw) {
  const b = parseV6(raw)
  if (!b) return true // 解析不出来就当危险
  const zeroTop = b.slice(0, 10).every((x) => x === 0)
  // IPv4-mapped (::ffff:a.b.c.d) 与 IPv4-compatible (::a.b.c.d)：
  // 真正的目标是内嵌的那个 v4，必须按 v4 规则判
  if (zeroTop && ((b[10] === 0xff && b[11] === 0xff) || (b[10] === 0 && b[11] === 0))) {
    const embedded = `${b[12]}.${b[13]}.${b[14]}.${b[15]}`
    if (embedded === '0.0.0.0') return true // ::
    if (b[10] === 0 && b[11] === 0 && b[15] === 1 && b[12] === 0 && b[13] === 0 && b[14] === 0) return true // ::1
    return isBlockedV4(embedded)
  }
  // NAT64 64:ff9b::/96 —— 同样内嵌 v4
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b.slice(4, 12).every((x) => x === 0)) {
    return isBlockedV4(`${b[12]}.${b[13]}.${b[14]}.${b[15]}`)
  }
  if ((b[0] & 0xfe) === 0xfc) return true // fc00::/7 ULA
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true // fe80::/10 link-local
  if (b[0] === 0xff) return true // ff00::/8 组播
  return false
}

/** 一个字面 IP 能不能连。非 IP 返回 null（调用方去做 DNS 解析）。 */
export function ipIsBlocked(ip) {
  const kind = net.isIP(ip)
  if (kind === 4) return isBlockedV4(ip)
  if (kind === 6) return isBlockedV6(ip)
  return null
}

/**
 * 校验用户填的端点地址。
 *
 * ⚠️ **残余风险如实说明**：这里是「解析时校验」，挡不住 DNS rebinding
 * （校验后、fetch 前把域名改指内网）。Node 的 fetch 不给按 IP 钉连接的口子，
 * 要彻底堵得自己下沉到 undici dispatcher。当前形态下攻击者能拿到的是
 * 「控制面对内网发一次 GET /models 且响应不回显给他」——验活失败只回
 * 一句固定错误，不带上游响应体（下面 discoverEndpointModels 遵守这条）。
 * 判定为可接受，但**别在这个函数上加回显**，那会把它变成真的 SSRF 读取原语。
 *
 * @returns {Promise<{ok:true,url:string}|{ok:false,error:string}>}
 */
export async function validateEndpointUrl(raw, { resolver = dnsPromises } = {}) {
  const text = String(raw || '').trim()
  if (!text) return { ok: false, error: '请填写接口地址' }
  if (text.length > 300) return { ok: false, error: '接口地址过长' }
  let u
  try {
    u = new URL(text)
  } catch {
    return { ok: false, error: '接口地址格式不对，需要形如 https://api.example.com/v1' }
  }
  if (u.protocol !== 'https:') {
    return { ok: false, error: '只接受 https 地址（明文 http 会让你的 key 在链路上裸奔）' }
  }
  if (u.username || u.password) {
    return { ok: false, error: '地址里不要带用户名密码，key 请填在下面那一栏' }
  }
  if (u.search || u.hash) {
    return { ok: false, error: '接口地址不要带 ? 或 # 参数' }
  }
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const literal = ipIsBlocked(host)
  if (literal === true) return { ok: false, error: '这个地址指向内网或保留网段，不能用' }
  if (literal === null) {
    // 域名：解析出的**每一个**地址都必须是公网。只查第一个的话，
    // 一个同时返回公网 A 和内网 A 的域名就能绕过去。
    let addrs
    try {
      addrs = await resolver.lookup(host, { all: true })
    } catch {
      return { ok: false, error: '这个域名解析不出来，检查一下有没有写错' }
    }
    if (!addrs?.length) return { ok: false, error: '这个域名解析不出来，检查一下有没有写错' }
    for (const a of addrs) {
      if (ipIsBlocked(a.address) !== false) {
        return { ok: false, error: '这个地址指向内网或保留网段，不能用' }
      }
    }
  }
  // 统一去掉结尾斜杠：拼 `{base}/models` 时不出现双斜杠
  const normalized = (u.origin + u.pathname).replace(/\/+$/, '')
  return { ok: true, url: normalized }
}

/** 网关返回的模型 id 允许的形状（要进沙箱命令行，收紧到可见 ASCII 子集）。 */
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/:]{0,79}$/

/**
 * 拉这个端点的模型列表。**一石二鸟**：401/403 当场说明 key 不对（且不花
 * 推理配额），200 时顺带拿到真实可用的模型。
 *
 * 川哥 2026-08-08 定：接入范围是「任意 OpenAI 兼容网关」，所以这里
 * **不做 grok 前缀过滤**——实测某网关 26 个模型里只有 7 个叫 grok-*，
 * 按老过滤器会丢掉 19 个（gpt-5.x 全没）。只做形状与条数的边界收敛。
 *
 * 不回显上游响应体（见 validateEndpointUrl 的残余风险说明）。
 */
export async function discoverEndpointModels(baseUrl, key, { timeoutMs = 12000, fetchImpl = fetch } = {}) {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetchImpl(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: ctl.signal,
      // 跟随重定向 = 前面那套 IP 校验白做（302 到 127.0.0.1 就绕过去了）
      redirect: 'error',
    })
    if (res.status === 401 || res.status === 403) {
      return { ok: false, kind: 'unauthorized', error: `网关返回 ${res.status}：key 无效或没有权限` }
    }
    if (!res.ok) return { ok: false, kind: 'http', error: `网关的 /models 返回 ${res.status}` }
    let body
    try {
      body = await res.json()
    } catch {
      return { ok: false, kind: 'shape', error: '这个地址返回的不是 JSON，确认一下是不是 OpenAI 兼容接口' }
    }
    const models = (Array.isArray(body?.data) ? body.data : [])
      .filter((m) => m && typeof m.id === 'string' && MODEL_ID_RE.test(m.id))
      .map((m) => ({ id: m.id, created: Number(m.created) || 0 }))
      .sort((a, b) => b.created - a.created)
      .slice(0, 100)
    if (!models.length) {
      return { ok: false, kind: 'empty', error: '这个地址没返回任何模型，确认一下是不是 OpenAI 兼容接口' }
    }
    return { ok: true, models }
  } catch (err) {
    const msg = String(err?.name === 'AbortError' ? '连接超时' : err?.message || err).slice(0, 60)
    return { ok: false, kind: 'network', error: `连不上这个地址（${msg}）` }
  } finally {
    clearTimeout(t)
  }
}

/**
 * 自定义端点下的模型**必须由用户显式选**，没有「自动·最新」。
 *
 * 真机实测（2026-08-08）：不指定时 grok 自己把默认定成了 `gpt-image-2`
 * ——一个图像模型。它按网关返回的顺序取第一个，没有任何语义判断。
 * 对话助手落到图像模型上，用户看到的是「它答非所问」而不是报错。
 *
 * 所以这里对「选的模型不在列表里」一律返回 null（让上层报错/要求重选），
 * **绝不像 device 模式那样兜底到 grok-4.5**——那个名字在自定义网关的池子里
 * 多半根本不存在。
 */
/**
 * 上下文窗口（v1.50.1）。
 *
 * 为什么要用户自己填：网关的 `/models` 只返回 `{id, created, object, owned_by}`，
 * **不带窗口大小**，平台无从得知。而 grok 在自定义端点模式下会跳过内置模型表
 * （`resolve_model_list`：custom endpoint 时不加载 default_model_entries），
 * 于是拿不到真值就落到兜底常量 `DEFAULT_CONTEXT_WINDOW = 256_000`
 * （`remote/client.rs:702`）。grok-4.5 实际支持 500k —— 差的这一半不会报错，
 * 只会让自动压缩提前一半触发，是**静默的损失**。
 *
 * 空 = 不写覆盖、用 grok 的兜底（合法选择，不是错误）。填了就必须是个像样的数，
 * **非法值明确拒绝，不静默改成默认** —— 用户填了 `5000000000` 却按 256k 跑，
 * 比直接告诉他填错了糟得多。
 */
export const CONTEXT_WINDOW_MIN = 1000
export const CONTEXT_WINDOW_MAX = 2_000_000

export function normalizeContextWindow(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { ok: true, value: 0 } // 0 = 不设置，用引擎兜底
  }
  const text = String(raw).trim()
  if (!/^\d+$/.test(text)) {
    return { ok: false, error: '上下文窗口要填纯数字（token 数），比如 500000' }
  }
  const n = Number(text)
  if (!Number.isSafeInteger(n) || n < CONTEXT_WINDOW_MIN || n > CONTEXT_WINDOW_MAX) {
    return {
      ok: false,
      error: `上下文窗口要在 ${CONTEXT_WINDOW_MIN} 到 ${CONTEXT_WINDOW_MAX} 之间（留空则用引擎默认）`,
    }
  }
  return { ok: true, value: n }
}

export function resolveEndpointModel(picked, models) {
  const list = (models || []).map((m) => (typeof m === 'string' ? m : m?.id)).filter(Boolean)
  const want = String(picked || '').trim()
  if (!want) return null
  return list.includes(want) ? want : null
}

/**
 * v1.64.0 · 模型列表刷新的差异判定。
 *
 * **为什么要有「刷新」这个动作**：`discoverEndpointModels` 原本只在绑定那一刻
 * 调一次，之后永不更新。网关新上了模型（2026-08-13 CPA 上 grok-4.6），已绑定
 * 的用户列表里根本不会出现它 —— 唯一的拿法是「重新绑定」，而那要求用户
 * **重新粘一次 key**（key 加密进 vault 后不回显，等于逼他去翻原始凭据）。
 * 一次目录更新让所有人重填密钥，这个代价和它要解决的问题完全不成比例。
 *
 * **刷新与重新绑定是两个语义，别合并**：
 * - 绑定 = 换网关 → 旧选择必然作废，清空逼重选（见 `/api/subscribe-endpoint`）
 * - 刷新 = 同一网关拿新目录 → 选择**原地保留**
 *
 * 合并的后果很具体：用户点一下「刷新」，正跑得好好的模型被清成空值，
 * 下一条消息直接报「没选模型」。
 *
 * **已选模型在新目录里消失时不静默清空**：清了用户只看到「还没选模型」，
 * 分不清是自己没选过、还是被网关下架了。返回 `dropped` 让上层明说
 * 「你选的 X 已经不在这个网关了」——能给信息就别只拦动作。
 *
 * @param {Array} before 刷新前的列表（{id} 或 string 混排都吃）
 * @param {Array} after  刷新后的列表
 * @param {string} picked 当前已选模型（空 = 没选过）
 */
export function diffModelIds(before, after, picked) {
  const norm = (list) => (list || []).map((m) => (typeof m === 'string' ? m : m?.id)).filter(Boolean)
  const b = norm(before)
  const a = norm(after)
  const bs = new Set(b)
  const as = new Set(a)
  const want = String(picked || '').trim()
  return {
    added: a.filter((id) => !bs.has(id)),
    removed: b.filter((id) => !as.has(id)),
    // 空 picked 不算 dropped —— 「没选过」和「选的被下架」是两回事，
    // 混成一个信号就没法给用户说清到底发生了什么。
    dropped: Boolean(want) && !as.has(want),
    total: a.length,
  }
}

/**
 * v1.62.0 · 订阅 ⇄ 自定义接口 一键切换的判定。
 *
 * 语义拍板（川哥 2026-08-12）：切换**只改 `mode` 指针**，两边的凭据与端点配置
 * （baseUrl / models / contextWindow / 已选模型）一律原地保留——「切回订阅」
 * 不再等于「解绑重填」。凭据是否真的在，以 vault 合并读为准，不信 subState
 * 的展示字段（bound 两种绑定都会写 true，分不出是谁的）。
 */
export function resolveChannelSwitch({ target, creds, subState }) {
  if (target === 'endpoint') {
    if (!creds?.xaiEndpoint?.api_key || !creds?.xaiEndpoint?.base_url) {
      return { ok: false, error: '还没有保存过自定义接口，请先在「自定义接口地址」里绑定' }
    }
    if (!((subState?.models || []).length)) {
      return { ok: false, error: '自定义接口的模型列表为空，请重新绑定一次' }
    }
    return { ok: true, fields: { mode: 'endpoint' } }
  }
  if (target === 'subscription') {
    if (!creds?.xai) {
      return { ok: false, error: '还没有绑定 grok 订阅，请先在订阅绑定里完成授权' }
    }
    return { ok: true, fields: { mode: '' } }
  }
  return { ok: false, error: '不认识的切换目标' }
}
