/**
 * 任务级要求注入测试。
 *
 * 重点锁三件事：
 *  ① 识别不能误伤——查询类日程任务、非日程任务都不该被注入
 *  ② 注入位置在**用户指令之后**（越靠后权重越高）
 *  ③ 幂等——resume/续跑会带着上一轮 prompt 再进来，不能越叠越长
 *
 * 跑：node --test test/task-hints.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { applyTaskHints, isCalendarWriteTask, CALENDAR_HINT, isMemoryRecallTask, MEMORY_RECALL_HINT, extractFeishuUrlScopes, buildUrlScopeHint } from '../lib/task-hints.mjs'

test('① 命中：各种「建/改日程」的自然说法', () => {
  const YES = [
    '帮我建一个明天晚上 22:00-22:30 的日程，标题「【可删】动作门验证」',
    '给我约一个明天下午的会议',
    '安排一个周三的周会',
    '帮我加个下周一的例会',
    '预约一个和张三的面谈',
    '把明天那个日程改一下时间',
    '更新一下评审会的描述',
    '重新安排一下这个会议',
    '定个明天上午的沟通会',
  ]
  for (const s of YES) assert.equal(isCalendarWriteTask(s), true, s)
})

test('② 不误伤：查询类与非日程任务一律不注入', () => {
  const NO = [
    '查一下我明天有什么日程',          // 查询，无写动词
    '看看我今天的日程安排',            // 同上
    '我明天几点有会',                  // 同上
    '列一下本周的会议',                // 同上
    '帮我建一个飞书文档',              // 有写动词但不是日程
    '新建一个表格记录进度',            // 同上
    '把这段代码改一下',                // 完全无关
    '总结一下今天的工作',              // 完全无关
    '',                                // 空
  ]
  for (const s of NO) assert.equal(isCalendarWriteTask(s), false, s)
})

test('③ 注入位置在用户指令之后（recency 权重）', () => {
  const p = '帮我建一个明天的日程'
  const { prompt, hints } = applyTaskHints(p, {})
  assert.deepEqual(hints, ['calendar-description'])
  assert.ok(prompt.startsWith(p), '用户原文必须原样在最前面')
  assert.ok(prompt.indexOf('【平台要求') > prompt.indexOf(p), '要求必须排在用户指令之后')
})

test('④ 提示内容必须可照抄，不能只说「要有结构」', () => {
  // 真机教训：只说「需要什么结构」而不给写法，Bot 会卡在「多行怎么传」上，
  // 然后退回一行流水账。所以两步法必须逐字给出。
  assert.match(CALENDAR_HINT, /cat > \/tmp\/h-desc\.md/, '必须给出写文件那一步')
  assert.match(CALENDAR_HINT, /\$\(cat \/tmp\/h-desc\.md\)/, '必须给出传参那一步')
  assert.match(CALENDAR_HINT, /即使用户没有提/, '必须说清这是缺省行为')
  assert.match(CALENDAR_HINT, /\+get 回读/, '必须要求回读')
})

test('⑤ 幂等：重复应用不叠加（resume/续跑会带着上一轮 prompt 再进来）', () => {
  const p = '帮我建一个明天的日程'
  const once = applyTaskHints(p, {}).prompt
  const twice = applyTaskHints(once, {}).prompt
  assert.equal(twice, once, '第二次不该再追加一遍')
  assert.equal(
    (twice.match(/【平台要求/g) || []).length,
    1,
    '整段提示只能出现一次',
  )
})

test('⑥ 开关：H_TASK_HINTS=0 时完全不动 prompt', () => {
  const p = '帮我建一个明天的日程'
  const r = applyTaskHints(p, { H_TASK_HINTS: '0' })
  assert.equal(r.prompt, p, '关掉后必须原样返回')
  assert.deepEqual(r.hints, [])
})

test('⑦ 未命中的任务，prompt 逐字不变', () => {
  const p = '查一下我明天有什么日程'
  const r = applyTaskHints(p, {})
  assert.equal(r.prompt, p)
  assert.deepEqual(r.hints, [])
})

test('⑧ 空输入不炸', () => {
  assert.equal(applyTaskHints('', {}).prompt, '')
  assert.equal(applyTaskHints(null, {}).prompt, '')
  assert.equal(applyTaskHints(undefined, {}).prompt, '')
})

// ── memory-recall（2026-08-02，产品专家「时间偏好」翻车后加）──────────

test('⑨ 回忆类命中：问偏好/说过的话/记不记得', () => {
  const YES = [
    '我的时间偏好是什么',
    '我的会议偏好是什么',
    '你记得我说过什么吗',
    '我上次说的那个方案',
    '之前说过的部署流程是怎样的',
    '记忆里有没有我的作息',
  ]
  for (const s of YES) assert.equal(isMemoryRecallTask(s), true, s)
})

test('⑩ 回忆类不误伤：普通任务不注入', () => {
  const NO = [
    '帮我查一下明天的日程',
    '写一个部署脚本',
    '帮我建一个明天的会议',
    '今天天气怎么样',
  ]
  for (const s of NO) assert.equal(isMemoryRecallTask(s), false, s)
})

test('⑪ 回忆 hint 可照抄：带 scopes 双对象原文 + memory_search 警告', () => {
  // 只说「先查记忆」而不给参数，Bot 又会掉回 memory_search（正是这次的翻车路径）。
  // 参数用平铺两次查（scopes 嵌套数组它写不对，真机 -32602 实锤）
  assert.match(MEMORY_RECALL_HINT, /project: "_global"/, '必须给出 _global 的平铺写法')
  assert.match(MEMORY_RECALL_HINT, /project: "main"/, '必须给出 main 的平铺写法')
  assert.match(MEMORY_RECALL_HINT, /两次都空/, '缺「两次都空才许说没有」护栏')
  assert.match(MEMORY_RECALL_HINT, /memory_search/, '必须点名 memory_search 查不到长期记忆')
  const { prompt, hints } = applyTaskHints('我的时间偏好是什么', {})
  assert.deepEqual(hints, ['memory-recall'])
  assert.ok(prompt.indexOf('【平台要求 · 本次在回忆') > 0, '注入在用户指令之后')
  // 幂等：续跑带着上一轮 prompt 再进来不叠加
  const again = applyTaskHints(prompt, {})
  assert.equal(again.prompt, prompt, '重复注入了')
})

// ── url-scope：飞书链接范围参数透传（P2c+ 2026-08-03）──

test('url-scope: wiki 链接带 table+view → 命中且 hint 含参数原值', () => {
  const msg =
    '仔细全量读取 https://futurus.feishu.cn/wiki/OP4wwwuv8iIxHJkRswCccBHbnGe?table=tblWV1bopvDT6DTr&view=vewtgglpKH 这个文档的所有内容，列一下哪些我主责的任务即将到期了。'
  const scopes = extractFeishuUrlScopes(msg)
  assert.equal(scopes.length, 1)
  assert.equal(scopes[0].table, 'tblWV1bopvDT6DTr')
  assert.equal(scopes[0].view, 'vewtgglpKH')
  const { prompt, hints } = applyTaskHints(msg)
  assert.ok(hints.includes('url-scope'))
  assert.match(prompt, /任务链接带范围参数/)
  assert.match(prompt, /view=vewtgglpKH/)
  assert.match(prompt, /累计读取条数/)
  // 注入在用户指令之后
  assert.ok(prompt.indexOf('即将到期') < prompt.indexOf('任务链接带范围参数'))
})

test('url-scope: 链接无范围参数 → 不命中', () => {
  const msg = '看看 https://futurus.feishu.cn/wiki/OP4wwwuv8iIxHJkRswCccBHbnGe 里写了什么'
  assert.equal(extractFeishuUrlScopes(msg).length, 0)
  const { hints } = applyTaskHints(msg)
  assert.ok(!hints.includes('url-scope'))
})

test('url-scope: 幂等——已含 hint 标题不重复追加', () => {
  const msg =
    '读 https://futurus.feishu.cn/base/AbCdEfGh123?table=tblXXXX1&view=vewYYYY1 统计条数'
  const once = applyTaskHints(msg).prompt
  const twice = applyTaskHints(once).prompt
  assert.equal(once, twice)
})

test('url-scope: 参数值形态校验——脏值不入 hint', () => {
  const msg = '读 https://x.feishu.cn/base/AbCdEfGh123?table=tbl%22evil&view=ok 一下'
  const scopes = extractFeishuUrlScopes(msg)
  // table 值含 % 非法被丢弃；view=ok 不足 4 位字母数字也丢弃 → 整体不命中
  assert.equal(scopes.length, 0)
})

test('url-scope: sheets 链接 sheet 参数同样透传', () => {
  const msg = '统计 https://x.feishu.cn/sheets/ShtAbc123?sheet=abcd12 的行数'
  const scopes = extractFeishuUrlScopes(msg)
  assert.equal(scopes.length, 1)
  assert.equal(scopes[0].sheet, 'abcd12')
  assert.match(buildUrlScopeHint(scopes), /sheet=abcd12/)
})
