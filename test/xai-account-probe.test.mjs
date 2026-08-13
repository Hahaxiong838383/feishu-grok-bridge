import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { accountProbeHint, probeXaiAccount } from '../lib/xai-account-probe.mjs'
import { presentTaskFailure } from '../lib/task-failure.mjs'

/** 起一个本地假上游，返回指定状态码与响应体，并把收到的请求头记下来 */
async function withFakeUpstream(status, body, fn) {
  const seen = { auth: null, url: null }
  const server = http.createServer((req, res) => {
    seen.auth = req.headers.authorization || null
    seen.url = req.url
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(body)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    // env 只留 PATH：本机 HTTPS_PROXY 会让 curl 把 127.0.0.1 也丢给 xray，
    // 测试就变成在测代理而不是在测探针
    return await fn(`http://127.0.0.1:${port}/v1`, seen, { PATH: process.env.PATH })
  } finally {
    await new Promise((r) => server.close(r))
  }
}

test('探针拿得到上游的 403 与 error code，且凭据确实送达', async () => {
  await withFakeUpstream(
    403,
    JSON.stringify({ code: 'personal-team-blocked:spending-limit', error: 'You have run out of credits' }),
    async (baseUrl, seen, env) => {
      const probe = await probeXaiAccount({ apiKey: 'tok-abc123', baseUrl, env })
      assert.equal(probe.httpCode, 403)
      assert.equal(probe.errorCode, 'personal-team-blocked:spending-limit')
      // 凭据经 stdin 的 curl 配置送到，不经 argv
      assert.equal(seen.auth, 'Bearer tok-abc123')
      assert.equal(seen.url, '/v1/models')
    },
  )
})

test('账号正常时探针不给任何结论——否则会误伤真正的模型配置错误', async () => {
  await withFakeUpstream(200, JSON.stringify({ data: [{ id: 'grok-4.6' }] }), async (baseUrl, _seen, env) => {
    const probe = await probeXaiAccount({ apiKey: 'tok', baseUrl, env })
    assert.equal(probe.httpCode, 200)
    assert.equal(accountProbeHint(probe), '', '200 必须返回空 hint')
  })
})

test('探针跑不成时返回 null，调用方保持原始错误', async () => {
  // 指向一个必然连不上的端口，且给足以失败的短超时
  const probe = await probeXaiAccount({
    apiKey: 'tok',
    baseUrl: 'http://127.0.0.1:1/v1',
    timeoutMs: 8000,
    env: { PATH: process.env.PATH },
  })
  // curl 连不上会以非 200 退出且没有 write-out 匹配 → null；
  // 即便某些环境下拿到了状态码 0，hint 也必须是空
  assert.equal(accountProbeHint(probe), '')
})

test('无 apiKey 直接返回 null，不去打上游', async () => {
  assert.equal(await probeXaiAccount({ apiKey: '' }), null)
  assert.equal(accountProbeHint(null), '')
})

test('hint 只对能定性的状态码开口', () => {
  assert.match(accountProbeHint({ httpCode: 403, errorCode: 'personal-team-blocked:spending-limit' }), /spending-limit/)
  assert.match(accountProbeHint({ httpCode: 402, errorCode: '' }), /out of credits/)
  assert.match(accountProbeHint({ httpCode: 401, errorCode: '' }), /401/)
  // 5xx / 429 是上游自己的毛病，不能说成用户额度问题
  assert.equal(accountProbeHint({ httpCode: 500, errorCode: 'internal' }), '')
  assert.equal(accountProbeHint({ httpCode: 429, errorCode: 'rate_limit' }), '')
})

// ——— 链路：补进去的证据必须真能被分类器认出来 ———

test('unknown model id + 额度探针结论 → 用户看到额度卡片而不是模型报错', () => {
  const raw = `grok exit 1: Couldn't set model 'grok-4.6': Invalid params: "unknown model id". Run 'grok models' to see available models.`
  const hint = accountProbeHint({ httpCode: 403, errorCode: 'personal-team-blocked:spending-limit' })
  const out = presentTaskFailure(`${raw}\n${hint}`, '', { engine: 'grok' })
  assert.equal(out.kind, 'provider_quota')
  assert.match(out.body, /额度已用完/)
  assert.match(out.body, /充值或升级/)
  // 用户不该在额度卡片里看到「模型不存在」这种误导信息
  assert.doesNotMatch(out.body, /unknown model id|grok-4\.6/)
})

test('负向锚：没有探针结论时，unknown model id 不许被当成额度问题', () => {
  const raw = `grok exit 1: Couldn't set model 'grok-4.6': Invalid params: "unknown model id".`
  const out = presentTaskFailure(raw, '', { engine: 'grok' })
  assert.notEqual(out.kind, 'provider_quota', '额度分类只能由探针证据触发，不能由模型名触发')
})

test('负向锚：账号 401 走鉴权分类，不冒充额度', () => {
  const raw = `grok exit 1: Couldn't set model 'grok-4.6': Invalid params: "unknown model id".`
  const hint = accountProbeHint({ httpCode: 401, errorCode: '' })
  const out = presentTaskFailure(`${raw}\n${hint}`, '', { engine: 'grok' })
  assert.equal(out.kind, 'provider_auth')
})
