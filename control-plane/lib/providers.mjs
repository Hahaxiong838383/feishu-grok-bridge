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
    ompModel: 'zhipu-coding-plan/glm-4.7',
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
    ompModel: 'minimax-code-cn/MiniMax-M2.1',
  },
}

/** 引擎值白名单 = provider id 集合（engine 与订阅一一对应，兜底 grok）。 */
export const ENGINES = Object.keys(PROVIDERS)

export function sanitizeEngine(v) {
  return ENGINES.includes(v) ? v : 'grok'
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
