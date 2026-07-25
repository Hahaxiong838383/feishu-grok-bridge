/**
 * 命令探针单测。核心不变式：
 *   **跟随气泡的每一条文案，都必须被识别成命令** ——
 *   气泡点击后飞书以用户身份发出该文本，认不出来就静默降级成普通任务丢给 agent。
 *
 * 跑：node --test test/command-probe.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { matchCommand, stripWrapChars } from '../lib/command-probe.mjs'
import { COMMANDS, FOLLOW_UP_CONTENTS } from '../lib/feishu-card.mjs'
import { resolveRole } from '../lib/role-identity.mjs'

/** 新会话不走 matchCommand，落在 role-identity 的 isNewTopic 上。 */
function isNewTopic(text) {
  return resolveRole({ text, sticky: null, roleEnabled: false })?.isNewTopic === true
}

test('气泡文案三条全部有落点（命门）', () => {
  assert.equal(FOLLOW_UP_CONTENTS.length, 3, '平台上限 3 个气泡')
  const unmatched = FOLLOW_UP_CONTENTS.filter(
    (c) => !matchCommand(c) && !isNewTopic(c),
  )
  assert.deepEqual(unmatched, [], `这些气泡文案没有任何命令落点：${unmatched}`)
})

test('气泡文案与 COMMANDS.say 同源，且各自路由正确', () => {
  assert.deepEqual(FOLLOW_UP_CONTENTS, COMMANDS.map((c) => c.say))
  assert.equal(matchCommand('配置'), 'config')
  assert.equal(matchCommand('我的记忆'), 'memory')
  assert.equal(isNewTopic('新会话'), true)
  // 新会话不能被 config/memory 抢走
  assert.equal(matchCommand('新会话'), '')
})

test('包裹符号一律剥掉（2026-07-25 真机翻车用例）', () => {
  const wrapped = ['「菜单」', '`菜单`', '“菜单”', '【菜单】', '(菜单)', '《菜单》']
  for (const w of wrapped) {
    assert.equal(matchCommand(w), 'menu', `未识别：${w}`)
  }
  assert.equal(matchCommand('「配置」'), 'config')
  assert.equal(matchCommand('「我的记忆」'), 'memory')
  assert.equal(stripWrapChars('  「 菜单 」 '), '菜单')
})

test('尾随语气标点容忍', () => {
  for (const s of ['菜单！', '配置。', '我的记忆~', 'menu!!']) {
    assert.notEqual(matchCommand(s), '', `未识别：${s}`)
  }
})

test('负样本：正常提问绝不能被当成命令', () => {
  const negatives = [
    '帮我配置一下 nginx',
    '我的记忆里有什么关于 K8s 的',
    '菜单栏怎么做',
    '把这段配置改成 TLS',
    '记忆系统的架构是怎样的',
    '新会话功能怎么实现的',
    '',
    '   ',
  ]
  for (const n of negatives) {
    assert.equal(matchCommand(n), '', `误命中：${n}`)
  }
})

test('负样本：长文本不会被误判', () => {
  assert.equal(matchCommand('配置 '.repeat(50)), '')
})
