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

test('Skill 创建与优化命令进入平台分析，不误伤普通任务', () => {
  for (const text of ['/skill', '/skills', '创建 Skill', '优化 skill', '创建技能', '沉淀为 Skill']) {
    assert.equal(matchCommand(text), 'skill', text)
  }
  for (const text of ['帮我创建一个 skill 设计方案', '分析 skills 市场趋势', '修复 skill 安装失败']) {
    assert.equal(matchCommand(text), '', text)
  }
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

test('后台任务状态短问法必须走平台任务面板', () => {
  for (const s of ['后台还有长任务在运行么', '还有任务在跑吗', '长任务完成了吗', '任务现在什么情况']) {
    assert.equal(matchCommand(s), 'progress', s)
  }
})

test('任务相关动作不能被状态问法抢走', () => {
  for (const s of ['帮我整理一下任务历史数据表', '设计一个后台任务系统', '修复任务运行状态接口']) {
    assert.equal(matchCommand(s), '', s)
  }
})

test('飞书任务和日程属于业务查询，不能被平台任务面板抢走', () => {
  for (const s of [
    '汇总下今天我的飞书任务和飞书日程，看下哪些我还没有完成',
    '汇总今天的飞书任务和日程，哪些未完成',
    '查看飞书待办是否完成',
    '今天还有什么日程没结束',
  ]) {
    assert.equal(matchCommand(s), '', s)
  }
})

// ── 授权类问法（2026-07-26 加）──────────────────────────────────────
// 起因：平台推补授权卡片 → 川哥手机上授权完 → 回来问 bot「我刚刚已经完成授权了，
// 你检查一下」→ 助手在沙箱里看不到控制面记录，答不了，而它技能库里唯一认识的
// 「授权」是 lark-cli 登录，于是跑去 `lark-cli config init --new`，给了条无关
// 链接还挂了两个等 stdin 的进程。这类问法必须在网关层截住、拿真值代答。

test('真机原句必须识别成 auth（就是当初翻车那句）', () => {
  assert.equal(matchCommand('我刚刚已经完成授权了，你检查一下'), 'auth')
})

test('常见短问法都算 auth', () => {
  for (const s of ['授权状态', '补授权', '授权好了吗', '我授权完了', '授权成功了吗', '/auth']) {
    assert.equal(matchCommand(s), 'auth', s)
  }
})

test('提到别的系统的授权不拦——那是真任务，交给助手', () => {
  for (const s of ['帮我看看 lark-cli 授权怎么配', 'github 授权失败了排查下', '给这个 skill 加授权']) {
    assert.equal(matchCommand(s), '', s)
  }
})

test('长文本里出现授权不拦：那是任务不是问状态', () => {
  assert.equal(
    matchCommand('给这个仓库加一套 OAuth 授权流程，先读现有实现再动手，别改测试'),
    '',
  )
})

test('精确命令词优先级不被授权规则抢走', () => {
  assert.equal(matchCommand('配置'), 'config')
  assert.equal(matchCommand('我的记忆'), 'memory')
  assert.equal(matchCommand('菜单'), 'menu')
})

test('F4 快照命令词全组识别（含包裹符/语气标点）', () => {
  for (const s of ['快照', '配置快照', '备份配置', '配置备份', '快照列表', '/snapshot', '「快照」', '快照！']) {
    assert.equal(matchCommand(s), 'snapshot', s)
  }
})

test('快照相关长句不拦——那是任务', () => {
  for (const s of ['帮我给数据库做个快照方案', '快照功能怎么实现的，读下源码']) {
    assert.equal(matchCommand(s), '', s)
  }
})

// ── model 档：「什么模型」网关代答（2026-08-03）──
test('model 档：短问句与命令词命中', () => {
  assert.equal(matchCommand('你现在什么模型'), 'model')
  assert.equal(matchCommand('你是什么模型'), 'model')
  assert.equal(matchCommand('模型'), 'model')
  assert.equal(matchCommand('当前模型'), 'model')
  assert.equal(matchCommand('你的引擎用的什么模型'), 'model')
  assert.equal(matchCommand('「模型」'), 'model')
})

test('model 档：任务类与长句不拦', () => {
  assert.equal(matchCommand('帮我训练一个模型'), '')
  assert.equal(matchCommand('用这个模型生成一张图片'), '')
  assert.equal(matchCommand('模型部署到哪里了'), '')
  assert.equal(matchCommand('评估一下这几个模型在我们业务测试集上的效果并给出对比结论'), '')
  assert.equal(matchCommand('模型的 api 调用价格是多少'), '')
})

test('model 档：不与授权/权限档互抢', () => {
  assert.equal(matchCommand('授权状态'), 'auth')
  assert.equal(matchCommand('我的权限'), 'scopes')
})

test('复制后台编号和计时的纯进度追问不进入模型',()=>{
  for(const s of ['#abcd · 已跑 24 分 54s · ，这个任务什么情况，完成到哪了，怎么没有输出','后台 #abcd 进度如何？','#1234 · 已跑 5s · 完成了吗']){
    assert.equal(matchCommand(s),'progress')
  }
  for(const s of ['#abcd 任务失败了，帮我修复后执行','#abcd 任务进度如何，完成后发邮件','#abcd 飞书任务完成了吗','#abcd 停止这个任务']){
    assert.equal(matchCommand(s),'')
  }
})
