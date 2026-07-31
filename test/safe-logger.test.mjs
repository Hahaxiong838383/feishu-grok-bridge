import test from 'node:test'
import assert from 'node:assert/strict'
import { safeFormat, redactText, createSafeLarkLogger, installSafeProcessHandlers } from '../lib/safe-logger.mjs'

// 真实事故形态：飞书 SDK 的 AxiosError，config.data 里是 app_id + app_secret
function fakeAxiosError() {
  const err = new Error('connect EHOSTUNREACH 10.9.1.57:10808')
  err.name = 'AxiosError'
  err.code = 'EHOSTUNREACH'
  err.isAxiosError = true
  err.config = {
    method: 'post',
    url: 'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal',
    data: '{"app_id":"cli_a94b50903cbadccf","app_secret":"Sojfoi4A5mIeGOmC5M7ctvI8uOuRVAKU"}',
    headers: { Authorization: 'Bearer t-verysecrettokenvaluehere123456' },
  }
  err.request = { _events: {}, socket: {} }
  return err
}

const LEAKY = ['Sojfoi4A5mIeGOmC5M7ctvI8uOuRVAKU', 'app_secret', 'verysecrettokenvaluehere']

test('① AxiosError 只留安全字段，凭据一个字都不出现', () => {
  const out = safeFormat(fakeAxiosError())
  for (const bad of LEAKY) {
    assert.ok(!out.includes(bad), `泄漏了 ${bad}：${out}`)
  }
  // 该保留的诊断信息要在
  assert.ok(out.includes('EHOSTUNREACH'), '错误码丢了，排障就没法做了')
  assert.ok(out.includes('tenant_access_token'), 'URL 路径丢了')
  assert.ok(!out.includes('_events'), 'request 内部结构不该进日志')
})

test('② 键名含 secret/token 的字段整体打码', () => {
  const out = safeFormat({ appId: 'cli_x', app_secret: 'AAAA', accessToken: 'BBBB', ok: true })
  assert.ok(out.includes('appId=cli_x'))
  assert.ok(out.includes('app_secret=<已脱敏>'))
  assert.ok(out.includes('accessToken=<已脱敏>'))
  assert.ok(!out.includes('AAAA') && !out.includes('BBBB'))
})

test('③ 值本身像凭据时，即使键名无辜也打码', () => {
  assert.ok(!redactText('key is sk-abcdefghijklmnopqrstuvwxyz01').includes('sk-abcdef'))
  assert.ok(!redactText('Authorization: Bearer t-abcdefghijklmnopqrstuvwxyz01').includes('t-abcdef'))
  // 飞书 app_secret 形态：28+ 位无分隔随机串
  assert.ok(!redactText('secret Sojfoi4A5mIeGOmC5M7ctvI8uOuRVAKU here').includes('Sojfoi4A5mIeGOmC5M7ctvI8uOuRVAKU'))
})

test('④ 嵌套 cause 也要脱敏（axios 把底层错误挂在 cause 上）', () => {
  const inner = new Error('connect EHOSTUNREACH')
  inner.code = 'EHOSTUNREACH'
  inner.config = { data: '{"app_secret":"Sojfoi4A5mIeGOmC5M7ctvI8uOuRVAKU"}' }
  const outer = new Error('wrapped')
  outer.cause = inner
  const out = safeFormat(outer)
  assert.ok(!out.includes('Sojfoi4A5mIeGOmC5M7ctvI8uOuRVAKU'), `cause 里泄漏了：${out}`)
  assert.ok(out.includes('EHOSTUNREACH'))
})

test('⑤ SDK logger 五个方法齐全，且不把凭据交给下游 log', () => {
  const seen = []
  const lg = createSafeLarkLogger((...a) => seen.push(a.join(' ')))
  for (const m of ['error', 'warn', 'info', 'debug', 'trace']) {
    assert.equal(typeof lg[m], 'function', `缺少 ${m}`)
  }
  lg.error(fakeAxiosError())
  const joined = seen.join('\n')
  for (const bad of LEAKY) assert.ok(!joined.includes(bad), `泄漏了 ${bad}`)
  assert.ok(joined.includes('[lark-sdk error]'))
})

test('⑥ 下游 log 抛错也不能把主流程带崩', () => {
  const lg = createSafeLarkLogger(() => { throw new Error('日志后端挂了') })
  assert.doesNotThrow(() => lg.error(fakeAxiosError()))
})

test('⑦ 保留崩溃语义：未捕获拒绝仍要 exit(1)，不能悄悄变成带病运行', () => {
  const codes = []
  const logs = []
  const before = process.listenerCount('unhandledRejection')
  installSafeProcessHandlers({ log: (...a) => logs.push(a.join(' ')), exit: (c) => codes.push(c) })
  const handler = process.listeners('unhandledRejection').at(-1)
  handler(fakeAxiosError())
  assert.deepEqual(codes, [1], '必须 exit(1)——加了监听器会抑制 Node 默认崩溃')
  assert.ok(!logs.join('').includes('Sojfoi4A5mIeGOmC5M7ctvI8uOuRVAKU'))
  // 清理，别影响同进程其它测试
  process.removeListener('unhandledRejection', handler)
  const uh = process.listeners('uncaughtException').at(-1)
  process.removeListener('uncaughtException', uh)
  assert.equal(process.listenerCount('unhandledRejection'), before)
})

test('⑧ 循环引用/超大对象不能把格式化卡死', () => {
  const a = { name: 'a' }
  a.self = a
  a.big = Array.from({ length: 500 }, (_, i) => i)
  const out = safeFormat(a)
  assert.ok(out.length < 4000, `输出过大: ${out.length}`)
  assert.ok(out.includes('name=a'))
})
