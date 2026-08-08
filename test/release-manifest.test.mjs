import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MANIFEST_DIR,
  manifestFileName,
  toPublishPayload,
  validateManifest,
} from '../control-plane/lib/release-manifest.mjs'

const VERSION = '2026-08-07.1'

function entry(overrides = {}) {
  return {
    announcementId: 'release-20260807-example',
    title: '示例',
    purpose: '示例用途',
    expectedEffect: '示例效果',
    audience: {},
    ...overrides,
  }
}
function manifest(entries, contractVersion = VERSION) {
  return { contractVersion, announcements: entries }
}

test('清单目录名与文件名由契约版本推出，且挡住路径穿越', () => {
  assert.equal(MANIFEST_DIR, 'release-announcements')
  assert.equal(manifestFileName(VERSION), '2026-08-07.1.json')
  // 版本号来自 healthz，属于外部输入：不校验就能读到仓库外的任意文件
  for (const bad of ['../../etc/passwd', 'a/b', '', '.', './x', 'x'.repeat(70)]) {
    assert.throws(() => manifestFileName(bad), /invalid contract version/, `应拒绝：${bad}`)
  }
})

test('文件名与内容里的版本号必须一致', () => {
  // 防的是复制上一版清单、改了文件名却忘了改内容——旧公告会被挂到新版本重发
  assert.throws(
    () => validateManifest(manifest([entry()], '2026-08-06.1'), VERSION),
    /does not match/,
  )
  assert.throws(() => validateManifest({ announcements: [entry()] }, VERSION), /does not match/)
  assert.equal(validateManifest(manifest([entry()]), VERSION).length, 1)
})

test('受众必须显式声明，缺字段不等于全量', () => {
  const noAudience = entry()
  delete noAudience.audience
  assert.throws(() => validateManifest(manifest([noAudience]), VERSION), /audience must be declared/)
  // 显式写空对象 = 全量，这是允许的；区别在于它是白纸黑字而不是默认值
  assert.doesNotThrow(() => validateManifest(manifest([entry({ audience: {} })]), VERSION))
  assert.throws(() => validateManifest(manifest([entry({ audience: [] })]), VERSION), /audience must be declared/)
})

test('清单里禁止出现反馈表单形状的字面地址', () => {
  // 清单进 git，而表单地址明令不得入库
  assert.throws(
    () => validateManifest(manifest([entry({ actionUrl: 'https://x.feishu.cn/share/base/form/abc' })]), VERSION),
    /actionUrlEnv instead/,
  )
  // 普通公开地址可以字面写
  assert.doesNotThrow(
    () => validateManifest(manifest([entry({ actionUrl: 'https://example.com/changelog' })]), VERSION),
  )
})

test('actionUrl 与 actionUrlEnv 互斥，且 env 名要合法', () => {
  assert.throws(
    () => validateManifest(manifest([entry({ actionUrl: 'https://a.example', actionUrlEnv: 'H_X_URL' })]), VERSION),
    /mutually exclusive/,
  )
  assert.throws(
    () => validateManifest(manifest([entry({ actionUrlEnv: 'lower_case' })]), VERSION),
    /not a valid env var name/,
  )
})

test('必填文案缺一不可，id 形状与重复都要拦', () => {
  for (const key of ['title', 'purpose', 'expectedEffect']) {
    const bad = entry()
    bad[key] = '   '
    assert.throws(() => validateManifest(manifest([bad]), VERSION), new RegExp(`${key} is required`))
  }
  assert.throws(() => validateManifest(manifest([entry({ announcementId: 'ab' })]), VERSION), /announcementId is invalid/)
  assert.throws(() => validateManifest(manifest([entry(), entry()]), VERSION), /duplicated in manifest/)
})

test('空清单与超量清单都拒绝——空文件不该被当成"发个空的"', () => {
  assert.throws(() => validateManifest(manifest([]), VERSION), /non-empty array/)
  assert.throws(() => validateManifest({ contractVersion: VERSION }, VERSION), /non-empty array/)
  const many = Array.from({ length: 21 }, (_, i) => entry({ announcementId: `release-20260807-e${i}` }))
  assert.throws(() => validateManifest(manifest(many), VERSION), /exceeds 20/)
})

test('actionUrlEnv 解析为空时抛错，不静默发一张没按钮的卡', () => {
  const item = entry({ actionText: '去看看', actionUrlEnv: 'H_DEMO_URL' })
  assert.throws(() => toPublishPayload(item, VERSION, {}), /is declared but empty/)
  assert.throws(() => toPublishPayload(item, VERSION, { H_DEMO_URL: '   ' }), /is declared but empty/)

  const payload = toPublishPayload(item, VERSION, { H_DEMO_URL: 'https://ok.example/x' })
  assert.equal(payload.actionUrl, 'https://ok.example/x')
  assert.equal(payload.actionText, '去看看')
  assert.equal(payload.behaviorContractVersion, VERSION)
  // 环境变量的值绝不能出现在清单里，只在发布这一刻才注入
  assert.equal(Object.hasOwn(item, 'actionUrl'), false)
})

test('没有任何地址时不带 actionText——控制面会丢弃它，别造出一颗死按钮', () => {
  const payload = toPublishPayload(entry({ actionText: '去看看' }), VERSION, {})
  assert.equal(Object.hasOwn(payload, 'actionUrl'), false)
  assert.equal(Object.hasOwn(payload, 'actionText'), false)
})

test('载荷字段集合固定——多塞字段会被控制面拒绝或静默丢弃', () => {
  const payload = toPublishPayload(entry({ actionUrl: 'https://ok.example/x', actionText: '看' }), VERSION, {})
  // 断整个键集合，而不是"该有的都在"：只查在场会漏掉"多带了 actionUrlEnv 进去"
  assert.deepEqual(
    Object.keys(payload).sort(),
    ['actionText', 'actionUrl', 'announcementId', 'audience', 'behaviorContractVersion', 'expectedEffect', 'purpose', 'title'],
  )
})
