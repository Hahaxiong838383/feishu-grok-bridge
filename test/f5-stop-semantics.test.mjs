/**
 * F5-2 停止语义 child 级化测试。
 *
 * 雷区背景：转后台后用户对**新**前台任务发「停」——老实现的 close 判定读
 * key 级 stopRequested，后台任务 close 时会被误标 stopped、结果整个丢掉。
 * 锁三件事：
 *  ① stop(key) 给被杀 child 打 child 级 hStopRequested 标记；
 *  ② detachChildren 移交后，stop/isBusy 都不再涉及后台 child；
 *  ③ 移交 child 的 close 不重复扣新任务的 running 计数。
 * 另锁「停 #句柄」解析（role-identity）与「进度」命令词（command-probe）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createSessionRuntime } from '../lib/session-runtime.mjs'
import { parseRoleDirectives } from '../lib/role-identity.mjs'
import { matchCommand, PROGRESS_RE } from '../lib/command-probe.mjs'

function fakeChild() {
  const c = new EventEmitter()
  c.killed = []
  c.kill = (sig) => c.killed.push(sig)
  return c
}

test('stop 打 child 级标记；detach 后的 child 不被停、不算 busy', () => {
  const rt = createSessionRuntime()
  const key = 'sk-1'
  const bgChild = fakeChild()
  rt.registerChild(key, bgChild)
  assert.equal(rt.isBusy(key), true)

  // 转后台：移交
  const moved = rt.detachChildren(key)
  assert.deepEqual(moved, [bgChild])
  assert.equal(rt.isBusy(key), false, '移交后会话不再算忙——新消息不用排队')

  // 新前台任务进来
  const fgChild = fakeChild()
  rt.registerChild(key, fgChild)

  // 用户「停」新任务
  const killed = rt.stop(key)
  assert.equal(killed, true)
  assert.equal(fgChild.hStopRequested, true, '前台 child 要有 child 级标记')
  assert.deepEqual(fgChild.killed, ['SIGTERM'])
  assert.equal(bgChild.hStopRequested, undefined, '后台 child 绝不能被标记')
  assert.equal(bgChild.killed.length, 0, '后台 child 绝不能被杀——penguin 纪律')

  // 计数：后台 child close 不得再扣（否则新任务 running 被多扣一次）
  fgChild.emit('close')
  const d1 = rt.depth(key)
  bgChild.emit('close')
  const d2 = rt.depth(key)
  assert.deepEqual(d2, d1, '移交 child 的 close 不许再动会话计数')
})

test('「停 #ab12」解析成句柄停止；裸「停」语义不变；非法句柄当任务', () => {
  const h = parseRoleDirectives('停 #ab12')
  assert.equal(h.isStop, true)
  assert.equal(h.stopHandle, 'ab12')
  const h2 = parseRoleDirectives('停 AB12')
  assert.equal(h2.stopHandle, 'ab12', '大小写与省略 # 都要认')
  const bare = parseRoleDirectives('停')
  assert.equal(bare.isStop, true)
  assert.equal(bare.stopHandle, undefined)
  const notHandle = parseRoleDirectives('停 掉那个服务')
  assert.equal(notHandle.isStop, false, '带自然语言尾串的不是停止命令，按任务处理')
})

test('包裹符号不挡指令（2026-07-27 真机：照剧本粘贴带「」整句被当任务）', () => {
  const h = parseRoleDirectives('「停 #7076」')
  assert.equal(h.isStop, true, '「停 #7076」必须认——真机翻车原样')
  assert.equal(h.stopHandle, '7076')
  assert.equal(parseRoleDirectives('“停”').isStop, true)
  assert.equal(parseRoleDirectives('『新话题』').isNewTopic, true)
  assert.equal(parseRoleDirectives('「帮助」').isHelp, true)
  // 全角＃（中文输入法直出）
  assert.equal(parseRoleDirectives('停 ＃7076').stopHandle, '7076')
  // 引擎自造的 36 位 UUID（2026-07-27 真机：grok 教用户停它自己的 task id，
  // 用户照发被当任务排队）——停止类消息绝不入队，是不是平台句柄 bridge 分流
  const uuid = parseRoleDirectives('停 019fa26f-a0eb-73e3-96cc-19f4ca3f3663')
  assert.equal(uuid.isStop, true, 'UUID 形态也必须进停止分支，不许排队')
  assert.equal(uuid.stopHandle, '019fa26f-a0eb-73e3-96cc-19f4ca3f3663')
  // 正文里带书名号的正常任务不受影响
  const task = parseRoleDirectives('帮我把「停机公告」写一份')
  assert.equal(task.isStop, false)
  assert.match(task.body, /停机公告/, '任务正文的引号内容一个字不能动')
})

test('「进度」命令词命中；普通提问不误伤', () => {
  for (const s of ['进度', '任务进度', '后台任务', '/tasks', '查进度']) {
    assert.equal(matchCommand(s), 'progress', s)
  }
  for (const s of ['进度报告写一份', '帮我查一下项目进度安排', '后台任务是怎么实现的']) {
    assert.notEqual(matchCommand(s), 'progress', `误伤：${s}`)
  }
  assert.ok(PROGRESS_RE instanceof RegExp)
})
