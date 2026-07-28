/**
 * F5.1 卡片按钮化测试。
 *
 * 锁四件事：
 *  ① 转后台卡两个按钮都是 callback 型、句柄钉在 value 里（不靠用户打字——
 *     打字形态两次真机翻车后按钮化的意义所在）。
 *  ② 任务面板：在跑的带【停止】、有结果的带【召回】、没结果的不给召回按钮；
 *     预览里的换行/反引号出站压平。
 *  ③ recordResult 存摘要 + 落盘 bg_result（召回数据源）。
 *  ④ 「任务历史」等命令词命中 progress 档。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buildBgYieldCard, buildBgTasksPanel } from '../lib/feishu-card.mjs'
import { createBackgroundRegistry } from '../lib/background-tasks.mjs'
import { matchCommand } from '../lib/command-probe.mjs'

function allButtons(card) {
  const out = []
  for (const el of card.elements || []) {
    if (el.tag === 'action') out.push(...el.actions)
  }
  return out
}

test('转后台卡：进度/停止按钮均为 callback，句柄钉在 value', () => {
  const card = buildBgYieldCard({ handle: 'ab12', sessionKey: 'sk-xyz' })
  assert.match(card.header.title.content, /#ab12/)
  const btns = allButtons(card)
  assert.equal(btns.length, 2)
  const [prog, stop] = btns
  assert.equal(prog.value.cmd, 'bg_progress')
  assert.equal(stop.value.cmd, 'bg_stop')
  assert.equal(stop.value.h, 'ab12', '句柄必须钉在按钮 value 里')
  for (const b of btns) {
    assert.equal(b.behaviors[0].type, 'callback', '必须是回调按钮，不是 open_url')
    assert.equal(b.value.sk, 'sk-xyz', 'sessionKey 随按钮带走（回调不重算）')
  }
})

test('任务面板：停止/召回按钮按状态给；无结果不给召回；预览压平', () => {
  const now = 1_000_000
  const view = {
    running: [
      { handle: 'aaaa', startedAt: now - 150_000, promptPreview: '带\n换行`和反引号`的任务' },
    ],
    recent: [
      { handle: 'bbbb', status: 'ended', promptPreview: '完成的', result: { ok: true, sec: 163, digest: 'done-F5 全文…' } },
      { handle: 'cccc', status: 'orphaned', promptPreview: '重启丢的' }, // 无 result
      { handle: 'dddd', status: 'stopped', promptPreview: '被停的', result: { ok: false, sec: 20, digest: 'partial' } },
      // F5.2：失败收场的 ended（#86a6 kimi 901s 超时真机案例）
      { handle: 'eeee', status: 'ended', promptPreview: '超时的', result: { ok: false, sec: 901, digest: '超时前的部分产出' } },
    ],
  }
  const card = buildBgTasksPanel(view, { now })
  const md = card.elements[0].content
  assert.match(md, /#aaaa.*已跑 2 分 30s/)
  assert.ok(!md.includes('\n换行'), '预览换行必须压平')
  assert.ok(!md.includes('`和'), '预览反引号必须剥掉')
  assert.match(md, /#cccc.*已中断/)
  assert.match(md, /#bbbb.*✅ 已结束/, 'ok:true 的 ended 保持绿勾')
  assert.match(md, /#eeee.*⚠️ 已结束（失败）/, 'ok:false 的 ended 绝不能顶绿勾（86a6 教训）')
  const btns = allButtons(card)
  const stops = btns.filter((b) => b.value.cmd === 'bg_stop')
  const recalls = btns.filter((b) => b.value.cmd === 'bg_recall')
  assert.deepEqual(stops.map((b) => b.value.h), ['aaaa'], '只有在跑的给停止按钮')
  assert.deepEqual(recalls.map((b) => b.value.h).sort(), ['bbbb', 'dddd', 'eeee'], '有结果摘要的才给召回')

  // 空面板不炸、无按钮行
  const empty = buildBgTasksPanel({ running: [], recent: [] })
  assert.match(empty.elements[0].content, /没有在跑/)
  assert.match(empty.elements.at(-1).elements[0].content, /平台任务账本/)
  assert.match(empty.elements.at(-1).elements[0].content, /临时进程不算平台任务/)
  assert.equal(allButtons(empty).length, 0)
})

test('recordResult：内存摘要 + 落盘 bg_result（召回数据源）', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bg-recall-'))
  await fs.mkdir(path.join(root, 'u1'), { recursive: true })
  const reg = createBackgroundRegistry({ usersRoot: root })
  const h = await reg.register({ uid: 'u1', chatId: 'oc_1', prompt: '长任务' })
  assert.equal(reg.recordResult(h, { ok: true, sec: 163, reply: 'done-F5 结果正文' }), true)
  await reg.end(h)
  const rec = reg.get(h)
  assert.equal(rec.result.ok, true)
  assert.equal(rec.result.sec, 163)
  assert.match(rec.result.digest, /done-F5/)
  const disk = await fs.readFile(path.join(root, 'u1', 'tasks-bg.jsonl'), 'utf8')
  assert.match(disk, /"type":"bg_result"/)
  assert.equal(reg.recordResult('zzzz', {}), false, '未知句柄不炸')
  // 面板视图里 recent 带 result（召回按钮判据）
  const view = reg.listByChat('oc_1')
  assert.equal(view.recent[0].result.digest.includes('done-F5'), true)
})

test('「任务历史/会话历史」命中 progress 档', () => {
  for (const s of ['任务历史', '会话历史', '历史任务', '任务面板', '「任务历史」']) {
    assert.equal(matchCommand(s), 'progress', s)
  }
  assert.notEqual(matchCommand('帮我整理一下任务历史数据表'), 'progress', '长句不误伤')
})
