/**
 * v1.13.2 · 显示名来源判定。
 *
 * 真机踩到的：用户接入一个**已有** Bot（名叫「AI 专家」），管理台把它当成了用户
 * 姓名。根因是 onProvision 用 Bot 名兜底、注释说「目录查到真名后覆盖」，但那个
 * 覆盖从没实现——backfill 的 needName 判定是 `!name || name === uid`，在
 * name="AI 专家" 时恒为 false，于是**永远不会再补**。
 *
 * 用户自己新建 Bot 时飞书按用户名命名，Bot 名恰好等于人名，所以这个洞在
 * v1.13.1 开放「接入已有应用」之前一直看不出来。
 *
 * 跑：node --test test/identity-name.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'

/** 与 server.mjs backfillDisplayNames / html.mjs nameIsReal 同源，改一处要改三处。 */
const nameIsReal = (u) => u.nameSource === 'directory' || Boolean(u.realName)
const needName = (u) => !u.name || u.name === u.uid || !nameIsReal(u)

test('Bot 名兜底必须被判成「还需要补」', () => {
  // 真机那条记录
  assert.equal(needName({ uid: 'u-aca292be3f', name: 'AI 专家', nameSource: 'bot' }), true)
  // 旧记录没有 nameSource 字段，也要当成待补（不能假设存量是对的）
  assert.equal(needName({ uid: 'u-x', name: '某个机器人' }), true)
})

test('目录查到的真名不再重复补', () => {
  assert.equal(needName({ uid: 'u-x', name: '陈川Rayman', nameSource: 'directory' }), false)
})

test('空名 / 名字等于账号 ID 仍然要补', () => {
  assert.equal(needName({ uid: 'u-x', name: '', nameSource: 'directory' }), true)
  assert.equal(needName({ uid: 'u-x', name: 'u-x', nameSource: 'directory' }), true)
})

test('旧判定在这个场景下是瞎的（回归对照，别改回去）', () => {
  const oldNeedName = (u) => !u.name || u.name === u.uid
  assert.equal(
    oldNeedName({ uid: 'u-aca292be3f', name: 'AI 专家' }),
    false,
    '旧判定本就该漏——这条断言在这里是提醒：别把 nameSource 那个条件删了',
  )
})

test('存量记录只有 realName、没有 nameSource，不能被当成待补', () => {
  // 真机那条：执行面目录 Bot 通过 /internal/identity 写回真名时只写了 realName。
  // 漏判会把已经正确的名字重新标成「机器人名」，比原 bug 更难看。
  const legacy = { uid: 'u-aca292be3f', name: '陈川Rayman', realName: '陈川Rayman' }
  assert.equal(nameIsReal(legacy), true)
  assert.equal(needName(legacy), false)
})

test('目录回填有约十几分钟延迟，中间态必须能被识别出来', () => {
  // 开通那一刻的样子：名字是 Bot 名，没有任何真名证据 → UI 该打「待识别」
  const justProvisioned = { uid: 'u-new', name: 'AI 专家', nameSource: 'bot' }
  assert.equal(nameIsReal(justProvisioned), false, '中间态没被识别出来，管理员会以为这就是用户姓名')
})
