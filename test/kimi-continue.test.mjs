/**
 * F5.3 · kimi 超时自动续跑测试（2026-07-28）。
 *
 * 背景（尉鸿轩三连超时 900s/722s/720s）：kimi 单轮墙钟 12 分钟封顶（token
 * 15min），此前超时=任务全盘失败。本组测试锁续跑循环的五件事：
 *  ① 超时 → session_index 对撞拿到唯一新 session → `--session <id>` 接力，
 *     第二轮成功后回复带「（已自动续跑 N 轮）」角标
 *  ② index 新增不止一条（并发任务无法归属）→ 不用 --session，退化为
 *     「原任务+partial 片段」重拼 prompt（宁可丢上下文不串会话）
 *  ③ 轮次耗尽 → 半成品当降级答复 resolve（不再是失败红卡）+「发继续」提示
 *  ④ 用户停止（child.hStopRequested）→ 不续跑，原样 reject
 *  ⑤ onChildSpawn 每轮新 child 都回调（bridge 靠它把续跑轮挂进后台句柄）
 *
 * 跑：node --test test/kimi-continue.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// 预算压到毫秒级（numEnv 每次调用现读，import 前后都行，保险起见先设）
process.env.GROK_TIMEOUT_MIN_MS = '120'
process.env.GROK_TIMEOUT_MAX_MS = '150'
process.env.GROK_TIMEOUT_MS = '130'

const { createKimiRunner, readNewKimiSessionId, kimiSessionIndexSize, capKimiTimeout } =
  await import('../lib/kimi-runner.mjs')
const { KIMI_CONTINUE_ROUNDS, KIMI_MAX_RUN_MS } = await import('../lib/kimi-model.mjs')

function fakeChild() {
  const c = new EventEmitter()
  c.stdout = new EventEmitter()
  c.stderr = new EventEmitter()
  c.kills = []
  c.kill = (sig) => c.kills.push(sig)
  return c
}

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kimi-cont-'))
  await fs.mkdir(path.join(root, 'workspace'), { recursive: true })
  const kimiHome = path.join(root, '.kimi-code')
  await fs.mkdir(kimiHome, { recursive: true })
  const sandbox = {
    uid: 'u-test',
    engine: 'kimi',
    home: '/home/agent',
    grokBin: '/opt/kimi/kimi', // 非 undefined 才被 buildBwrapArgs 当 spec
    kimiBin: '/opt/kimi/kimi',
    bwrapBin: '/usr/bin/bwrap',
    userRootHost: root,
    kimiHomeHost: kimiHome,
  }
  return { root, kimiHome, sandbox }
}

function harness(sandbox, plan) {
  // plan: 每轮一个函数 (child, args) => void，spawn 后异步执行
  const spawns = []
  const children = []
  const spawnImpl = (bin, args) => {
    const c = fakeChild()
    const round = spawns.length
    spawns.push({ bin, args })
    children.push(c)
    setImmediate(() => plan[round]?.(c, args))
    return c
  }
  const runner = createKimiRunner({ sandbox, spawnImpl, log: () => {} })
  return { runner, spawns, children }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

test('readNewKimiSessionId：恰好一条才归属；0/多条/坏行都返回 null', async () => {
  const { kimiHome } = await fixture()
  const idx = path.join(kimiHome, 'session_index.jsonl')
  assert.equal(await readNewKimiSessionId(kimiHome, 0), null, '无文件 → null')
  await fs.writeFile(idx, '{"sessionId":"s1","workDir":"/home/agent/workspace"}\n')
  assert.equal(await readNewKimiSessionId(kimiHome, 0), 's1', '唯一新增 → 命中')
  const size1 = await kimiSessionIndexSize(kimiHome)
  await fs.appendFile(idx, 'not-json\n{"sessionId":"s2"}\n{"sessionId":"s3"}\n')
  assert.equal(await readNewKimiSessionId(kimiHome, size1), null, '新增两条 → 无法归属')
  assert.equal(await readNewKimiSessionId(kimiHome, size1 + 9999), null, '越界容错')
})

test('capKimiTimeout / 续跑轮数默认值', () => {
  assert.equal(capKimiTimeout(45 * 60_000), KIMI_MAX_RUN_MS, '单轮永不超 12min')
  assert.equal(KIMI_CONTINUE_ROUNDS, 2, '默认再续 2 轮（总墙钟 ≤36min）')
})

test('①⑤ 超时 → --session 接力 → 第二轮成功带角标；onChildSpawn 每轮都回调', async () => {
  const { kimiHome, sandbox } = await fixture()
  const idx = path.join(kimiHome, 'session_index.jsonl')
  const seen = []
  const { runner, spawns } = harness(sandbox, [
    async (c) => {
      c.stdout.emit('data', Buffer.from('查到一半…'))
      // 模拟 kimi CLI 启动时登记 session（在超时前写入 index）
      await fs.writeFile(idx, '{"sessionId":"sess-abc1","workDir":"/home/agent/workspace"}\n')
      // 不 close —— 等 150ms 墙钟打死
    },
    async (c) => {
      await sleep(10)
      c.stdout.emit('data', Buffer.from('接着跑完了，结论如下。'))
      c.emit('close', 0)
    },
  ])
  const reply = await runner.run('分析一下这份长材料并给结论', {
    sessionKey: 'sk-1',
    onChildSpawn: (child) => seen.push(child),
  })
  assert.equal(spawns.length, 2, '应恰好续跑一轮')
  const a2 = spawns[1].args
  const si = a2.indexOf('--session')
  assert.ok(si > -1, '第二轮必须带 --session')
  assert.equal(a2[si + 1], 'sess-abc1', 'session id 必须来自 index 对撞')
  const p2 = a2[a2.indexOf('-p') + 1]
  assert.match(p2, /系统续跑/, '续跑指令要注入')
  assert.match(p2, /查到一半/, '有 session 也带片段保险')
  assert.ok(!p2.includes('【原任务】'), '有 session 时不重复塞原任务')
  assert.match(reply, /（已自动续跑 1 轮）$/, '角标必须在')
  assert.equal(seen.length, 2, '每轮 child 都要回调 onChildSpawn')
  assert.notEqual(seen[0], seen[1])
})

test('② index 无法归属 → prompt 兜底：无 --session，带原任务+片段', async () => {
  const { kimiHome, sandbox } = await fixture()
  const idx = path.join(kimiHome, 'session_index.jsonl')
  const { runner, spawns } = harness(sandbox, [
    async (c) => {
      c.stdout.emit('data', Buffer.from('部分产出 X'))
      // 两条新增（并发任务同 workDir）→ 归属不成立
      await fs.writeFile(
        idx,
        '{"sessionId":"sa","workDir":"/home/agent/workspace"}\n{"sessionId":"sb","workDir":"/home/agent/workspace"}\n',
      )
    },
    async (c) => {
      await sleep(10)
      c.stdout.emit('data', Buffer.from('兜底轮完成'))
      c.emit('close', 0)
    },
  ])
  const reply = await runner.run('整理这批资料', { sessionKey: 'sk-2' })
  const a2 = spawns[1].args
  assert.equal(a2.includes('--session'), false, '归属不成立绝不带 --session')
  const p2 = a2[a2.indexOf('-p') + 1]
  assert.match(p2, /【原任务】\n整理这批资料/, '兜底必须带回原任务')
  assert.match(p2, /部分产出 X/, '兜底必须带片段')
  assert.match(reply, /（已自动续跑 1 轮）$/)
})

test('③ 轮次耗尽 → 半成品降级答复 + 请发继续（不 reject）', async () => {
  const { sandbox } = await fixture()
  const timeoutRound = (c) => {
    c.stdout.emit('data', Buffer.from('越跑越深的半成品'))
    // 不 close，等墙钟
  }
  const { runner, spawns } = harness(sandbox, [timeoutRound, timeoutRound, timeoutRound])
  const reply = await runner.run('一个跑不完的任务', { sessionKey: 'sk-3' })
  assert.equal(spawns.length, 1 + KIMI_CONTINUE_ROUNDS, '首轮+续跑轮打满')
  assert.match(reply, /越跑越深的半成品/, '半成品必须交付')
  assert.match(reply, /发「继续」/, '接力棒要交回用户')
})

test('④ 用户停止 → 原样 reject，不续跑', async () => {
  const { sandbox } = await fixture()
  const { runner, spawns } = harness(sandbox, [
    async (c) => {
      await sleep(10)
      c.hStopRequested = true
      c.emit('close', null)
    },
  ])
  await assert.rejects(
    runner.run('随便什么任务', { sessionKey: 'sk-4' }),
    /stopped by user/,
  )
  await sleep(30)
  assert.equal(spawns.length, 1, '停止绝不触发续跑')
})

test('非超时错误（exit 非 0）→ 不续跑，reject 且带 partialOutput', async () => {
  const { sandbox } = await fixture()
  const { runner, spawns } = harness(sandbox, [
    async (c) => {
      await sleep(10)
      c.stdout.emit('data', Buffer.from('崩前输出'))
      c.stderr.emit('data', Buffer.from('boom'))
      c.emit('close', 3)
    },
  ])
  try {
    await runner.run('会崩的任务', { sessionKey: 'sk-5' })
    assert.fail('应当 reject')
  } catch (err) {
    assert.match(String(err.message), /kimi exit 3/)
    assert.equal(err.partialOutput, '崩前输出', '崩溃也要留半成品给失败卡')
  }
  await sleep(30)
  assert.equal(spawns.length, 1, '真错误不续跑')
})

test('session id 失效（CLI exit 1 Session not found）→ 立即 prompt 兜底，不占接力名额', async () => {
  const { kimiHome, sandbox } = await fixture()
  const idx = path.join(kimiHome, 'session_index.jsonl')
  const { runner, spawns } = harness(sandbox, [
    async (c) => {
      c.stdout.emit('data', Buffer.from('半成品 Y'))
      await fs.writeFile(idx, '{"sessionId":"sess-gone","workDir":"/home/agent/workspace"}\n')
      // 等墙钟打死 → 触发 --session 续跑
    },
    async (c) => {
      // 模拟探针实测行为：session 被清理，API 前退出
      await sleep(5)
      c.stderr.emit('data', Buffer.from('error: failed to run prompt: Session "sess-gone" not found.'))
      c.emit('close', 1)
    },
    async (c) => {
      await sleep(10)
      c.stdout.emit('data', Buffer.from('兜底接力完成'))
      c.emit('close', 0)
    },
  ])
  const reply = await runner.run('查资料任务', { sessionKey: 'sk-6' })
  assert.equal(spawns.length, 3, 'session 轮 + 兜底轮')
  assert.ok(spawns[1].args.includes('--session'), '第二轮试了 session')
  assert.equal(spawns[2].args.includes('--session'), false, '兜底轮必须无 --session')
  const p3 = spawns[2].args[spawns[2].args.indexOf('-p') + 1]
  assert.match(p3, /【原任务】\n查资料任务/, '兜底轮带回原任务')
  assert.match(reply, /（已自动续跑 1 轮）$/, 'session-miss 不占接力名额，角标仍是 1')
})

test('sid 持久化：resume 不写 index，第 2 轮必须复用同一 session id（不许退化兜底）', async () => {
  const { kimiHome, sandbox } = await fixture()
  const idx = path.join(kimiHome, 'session_index.jsonl')
  const { runner, spawns } = harness(sandbox, [
    async (c) => {
      c.stdout.emit('data', Buffer.from('R0'))
      // CLI 只在 create 时写 index（bundle 实证）——首轮写一条
      await fs.writeFile(idx, '{"sessionId":"sess-keep","workDir":"/home/agent/workspace"}\n')
    },
    async (c) => {
      // resume 轮：不写任何 index 条目，然后超时
      c.stdout.emit('data', Buffer.from('R1 更深的进展'))
    },
    async (c) => {
      await sleep(10)
      c.stdout.emit('data', Buffer.from('R2 终于收尾'))
      c.emit('close', 0)
    },
  ])
  const reply = await runner.run('超长任务', { sessionKey: 'sk-7' })
  const s1 = spawns[1].args
  const s2 = spawns[2].args
  assert.equal(s1[s1.indexOf('--session') + 1], 'sess-keep', '第 1 轮用对撞出的 sid')
  assert.equal(s2[s2.indexOf('--session') + 1], 'sess-keep', '第 2 轮必须复用同一 sid（resume 不写 index）')
  assert.match(reply, /（已自动续跑 2 轮）$/)
})

test('isStopped oracle：轮间隙任务被停（如「停止 #句柄」）→ 不再 spawn，按停止收场', async () => {
  const { kimiHome, sandbox } = await fixture()
  let stopped = false
  const { runner, spawns } = harness(sandbox, [
    async (c) => {
      c.stdout.emit('data', Buffer.from('半成品'))
      await fs.writeFile(
        path.join(kimiHome, 'session_index.jsonl'),
        '{"sessionId":"sx","workDir":"/home/agent/workspace"}\n',
      )
      // 超时打死前，用户按了停止（句柄级，isStopped 变 true）
      stopped = true
    },
  ])
  await assert.rejects(
    runner.run('会被停的任务', { sessionKey: 'sk-8', isStopped: () => stopped }),
    /stopped by user/,
  )
  await sleep(30)
  assert.equal(spawns.length, 1, '停止后绝不再 spawn 续跑轮')
})

test('裸「停」污染的键级旗标不误杀续跑轮（红线回归锁）', async () => {
  const { kimiHome, sandbox } = await fixture()
  // 模拟 sessionRuntime：键级 stopRequested 从第一轮之后被裸「停」置 true
  let keyFlag = false
  const fakeRuntime = {
    wasStopRequested: () => keyFlag,
    registerChild: () => {},
  }
  const { runner, spawns } = harness(sandbox, [
    async (c) => {
      c.stdout.emit('data', Buffer.from('后台任务半成品'))
      await fs.writeFile(
        path.join(kimiHome, 'session_index.jsonl'),
        '{"sessionId":"sy","workDir":"/home/agent/workspace"}\n',
      )
      keyFlag = true // 裸「停」/「/new」发生（针对前台，与本后台任务无关）
    },
    async (c) => {
      await sleep(10)
      c.stdout.emit('data', Buffer.from('不受裸停影响，跑完了'))
      c.emit('close', 0)
    },
  ])
  const reply = await runner.run('转过后台的任务', {
    sessionKey: 'sk-9',
    sessionRuntime: fakeRuntime,
    isStopped: () => false, // 任务级：句柄仍 running
  })
  assert.equal(spawns.length, 2, '键级旗标不许拦续跑轮')
  assert.match(reply, /跑完了[\s\S]*（已自动续跑 1 轮）$/)
})

test('授权墙不硬续：撞过 onUserActionRequired 的超时直接降级送达+等授权', async () => {
  const { sandbox } = await fixture()
  const { runner, spawns } = harness(sandbox, [
    async (c) => {
      // 引擎输出授权链接（interactive-wait 探测形态）后卡住等授权直到超时
      c.stdout.emit(
        'data',
        Buffer.from('请打开 https://open.feishu.cn/page/cli?user_code=AAAA-BBBB 完成授权'),
      )
    },
  ])
  let actionSeen = 0
  const reply = await runner.run('查通讯录', {
    sessionKey: 'sk-10',
    onUserActionRequired: () => {
      actionSeen += 1
    },
  })
  assert.equal(actionSeen, 1, '授权动作应被探测且只发一次')
  assert.equal(spawns.length, 1, '撞授权墙的超时绝不硬续（墙不会自己消失）')
  assert.match(reply, /完成授权后平台会自动续跑/, '要告诉用户闭环在哪')
})
