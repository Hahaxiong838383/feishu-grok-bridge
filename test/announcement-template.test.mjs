// P1 第二步：带参数的公告文案模板。
//
// H-0029 立下的规矩是「机器绝不从 commit message 生成文案」。事故通报和新手引导
// 需要参数（中断多久、第几步），但**不能因此退回自由文本**——否则一条异常消息、
// 一段用户输入都可能被拼进推给全平台的卡片里。
// 所以这批断言的重心是：**参数是受限类型，不是字符串**。
import test from 'node:test'
import assert from 'node:assert/strict'
import { validateTemplate, renderTemplate } from '../control-plane/lib/announcement-template.mjs'

const base = () => ({
  templateId: 'incident-recovered',
  title: '服务已恢复',
  purpose: '{{siteLabel}} 在 {{startedAt}} 出现约 {{durationText}} 的中断，现已恢复。',
  expectedEffect: '期间发出的任务可能没有响应，请重新发一次。',
  params: {
    siteLabel: { type: 'enum', values: ['主站点', '备用站点'] },
    startedAt: { type: 'timestamp' },
    durationText: { type: 'duration' },
  },
})
const good = () => ({ siteLabel: '主站点', startedAt: '2026-08-07T01:45:00.000Z', durationText: 213_000 })

test('文件名与 templateId 必须一致——防「复制上一份改了内容忘改名」', () => {
  assert.doesNotThrow(() => validateTemplate(base(), 'incident-recovered'))
  assert.throws(() => validateTemplate(base(), 'something-else'), /templateId/)
})

test('slot 与 params 必须双向匹配，缺一即抛', () => {
  const missingDecl = base()
  missingDecl.purpose += ' {{undeclared}}'
  assert.throws(() => validateTemplate(missingDecl, 'incident-recovered'), /undeclared/)

  const unusedDecl = base()
  unusedDecl.params.neverUsed = { type: 'integer' }
  assert.throws(() => validateTemplate(unusedDecl, 'incident-recovered'), /neverUsed/)
})

test('❗参数只能是受限类型，自由文本一律拒绝——这是本模块存在的理由', () => {
  for (const bad of [{ type: 'text' }, { type: 'string' }, { type: 'raw' }, { type: '' }, {}]) {
    const t = base()
    t.params.siteLabel = bad
    assert.throws(() => validateTemplate(t, 'incident-recovered'), /type/,
      `参数类型 ${JSON.stringify(bad)} 竟然被放行`)
  }
})

test('enum 只接受声明过的值；没声明 values 的 enum 是坏模板', () => {
  const t = validateTemplate(base(), 'incident-recovered')
  assert.throws(() => renderTemplate(t, { ...good(), siteLabel: '第三站点' }), /siteLabel/)
  const noValues = base()
  noValues.params.siteLabel = { type: 'enum' }
  assert.throws(() => validateTemplate(noValues, 'incident-recovered'), /values/)
})

test('timestamp 固定按 Asia/Shanghai 渲染并带出时区，绝不吐裸 ISO', () => {
  const t = validateTemplate(base(), 'incident-recovered')
  const out = renderTemplate(t, good())
  // 2026-08-07T01:45:00Z = 北京时间 09:45
  assert.match(out.purpose, /2026-08-07 09:45/)
  assert.ok(!out.purpose.includes('T01:45'), '裸 ISO 泄进了给人看的文案')
})

test('duration 渲染成人话，且极端值不产生怪字符串', () => {
  const t = validateTemplate(base(), 'incident-recovered')
  assert.match(renderTemplate(t, good()).purpose, /3 分 33 秒/)
  assert.match(renderTemplate(t, { ...good(), durationText: 45_000 }).purpose, /45 秒/)
  assert.match(renderTemplate(t, { ...good(), durationText: 3_600_000 }).purpose, /1 小时/)
  assert.throws(() => renderTemplate(t, { ...good(), durationText: -1 }), /durationText/)
  assert.throws(() => renderTemplate(t, { ...good(), durationText: 'abc' }), /durationText/)
})

test('多传了模板不认识的参数要抛——那是调用方和模板漂移的信号', () => {
  const t = validateTemplate(base(), 'incident-recovered')
  assert.throws(() => renderTemplate(t, { ...good(), leftover: 1 }), /leftover/)
})

test('少传参数要抛，绝不渲染出半截文案', () => {
  const t = validateTemplate(base(), 'incident-recovered')
  const { durationText, ...partial } = good()
  assert.throws(() => renderTemplate(t, partial), /durationText/)
})

test('渲染结果里不许残留 {{ ——渲染后再验一次，别让占位符推给用户', () => {
  const t = validateTemplate(base(), 'incident-recovered')
  const out = renderTemplate(t, good())
  for (const v of Object.values(out)) {
    if (typeof v === 'string') assert.ok(!v.includes('{{'), `残留占位符: ${v}`)
  }
})

test('模板正文不得内联敏感链接形状——与清单同一条禁令', () => {
  const t = base()
  t.actionUrl = 'https://example.invalid/share/base/form/shrX'
  assert.throws(() => validateTemplate(t, 'incident-recovered'), /share\/base\/form/)
})

test('渲染产出的是可直接发布的载荷形状，announcementId 与 audience 由调用方给', () => {
  const t = validateTemplate(base(), 'incident-recovered')
  const out = renderTemplate(t, good(), { announcementId: 'incident-mini-1786000000', audience: { uids: ['u-a'] } })
  assert.equal(out.announcementId, 'incident-mini-1786000000')
  assert.deepEqual(out.audience, { uids: ['u-a'] })
  assert.equal(out.title, '服务已恢复')
  assert.ok(out.purpose && out.expectedEffect)
  // 身份与受众是触发器的事，模板只管文案——所以模板里不许自带这两样
  const sneaky = base()
  sneaky.audience = {}
  assert.throws(() => validateTemplate(sneaky, 'incident-recovered'), /audience/)
})

test('非法 announcementId 直接拒绝，别把脏值带进控制面', () => {
  const t = validateTemplate(base(), 'incident-recovered')
  for (const id of ['', '../escape', 'a', 'x'.repeat(80), 'has space']) {
    assert.throws(() => renderTemplate(t, good(), { announcementId: id, audience: {} }), /announcementId/,
      `非法 id 「${id}」被放行`)
  }
})

test('integer 参数带范围校验', () => {
  const t = validateTemplate({
    templateId: 'onboarding-step',
    title: '新手引导',
    purpose: '第 {{step}} 步，共 {{total}} 步。',
    expectedEffect: '完成后会自动进入下一步。',
    params: { step: { type: 'integer', min: 1, max: 20 }, total: { type: 'integer', min: 1, max: 20 } },
  }, 'onboarding-step')
  assert.match(renderTemplate(t, { step: 2, total: 5 }).purpose, /第 2 步，共 5 步/)
  assert.throws(() => renderTemplate(t, { step: 0, total: 5 }), /step/)
  assert.throws(() => renderTemplate(t, { step: 1.5, total: 5 }), /step/)
  assert.throws(() => renderTemplate(t, { step: 99, total: 5 }), /step/)
})
