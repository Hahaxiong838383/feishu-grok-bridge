// 守门自身的守门（2026-08-01）。
//
// `npm test` 是一份**显式文件清单**，不是目录扫描。新建的测试文件不会自动进去。
// 这天我新建了两个测试文件、跑 `npm test` 看到「全过」就以为守住了——实际那两个
// 文件压根没被执行；只有因为顺手核对了「总数应该涨 14 而只涨了 1」才发现。
//
// 顺带查出仓库里已经积了 19 个从没进过守门的测试文件（含 feishu-permission、
// auth-signal 这类核心面）。它们当时全是绿的，也就是说：**没人知道它们绿了多久，
// 或者曾经红过多久。**
//
// 一份「通过」的守门报告，如果不包含你刚写的那条断言，它报的就不是你的代码。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** 极简 glob：只需支持 `*`，够覆盖 package.json 里的写法。 */
function globMatch(pattern, value) {
  const re = new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`)
  return re.test(value)
}

function expandTestScript(scripts) {
  const seen = new Set()
  const stack = ['test']
  let blob = ''
  while (stack.length) {
    const key = stack.pop()
    if (seen.has(key) || !scripts[key]) continue
    seen.add(key)
    blob += ` ${scripts[key]}`
    for (const m of scripts[key].matchAll(/npm run ([a-zA-Z0-9:_-]+)/g)) stack.push(m[1])
  }
  return blob
}

test('test/ 下每个测试文件都必须被 npm test 覆盖', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const blob = expandTestScript(pkg.scripts || {})
  const tokens = blob.match(/(?:test|control-plane\/test)\/[A-Za-z0-9._*-]+\.mjs/g) || []
  const files = fs
    .readdirSync(path.join(ROOT, 'test'))
    .filter((f) => f.endsWith('.test.mjs'))
    .sort()

  const missing = files.filter((f) => !tokens.some((t) => globMatch(t, `test/${f}`)))
  assert.deepEqual(
    missing,
    [],
    `这些测试文件不在 npm test 里，跑再多次「全过」也不包含它们：\n  ${missing.join('\n  ')}\n` +
      '把它们加进 package.json 的 test 脚本（或某个被 test 引用的子脚本）。',
  )
})

test('本文件自己也在覆盖范围内——否则这道守门形同虚设', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const blob = expandTestScript(pkg.scripts || {})
  const tokens = blob.match(/(?:test|control-plane\/test)\/[A-Za-z0-9._*-]+\.mjs/g) || []
  assert.ok(
    tokens.some((t) => globMatch(t, 'test/test-coverage-guard.test.mjs')),
    '守门测试没进 npm test = 谁都不会发现清单又漏了',
  )
})
