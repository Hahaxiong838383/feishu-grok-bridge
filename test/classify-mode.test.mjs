/**
 * classifyMode 寒暄词表测试（2026-07-27「哈喽」事故后加）。
 *
 * 锁两头：
 *  ① 常见寒暄必须 short——落 full 会走会话 resume，脏会话能把一句「哈喽」
 *     拖到 2 分钟转后台（真机实锤）。
 *  ② 2 字动作词绝不能因「短」误入 short——「继续」「重启」压成 24 轮更伤
 *    （这是当初「宁可误进 full」的设计初衷，词表放宽不动这条底线）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyMode } from '../lib/grok-session.mjs'

test('寒暄 → short（含 2026-07-27 翻车原样「哈喽」）', () => {
  for (const s of ['哈喽', '哈啰', '嗨', '嘿', '你好', '你好呀', '在吗', '早上好', '晚安', 'hello', 'hi', 'hey', '谢谢', '收到', 'ok', '哈哈哈', '哈喽！']) {
    assert.equal(classifyMode(s).mode, 'short', `寒暄「${s}」必须 short`)
  }
})

test('动作词/任务 → full（短不等于寒暄）', () => {
  for (const s of ['继续', '重启', '开干', '部署', '修复一下', '跑个长任务：sleep 350 秒', '1+1']) {
    assert.equal(classifyMode(s).mode, 'full', `「${s}」必须 full`)
  }
  assert.equal(classifyMode('x'.repeat(100)).mode, 'full', '长文本必 full')
  assert.equal(classifyMode('你好', { hasMedia: true }).mode, 'full', '带附件必 full')
})
