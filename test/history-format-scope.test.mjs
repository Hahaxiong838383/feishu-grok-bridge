/**
 * 历史注入的免责范围必须覆盖「格式与命令写法」（2026-07-30）。
 *
 * 为什么锁这条：铁律已进 AGENTS.md 托管块，干净会话（proactive 探针）里 Bot
 * 照做；但真实私聊注入了一整天的旧格式"成功先例"，近因压过托管块，Bot 继续
 * 沿用错写法。免责声明只框「身份自称」不够，必须同时框「格式/排版/命令写法」。
 *
 * 这是共享机制（对所有沙箱用户引擎生效），不是按 uid 的补丁。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const libDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib')

const RUNNERS = ['grok-runner.mjs', 'kimi-runner.mjs']

test('沙箱用户引擎的历史免责声明同时框定身份与格式写法', async () => {
  for (const file of RUNNERS) {
    const source = await fs.readFile(path.join(libDir, file), 'utf8')
    const idx = source.indexOf('近期对话上下文')
    assert.ok(idx > 0, `${file} 必须有历史注入声明`)
    // 取声明所在的那一段（到行尾），逐项断言框定内容
    const line = source.slice(idx, source.indexOf('\n', idx))
    assert.match(line, /身份自称/, `${file} 声明要框身份自称`)
    assert.match(line, /输出格式|排版/, `${file} 声明必须框输出格式/排版`)
    assert.match(line, /命令写法/, `${file} 声明必须框命令写法`)
    assert.match(line, /不作数/, `${file} 声明要明确"不作数"`)
    assert.match(line, /AGENTS\.md/, `${file} 声明要指回 AGENTS.md 为准`)
  }
})

test('免责声明只加在沙箱用户路径，owner 保持原样', async () => {
  const source = await fs.readFile(path.join(libDir, 'grok-runner.mjs'), 'utf8')
  // owner（无 sandbox）走短声明，不带这些强框定——owner 历史与角色文件本就一致
  assert.match(source, /const disclaimer = sandbox/)
  assert.match(source, /'【近期对话上下文（自动注入，可参考）】'/)
})

test('托管块里有多行文本传参铁律（与本框定配套）', async () => {
  const source = await fs.readFile(path.join(libDir, 'memory-routing.mjs'), 'utf8')
  assert.match(source, /给命令行传多行文本时/)
  assert.match(source, /先写文件/)
  assert.match(source, /\$\(cat 文件\)/)
})
