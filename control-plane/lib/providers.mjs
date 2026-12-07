/**
 * h-control · 订阅 provider 注册表（Phase B，单一真源）。
 *
 * 每接一家新订阅只改这里 + 执行面 runner 表，其余（绑定 UI / 验活 / vault /
 * creds 下发 / 引擎白名单）全部按本表驱动。
 *
 * 两种 authType：
 *  - device：OAuth device flow（xai / kimi，实现在 oauth.mjs + flows.mjs）。
 *    有 refresh token，token-manager keep-warm，refresh 永不出控制面。
 *  - apikey：用户从厂商控制台复制 key 粘贴进来（omp 源码实证：国产订阅
 *    几乎全是这形态——智谱/MiniMax/Qwen/阿里都是）。无 refresh、无轮换，
 *    控制面只做一次验活 + AES 入 vault。
 *
 * envVar / ompModel 是执行面契约：omp runner 经 bwrap `--args FD` 把
 * `<envVar>=<key>` 注入沙箱（与 grok XAI_API_KEY 同款安全路径，argv 上
 * 永不出现），并以 `--model <ompModel>` 调用。值全部来自 2026-07-26 spike
 * 实测（omp 17.1.3；沙箱内假 key 打真端点，智谱/MiniMax 均返各自的 401）。
 */

export const PROVIDERS = {
  xai: {
    id: 'xai',
    label: 'xAI SuperGrok',
    authType: 'device',
    desc: 'grok 引擎使用',
  },
  kimi: {
    id: 'kimi',
    label: 'Kimi Code',
    authType: 'device',
    desc: 'kimi 引擎使用 · 国内直连',
  },
  zhipu: {
    id: 'zhipu',
    label: '智谱 GLM Coding Plan',
    authType: 'apikey',
    desc: 'GLM 引擎使用 · 国内直连',
    // 「去哪拿 key」——智谱 Coding Plan 个人中心（omp zhipu.ts 同源）
    keyUrl: 'https://bigmodel.cn/coding-plan/personal/overview',
    validateBaseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
    validateModel: 'glm-4.7',
    envVar: 'ZHIPU_API_KEY',
    // v1.19.0 起模型动态发现（GET /models），这两个字段是"跑得起来"的兜底
    ompProvider: 'zhipu-coding-plan',
    fallbackModel: 'glm-4.7',
  },
  minimax: {
    id: 'minimax',
    label: 'MiniMax Coding Plan',
    authType: 'apikey',
    desc: 'MiniMax 引擎使用 · 国内直连',
    // 国内平台订阅页（2026-07-26 curl 实测 200；omp 源码里只有国际版 URL）
    keyUrl: 'https://platform.minimaxi.com/subscribe/coding-plan',
    validateBaseUrl: 'https://api.minimaxi.com/v1',
    validateModel: 'MiniMax-M2.1',
    envVar: 'MINIMAX_CODE_CN_API_KEY',
    ompProvider: 'minimax-code-cn',
    fallbackModel: 'MiniMax-M2.1',
    // omp 17.1.3 对 MiniMax 内联 <think> 的流式剥离在 M3 长回复上会吞掉
    // 正文开头（2026-07-26 生产 session 实锤，上游 stream-markup-healing 缺陷）。
    // 完整回复优先于最新：M3 不当默认，用户下拉仍可手选（知情选择）。
    // 复查条件：omp 升级后跑一条长回复看开头齐不齐，齐了就删这行。
    knownBadDefaults: ['MiniMax-M3'],
  },
}

/**
 * v1.19.0 · 动态模型发现（川哥拍板：钉死旧模型不可接受——M3 都出了还在跑
 * M2.1。apikey 型订阅一律动态读厂商模型列表，默认用最新）。
 *
 * `GET <validateBaseUrl>/models` 一石二鸟：**它本身就是验活**（401/403=key
 * 坏，且不花推理配额），200 时顺带拿到该订阅实际可用的模型（比 omp catalog
 * 更真——列表来自厂商按订阅返回）。实测：MiniMax 返回标准 OpenAI 格式
 * `{data:[{id,created}]}`，M3 在列；智谱同端点 401 探通（格式同源假设，
 * 解析失败自动退回 chat/completions 验活 + fallbackModel）。
 *
 * 返回按 created 降序（最新在前）。执行面还会与 omp catalog 求交集——
 * 厂商刚发布、omp 尚未收录的模型 omp 会拒跑（实测报"找不到该模型"）。
 */
export async function discoverModels(provider, key, { timeoutMs = 8000 } = {}) {
  const p = PROVIDERS[provider]
  if (!p || p.authType !== 'apikey') return { ok: false, kind: 'bad_provider' }
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(`${p.validateBaseUrl}/models`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: ctl.signal,
    })
    if (res.status === 401 || res.status === 403) {
      return { ok: false, kind: 'unauthorized', error: `厂商返回 ${res.status}：key 无效或已过期` }
    }
    if (!res.ok) return { ok: false, kind: 'http', error: `models 端点返回 ${res.status}` }
    const body = await res.json()
    const models = (Array.isArray(body?.data) ? body.data : [])
      .filter((m) => m && typeof m.id === 'string' && m.id.length <= 80)
      .map((m) => ({ id: m.id, created: Number(m.created) || 0 }))
      .sort((a, b) => b.created - a.created)
    if (!models.length) return { ok: false, kind: 'empty', error: 'models 列表为空' }
    return { ok: true, models }
  } catch (err) {
    return { ok: false, kind: 'network', error: String(err.message || err).slice(0, 80) }
  } finally {
    clearTimeout(t)
  }
}

/** 引擎值白名单 = provider id 集合（engine 与订阅一一对应，兜底 grok）。 */
export const ENGINES = Object.keys(PROVIDERS)

export function sanitizeEngine(v) {
  return v === 'antigravity' || ENGINES.includes(v) ? v : 'grok'
}

export function apikeyProviders() {
  return Object.values(PROVIDERS).filter((p) => p.authType === 'apikey')
}

/** store.upsert 里需要按对象 merge 的 provider 状态键。 */
export const PROVIDER_KEYS = ENGINES

/**
 * apikey 验活：对厂商 OpenAI 兼容端点发一次 max_tokens=1 的最小调用
 * （omp 官方 login 流同款手法）。花用户极小配额换「绑错 key 当场知道」。
 * 网络故障与鉴权失败要区分开——前者不能断言 key 是坏的。
 */
export async function validateProviderKey(provider, key, { timeoutMs = 15000 } = {}) {
  const p = PROVIDERS[provider]
  if (!p || p.authType !== 'apikey') return { ok: false, kind: 'bad_provider', error: '不支持的 provider' }
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(`${p.validateBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: p.validateModel,
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 1,
        stream: false,
      }),
      signal: ctl.signal,
    })
    if (res.ok) return { ok: true }
    const body = await res.text().catch(() => '')
    // 401/403 = key 不对；其余（429/5xx/模型下线）不能断言 key 坏，放行入库
    // 并把实情告诉用户——「验活没过但可能是厂商侧问题」比拒收更诚实。
    if (res.status === 401 || res.status === 403) {
      return { ok: false, kind: 'unauthorized', error: `厂商返回 ${res.status}：key 无效或已过期` }
    }
    return { ok: true, warn: `验活未确认（厂商返回 ${res.status} ${body.slice(0, 80)}），key 已保存` }
  } catch (err) {
    return { ok: true, warn: `验活网络异常（${String(err.message || err).slice(0, 60)}），key 已保存未验证` }
  } finally {
    clearTimeout(t)
  }
}
