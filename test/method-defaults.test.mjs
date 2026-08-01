#!/usr/bin/env node
/**
 * v1.13.0 · 默认工作方法的两个落点。
 *
 * 为什么值得写死：
 *  1. **托管块要小，给用户自己的规则留地方**。
 *     ⚠️ 2026-07-26 校正：这条当初的依据是「AGENTS.md 有 10000 字符硬上限、
 *     超出静默截断」（grok README 原话）。但开源 harness 源码里**找不到这个
 *     截断**——AGENTS.md 收集路径上没有任何截断逻辑，反倒有一条回归测试断言
 *     正文不得被截断；全仓唯一的 10_000 常量是 git status 的上限。
 *     线上跑的二进制 rev 与开源仓不同，**没在真实二进制上实测过**，所以这个
 *     阈值保留、但降级为「自我约束的体积纪律」，不再当作平台硬约束引用。
 *     纪律本身仍然值：托管块每胖一点，用户规则在上下文里的占比就低一点。
 *  2. **托管块要幂等**：每轮跑 agent 都会调 ensureMemoryRouting，不幂等就是每次
 *     append 一份，几轮之后自己把自己撑爆。
 *  3. **「恢复默认」不能弄丢方法论**：h-method 必须在 MANAGED_MARKERS 里。
 *     虽然下次跑 agent 会自愈，但中间那个窗口没必要留。
 *
 * 跑：node test/method-defaults.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { ensureMemoryRouting } from '../lib/memory-routing.mjs'
import {
  DEFAULT_BEHAVIORAL_RULES,
  MANAGED_MARKERS,
  PROFILE_FILES,
  defaultContentFor,
  profileByKey,
} from '../lib/profile-files.mjs'

let passed = 0
function ok(name) {
  passed += 1
  console.log('  ✓', name)
}

// 自我约束的体积纪律阈值，不是平台硬约束（见文件头校正说明）
const AGENTS_BUDGET = 10_000
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-method-'))
const grokHomeHost = path.join(tmp, '.grok')
const spec = { uid: 'u-test', grokHomeHost }
// 端口给一个必然连不上的：上游探测失败不阻断（模块自己会退回中文块），
// 正是线上 ai-memory 没起来时的路径，顺手一起验了。
const opts = { port: 1, token: 'x', log: () => {} }

const read = () => fs.readFile(path.join(grokHomeHost, 'AGENTS.md'), 'utf8')

{
  const r = await ensureMemoryRouting(spec, opts)
  assert.equal(r.ok, true, `首次安装失败：${r.reason}`)
  const txt = await read()
  assert.ok(txt.includes('<!-- h-method:start -->'), '没装上 h-method 块')
  assert.ok(txt.includes('<!-- h-method:end -->'), 'h-method 块没闭合')
  assert.ok(txt.includes('默认工作方法'), 'h-method 块正文缺失')
  ok('首次跑 agent 就把默认工作方法装进 AGENTS.md')
}

{
  // 摘要必须自带那几条不可让渡的——skill 不保证每轮加载，这块是兜底
  const txt = await read()
  for (const needle of ['O1', 'O2', '回读', '编造', '验收标准']) {
    assert.ok(txt.includes(needle), `摘要里缺「${needle}」`)
  }
  // 并且要把 skill 从"按需触发"提成"默认"，否则正文永远不会被加载
  assert.ok(txt.includes('agent-method'), '摘要没指向完整版 skill')
  ok('摘要覆盖不可让渡项，并写死了指向 agent-method 的强制指针')
}

{
  // 记忆作用域块：检索必须是 scopes 双对象（main + _global）。
  // 2026-08-01 实锤：用户常驻偏好按 ai-memory 设计写进 _global（scope:"global"），
  // 而显式传 project 的查询不做 _global union——旧姿势（只查 main）写得进读不出，
  // 「界面看得见、bot 不记得」。这里锁死不得退回。与 omp-harness h-mem 块同一套话。
  const txt = await read()
  assert.ok(txt.includes('<!-- h-mem-scope:start -->'), '没装上 h-mem-scope 块')
  // 教法是「分两次查」：scopes 嵌套对象数组模型写不对（真机 -32602 秒拒后静默
  // 退回 main-only），平铺形状不会错。锁住 _global 与「两次都空」两个不变式。
  assert.ok(txt.includes('查两次'), '检索指引没教分两次查')
  assert.ok(txt.includes('"_global"'), '检索指引丢了 _global——盲区会回来')
  assert.ok(txt.includes('两次都空'), '缺「两次都空才许下结论」的护栏')
  assert.ok(txt.includes('scope: "global"') || txt.includes('scope:"global"'), '缺常驻偏好的写入指引')
  ok('作用域块教的是两次查询（main+_global）+ 常驻偏好 scope:global 写入')
}

{
  const before = await read()
  await ensureMemoryRouting(spec, opts)
  await ensureMemoryRouting(spec, opts)
  const after = await read()
  assert.equal(after, before, '重复调用改变了文件内容（不幂等）')
  assert.equal(after.split('<!-- h-method:start -->').length - 1, 1, 'h-method 块被装了多份')
  ok('重复调用幂等，托管块不叠加')
}

{
  // 用户自己写的规则在块外，任何一次自愈都不许动它
  const cur = await read()
  const mine = '\n## 我的通用约定\n\n- 删数据前先问我一句。\n'
  await fs.writeFile(path.join(grokHomeHost, 'AGENTS.md'), cur + mine)
  await ensureMemoryRouting(spec, opts)
  const after = await read()
  assert.ok(after.includes('删数据前先问我一句'), '用户写在托管块外的规则被覆盖了')
  ok('用户写在托管块外的内容不被覆盖')
}

{
  const txt = await read()
  assert.ok(
    txt.length <= AGENTS_BUDGET,
    `AGENTS.md ${txt.length} 字符已超自定预算 ${AGENTS_BUDGET}——托管块该瘦身了`,
  )
  // 光"没超"不够：得给用户留出写自己规则的地方。托管块占掉一半就太肥了。
  assert.ok(
    txt.length < AGENTS_BUDGET * 0.55,
    `托管块加起来 ${txt.length} 字符，留给用户的空间不足一半（预算 ${AGENTS_BUDGET}）`,
  )
  console.log(`      AGENTS.md 托管块体积：${txt.length}/${AGENTS_BUDGET} 字符（自定预算）`)
  ok('托管块总量远低于上限，给用户自己的规则留足空间')
}

{
  // 恢复默认只清用户部分，托管块（含 h-method）要原样留下
  const restored = await defaultContentFor(spec.uid, 'agents-global')
  // defaultContentFor 读的是 USERS_ROOT 下的真实路径，测试环境没有 → 只有用户部分。
  // 真正要锁的是 marker 与 reset 共用同一份受保护清单。
  assert.ok(
    MANAGED_MARKERS.some(([begin]) => begin === '<!-- h-method:start -->'),
    'h-method 不在 MANAGED_MARKERS 里',
  )
  assert.ok(
    MANAGED_MARKERS.some(([begin]) => begin === '<!-- h-profile-index:start -->'),
    '配置索引不在 MANAGED_MARKERS 里',
  )
  assert.ok(restored.includes('我的通用约定'), '恢复默认没给用户部分模板')
  ok('「恢复默认」保住 h-method 托管块')
}

{
  const rules = profileByKey('rules')
  assert.ok(rules, '注册表里没有「积累的规则」这一项')
  assert.equal(rules.rel, 'workspace/BEHAVIORAL_RULES.md')
  const def = await defaultContentFor('u-test', 'rules')
  assert.equal(def, DEFAULT_BEHAVIORAL_RULES)
  assert.ok(def.includes('R01'), '默认模板里没给规则格式')
  assert.equal(PROFILE_FILES.length, 4, '可编辑文件数量变了，前端 tab 要同步确认')
  ok('规则棘轮的产物进了可编辑注册表（用户后台看得到、改得动）')
}

await fs.rm(tmp, { recursive: true, force: true })
console.log(`\nmethod-defaults.test: ${passed} assertions passed`)
