import { spawn } from 'node:child_process'

/**
 * 订阅账号活性探针：拿当前凭据打一次 `/v1/models`，问上游「这个账号现在还能用吗」。
 *
 * **为什么需要它**（2026-08-13 张雨琦实例，真机换来的）：
 * grok CLI 校验 `-m <model>` 是在**参数阶段**做的，模型不在池里就直接 exit 1，
 * 此时业务请求根本没发出去，错误文本里只有
 *   `Couldn't set model 'grok-4.6': Invalid params: "unknown model id"`
 * 没有任何 403 / 额度线索。而「池里没有这个模型」最常见的原因恰恰**不是**模型不存在，
 * 而是**账号被停**：额度耗尽 → `/v1/models` 返回 403 → CLI 拉不到远端池 → 退回
 * 内置池（只有 grok-4.5）→ 钉定的 grok-4.6 被判非法。
 *
 * 于是用户收到的是「模型不存在」，而真相是「你该充值了」——指错方向，且他自己
 * 永远查不出来。这个探针就是把那句真话补回去：exit 1 之后主动问一次上游，
 * 拿到真实 HTTP 码和 error code，交给 presentTaskFailure 去分类。
 *
 * **为什么用 curl 不用 fetch**：node 内置的 undici **不读代理环境变量**，而
 * api.x.ai 在 dev198 必须走本机 xray；项目又没装 undici 依赖（拿不到 ProxyAgent）。
 * curl 既继承 HTTPS_PROXY，又支持 `-K -` 从 stdin 读配置——**凭据不进 argv**，
 * 不会出现在 `ps` / 进程快照里（与 XAI_API_KEY 注入同一条安全路径）。
 */

/** 只取需要的字段，绝不把响应体整个塞进日志——里面可能带账号邮箱等身份信息。 */
function extractErrorCode(body) {
  const code = (String(body).match(/"code"\s*:\s*"([^"]{1,80})"/) || [])[1] || ''
  return code
}

/**
 * @param {object} opts
 * @param {string} opts.apiKey            订阅 access token（只进 stdin，不进 argv）
 * @param {string} [opts.baseUrl]         端点模式的 models base url；空 = 官方 api.x.ai
 * @param {number} [opts.timeoutMs=15000] 整体超时。探针跑在**任务已经失败**的路径上，
 *                                        再慢也只是延后一条错误卡片，但不能无限挂着
 * @param {Record<string,string>} [opts.env] 传给 curl 的环境（默认继承，含代理）
 * @returns {Promise<{httpCode:number|null, errorCode:string} | null>}
 *          null = 探针本身没跑成（curl 不在、超时、解析不出）——此时**保持原样**，
 *          绝不替上游编造结论
 */
export function probeXaiAccount({ apiKey, baseUrl = '', timeoutMs = 15000, env = process.env } = {}) {
  if (!apiKey) return Promise.resolve(null)
  const base = String(baseUrl || 'https://api.x.ai/v1').replace(/\/+$/, '')
  const url = `${base}/models`

  return new Promise((resolve) => {
    let child
    try {
      child = spawn('curl', ['-K', '-'], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch {
      resolve(null)
      return
    }
    let out = ''
    let done = false
    const finish = (v) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { child.kill('SIGKILL') } catch { /* 已退出 */ }
      resolve(v)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)

    child.stdout.on('data', (d) => { out += d })
    child.on('error', () => finish(null))
    child.on('close', () => {
      const m = out.match(/\|HTTP=(\d{3})\s*$/)
      if (!m) { finish(null); return }
      finish({ httpCode: Number(m[1]), errorCode: extractErrorCode(out) })
    })

    // curl 配置走 stdin：token 只在这条管道里存在，argv / ps / 日志都看不到它
    child.stdin.write(
      `url = "${url}"\n` +
        `header = "Authorization: Bearer ${apiKey}"\n` +
        'silent\nshow-error\n' +
        'max-time = 12\n' +
        'write-out = "|HTTP=%{http_code}"\n',
    )
    child.stdin.end()
  })
}

/**
 * 把探针结论转成**追加到错误消息尾部**的一行提示。
 *
 * 只在能明确定性时才追加，且追加的是**上游原话里的判据词**（httpCode + errorCode），
 * 让 presentTaskFailure 现有的 quota / auth 正则直接命中——不新造一套分类，
 * 也不在这里替它下结论（分类归分类器，探针只负责把证据补齐）。
 *
 * @returns {string} 空串 = 没有可靠结论，调用方应保持原始错误不变
 */
export function accountProbeHint(probe) {
  if (!probe || !probe.httpCode) return ''
  const { httpCode, errorCode } = probe
  if (httpCode === 200) return ''
  // 403 / 402：额度或订阅被停。errorCode 原样带上（如 personal-team-blocked:spending-limit），
  // 分类器认的就是这个词。
  if (httpCode === 403 || httpCode === 402) {
    return `[account-probe] 上游 ${httpCode}${errorCode ? ` ${errorCode}` : ' out of credits'}`
  }
  if (httpCode === 401) {
    return `[account-probe] 上游 401 unauthorized${errorCode ? ` ${errorCode}` : ''}`
  }
  return ''
}
