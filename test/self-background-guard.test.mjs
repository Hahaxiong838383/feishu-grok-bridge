import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSelfBackgroundCorrection,
  detectSelfBackgroundEscape,
  runWithSelfBackgroundGuard,
} from '../lib/self-background-guard.mjs'

test('截图原句：nohup + pid + 仍在运行必须判定为提前逃逸', () => {
  const out = detectSelfBackgroundEscape({
    prompt: '跑个长任务：sleep 140 秒后输出 done-F51',
    reply: '长任务已启动。使用nohup background运行，pid=184，sleep进程确认运行中，完成后追加done-F51。',
  })
  assert.equal(out.escaped, true)
})

test('已启动 + 完成后写结果也必须命中', () => {
  assert.equal(
    detectSelfBackgroundEscape({
      prompt: '执行数据导出任务',
      reply: '任务已启动，nohup，pid=184，完成后写结果。',
    }).escaped,
    true,
  )
})

test('shell ampersand 自行脱离也必须命中', () => {
  assert.equal(
    detectSelfBackgroundEscape({
      prompt: '执行一次导出并返回最终文件',
      reply: '已启动 `node export.mjs &`，任务正在运行，完成后会生成文件。',
    }).escaped,
    true,
  )
})

test('真实最终结果不误判', () => {
  assert.equal(
    detectSelfBackgroundEscape({
      prompt: '运行检查并给最终结果',
      reply: '任务已完成。此前的 nohup 进程已退出，最终输出为 done-F51。',
    }).escaped,
    false,
  )
})

test('用户明确要求常驻服务或指定 nohup 时放行', () => {
  for (const prompt of ['用 systemd 启动常驻服务', '使用 nohup 启动 worker']) {
    assert.equal(
      detectSelfBackgroundEscape({
        prompt,
        reply: '服务已启动，pid=42，正在运行。',
      }).escaped,
      false,
      prompt,
    )
  }
})

test('讨论后台日志不触发执行纠偏', () => {
  assert.equal(
    detectSelfBackgroundEscape({
      prompt: '解释这段日志：任务已启动，nohup，pid=184，完成后写结果',
      reply: '这表示 nohup 进程仍在运行，完成后会写结果。',
    }).escaped,
    false,
  )
})

test('首次逃逸后用同一执行函数纠偏并返回真实最终结果', async () => {
  const prompts = []
  const replies = [
    '任务已启动，nohup，pid=184，完成后写结果。',
    '任务已完成，最终输出 done-F51。',
  ]
  const out = await runWithSelfBackgroundGuard({
    prompt: 'sleep 140 秒后输出 done-F51',
    execute: async (prompt) => {
      prompts.push(prompt)
      return replies.shift()
    },
  })
  assert.match(out, /最终输出 done-F51/)
  assert.equal(prompts.length, 2)
  assert.match(prompts[1], /禁止执行器自行转后台/)
  assert.match(prompts[1], /原始任务/)
  assert.match(prompts[1], /pid=184/)
})

test('超过纠偏次数必须失败，不能把假完成结果交付', async () => {
  let calls = 0
  await assert.rejects(
    runWithSelfBackgroundGuard({
      prompt: '执行长任务',
      execute: async () => {
        calls += 1
        return '任务已启动，后台运行中，pid=184，完成后再看。'
      },
      maxCorrections: 2,
    }),
    (err) => err.code === 'SELF_BACKGROUND_ESCAPE_EXHAUSTED',
  )
  assert.equal(calls, 3)
})

test('纠偏提示要求接管同一任务，避免重复副作用', () => {
  const prompt = buildSelfBackgroundCorrection('执行一次迁移', 1, '已启动，pid=42，运行中')
  assert.match(prompt, /禁止再启动第二份/)
  assert.match(prompt, /前台等待或轮询同一份任务/)
  assert.match(prompt, /执行一次迁移/)
  assert.match(prompt, /pid=42/)
})

test('未来提醒使用 sleep/nohup 必须纠偏为平台提醒工具', () => {
  const detected = detectSelfBackgroundEscape({
    prompt: '今晚八点提醒我检查合同',
    reply: '已经用 nohup 启动脚本，sleep 到 20:00 后提醒你。',
  })
  assert.equal(detected.escaped, true)
  assert.equal(detected.reason, 'reminder_shell_timer')
  const correction = buildSelfBackgroundCorrection('今晚八点提醒我检查合同', 1, '已启动', detected.reason)
  assert.match(correction, /H_SCHEDULE_CLI/)
  assert.match(correction, /recipient=self/)
  assert.match(correction, /平台已授权的收件人/)
})

test('未来提醒没有 once 回执不得声称已设置；有回执才放行', () => {
  assert.equal(detectSelfBackgroundEscape({
    prompt: '明早九点提醒我开会',
    reply: '已设置定时提醒，明早九点会通知你。',
  }).reason, 'reminder_without_platform_receipt')
  assert.equal(detectSelfBackgroundEscape({
    prompt: '明早九点提醒我开会',
    reply: '已创建提醒，提醒编号 once-11111111-2222-4333-8444-555555555555，状态 pending。',
  }).escaped, false)
})

test('用户点名 nohup 或第三方提醒也不能绕过持久化提醒门', () => {
  const explicit = detectSelfBackgroundEscape({
    prompt: '用 nohup 今晚八点提醒我检查合同',
    reply: 'nohup 已启动，sleep 到晚上八点。',
  })
  assert.equal(explicit.reason, 'reminder_shell_timer')
  const thirdParty = detectSelfBackgroundEscape({
    prompt: '今晚八点提醒 Alex 检查 NDA',
    reply: '已设置定时提醒，晚上八点会通知 Alex。',
  })
  assert.equal(thirdParty.reason, 'reminder_without_platform_receipt')
})
