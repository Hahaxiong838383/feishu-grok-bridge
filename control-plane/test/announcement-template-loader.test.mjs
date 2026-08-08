// 模板加载器 + 第一份真模板（P1 收尾，2026-08-08）
//
// 这里刻意**真读磁盘、真跑 store**，不做源码文本断言。
// 理由见 [[feedback_acceptance_numbers_need_causal_link]]：控制面既有测试里有相当一部分
// 是 readFile(server.mjs) 后跑正则，那种断言在接口 100% 500 时照样全绿。

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  createAnnouncementTemplateLoader,
  TEMPLATE_DIR,
} from '../lib/announcement-template-loader.mjs'
import { renderTemplate } from '../lib/announcement-template.mjs'
import { createReleaseAnnouncementStore } from '../lib/release-announcement-store.mjs'

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-tpl-'))
  try {
    return await fn(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

// 默认 root：真实的 control-plane/announcement-templates/
const realLoader = createAnnouncementTemplateLoader()

test('真模板 incident-recovered 能加载、能渲染、不留占位符', async () => {
  const template = await realLoader.load('incident-recovered')
  assert.equal(template.templateId, 'incident-recovered')

  const payload = renderTemplate(template, {
    startedAt: Date.parse('2026-08-08T01:55:27Z'), // 北京时间 09:55
    recoveredAt: Date.parse('2026-08-08T01:59:00Z'), // 北京时间 09:59
    downtime: 213_000, // 那次真事故的时长
  })

  // 参数确实被展开成人话，而不是原样打印毫秒数
  assert.match(payload.purpose, /2026-08-08 09:59（北京时间）/)
  assert.match(payload.purpose, /3 分 33 秒/)
  for (const value of Object.values(payload)) {
    assert.ok(!String(value).includes('{{'), `渲染后仍有占位符: ${value}`)
  }
})

// 验收基准是**需求原文**，不是我自己写的「预期结果」——H-0029 就是栽在这里
//（[[feedback_acceptance_baseline_must_be_the_requirement]]）。H-0080 原文：
// 「讲清什么时候断的、断了多久、影响了什么、现在是否已恢复」——四个硬词各配一条。
test('卡面覆盖需求原文的四件事：何时断 / 断多久 / 影响什么 / 现在是否恢复', async () => {
  const template = await realLoader.load('incident-recovered')
  const payload = renderTemplate(template, {
    startedAt: Date.parse('2026-08-08T01:55:27Z'),
    recoveredAt: Date.parse('2026-08-08T01:59:00Z'),
    downtime: 213_000,
  })
  const card = [payload.title, payload.purpose, payload.expectedEffect].join('\n')

  assert.match(card, /2026-08-08 09:55（北京时间）/, '缺「什么时候断的」——起点不能让用户拿恢复时刻减时长自己算')
  assert.match(card, /3 分 33 秒/, '缺「断了多久」')
  assert.match(card, /没有收到回复|没办完/, '缺「影响了什么」——要说清这段时间用户的消息怎么了')
  assert.match(card, /恢复/, '缺「现在是否已恢复」')

  // 反向锚：把起点参数换成另一个时刻，卡面必须跟着变。
  // 没有这条，上面那句 09:55 也可能是被别处的字符串碰巧匹配到的。
  const other = renderTemplate(template, {
    startedAt: Date.parse('2026-08-08T03:11:00Z'),
    recoveredAt: Date.parse('2026-08-08T03:20:00Z'),
    downtime: 540_000,
  })
  assert.match(other.purpose, /2026-08-08 11:11（北京时间）/)
  assert.ok(!other.purpose.includes('09:55'), '起点没有真的参与渲染')
})

test('真模板渲染产物能原样存进控制面 store —— 一个字都不许被静默截断', async () => {
  // 不硬编码 40/100/120：那些上限在 normalizeAnnouncement 里内联，钉死数字迟早腐烂。
  // 改为让**真 store** 跑一遍，再逐字对撞——超长会被 text(value,max) 悄悄砍掉，
  // 于是「存进去的 !== 渲染出来的」就是截断发生过的铁证。
  await withTempDir(async (dir) => {
    const template = await realLoader.load('incident-recovered')
    const rendered = renderTemplate(
      template,
      {
        // 取最长形态：两个完整时间戳（各 22 字）+ 小时级时长，逼近 purpose 的上限
        startedAt: Date.parse('2026-08-08T00:56:00Z'),
        recoveredAt: Date.parse('2026-08-08T01:59:00Z'),
        downtime: 3_800_000, // 1 小时 3 分 20 秒
      },
      { announcementId: 'incident.dev198.20260808t015530z', audience: { uids: ['u-test'] } },
    )

    const store = createReleaseAnnouncementStore(path.join(dir, 'announcements.json'))
    await store.load()
    const { announcement, created } = await store.publish(rendered)

    assert.equal(created, true)
    for (const field of ['title', 'purpose', 'expectedEffect']) {
      assert.equal(announcement[field], rendered[field], `${field} 被 store 改写了（多半是超长截断）`)
    }
  })
})

test('模板不存在 → 响亮报错，不静默返回空', async () => {
  await assert.rejects(
    () => realLoader.load('no-such-template'),
    /announcement template not found: no-such-template/,
  )
})

test('templateId 与文件名不一致 → 拒绝', async () => {
  await withTempDir(async (dir) => {
    const templates = path.join(dir, TEMPLATE_DIR)
    await fs.mkdir(templates, { recursive: true })
    await fs.writeFile(
      path.join(templates, 'renamed-file.json'),
      JSON.stringify({
        templateId: 'original-name',
        title: 't',
        purpose: 'p',
        expectedEffect: 'e',
        params: {},
      }),
    )
    const loader = createAnnouncementTemplateLoader({ root: dir })
    await assert.rejects(() => loader.load('renamed-file'), /does not match file name/)
  })
})

test('坏 JSON → 报错里指明是 JSON 的问题', async () => {
  await withTempDir(async (dir) => {
    const templates = path.join(dir, TEMPLATE_DIR)
    await fs.mkdir(templates, { recursive: true })
    await fs.writeFile(path.join(templates, 'broken.json'), '{ not json')
    const loader = createAnnouncementTemplateLoader({ root: dir })
    await assert.rejects(() => loader.load('broken'), /is not valid JSON/)
  })
})

test('任何带路径成分的 id 都被拒 —— 且在读盘之前就拒', async () => {
  await withTempDir(async (dir) => {
    // 目标文件真实存在于 root 之外：如果穿越没被挡住，load 会成功而不是抛错。
    // 用不存在的路径测等于没测——那只会走到 ENOENT 那条早退分支。
    await fs.writeFile(
      path.join(dir, 'outside.json'),
      JSON.stringify({ templateId: 'outside', title: 't', purpose: 'p', expectedEffect: 'e', params: {} }),
    )
    const loader = createAnnouncementTemplateLoader({ root: dir, dir: TEMPLATE_DIR })

    for (const evil of ['../outside', 'a/b', '/etc/passwd', '..']) {
      await assert.rejects(
        () => loader.load(evil),
        /must not contain any path component|template id is required/,
        `未拦住: ${evil}`,
      )
    }
  })
})

test('正例锚：同一个 loader 在合法 id 上确实读得到 —— 证明上面的拒绝不是恒失败', async () => {
  // 没有这条，一个「load 永远抛错」的实现会让前面每一个 rejects 都通过。
  await withTempDir(async (dir) => {
    const templates = path.join(dir, TEMPLATE_DIR)
    await fs.mkdir(templates, { recursive: true })
    await fs.writeFile(
      path.join(templates, 'plain-id.json'),
      JSON.stringify({ templateId: 'plain-id', title: 't', purpose: 'p', expectedEffect: 'e', params: {} }),
    )
    const loader = createAnnouncementTemplateLoader({ root: dir })
    const loaded = await loader.load('plain-id')
    assert.equal(loaded.templateId, 'plain-id')
  })
})
