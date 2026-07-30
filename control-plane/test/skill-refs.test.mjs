/**
 * E3 · skill-refs-store 单测：路径安全 / 上限 / 扫描门 / 替换语义 / 指纹稳定。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { computeRefsSha, createSkillRefsStore, validateRefPath } from '../lib/skill-refs-store.mjs'

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64')

function freshStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-refs-'))
  return { store: createSkillRefsStore({ rootDir: root }), root }
}

test('validateRefPath 拒绝越界与非法形状', () => {
  assert.equal(validateRefPath('references/a.md').ok, true)
  assert.equal(validateRefPath('templates/x/y.json').ok, true)
  assert.equal(validateRefPath('../evil.md').ok, false)
  assert.equal(validateRefPath('a/../../evil.md').ok, false)
  assert.equal(validateRefPath('/abs.md').ok, false)
  assert.equal(validateRefPath('.hidden/a.md').ok, false)
  assert.equal(validateRefPath('SKILL.md').ok, false)
  assert.equal(validateRefPath('a//b.md').ok, false)
  assert.equal(validateRefPath('a/b/c/d/e/f.md').ok, false) // 超深
})

test('replaceRefs 写入 + listRefs + refsSha 往返稳定', () => {
  const { store } = freshStore()
  const files = [
    { path: 'references/a.md', contentBase64: b64('# A doc\n示例邮箱 user@example.com 合法') },
    { path: 'templates/t.json', contentBase64: b64('{"version":2}') },
  ]
  const r1 = store.replaceRefs('demo-skill', 'platform', files)
  assert.equal(r1.count, 2)
  const list = store.listRefs('demo-skill')
  assert.deepEqual(list.map((x) => x.path), ['references/a.md', 'templates/t.json'])
  assert.equal(store.refsSha('demo-skill'), r1.refsSha)
  assert.equal(computeRefsSha(list), r1.refsSha)
  // 替换语义：新集合不含旧文件时旧文件消失
  const r2 = store.replaceRefs('demo-skill', 'platform', [files[0]])
  assert.equal(r2.count, 1)
  assert.deepEqual(store.listRefs('demo-skill').map((x) => x.path), ['references/a.md'])
  // 读回内容一致（二进制安全）
  assert.equal(store.readRef('demo-skill', 'references/a.md').toString('utf8').includes('example.com'), true)
})

test('附件隐私门：真实 32 位 hex open_id 拒收，官方占位符放行', () => {
  const { store } = freshStore()
  assert.throws(
    () =>
      store.replaceRefs('p', 'platform', [
        { path: 'references/x.md', contentBase64: b64('主责 ou_6bde3a204c8499a3b6c26677c7c9a070') },
      ]),
    /附件隐私扫描不过/,
  )
  // 官方示例占位符与示例 token 不误杀
  const ok = store.replaceRefs('p', 'platform', [
    { path: 'references/x.md', contentBase64: b64('例：--attendee-ids ou_xxx,omm_xxx；表 tbl1234567890abc') },
  ])
  assert.equal(ok.count, 1)
  // user 层不受共享附件门约束
  const okUser = store.replaceRefs('user:u1/p', 'user:u1', [
    { path: 'references/y.md', contentBase64: b64('ou_6bde3a204c8499a3b6c26677c7c9a070') },
  ])
  assert.equal(okUser.count, 1)
})

test('路径穿越与重复路径拒收；空集合清空目录', () => {
  const { store } = freshStore()
  assert.throws(
    () => store.replaceRefs('p2', 'platform', [{ path: '../../etc/passwd', contentBase64: b64('x') }]),
    /ref path/,
  )
  assert.throws(
    () =>
      store.replaceRefs('p2', 'platform', [
        { path: 'a.md', contentBase64: b64('x') },
        { path: 'a.md', contentBase64: b64('y') },
      ]),
    /重复路径/,
  )
  store.replaceRefs('p2', 'platform', [{ path: 'a.md', contentBase64: b64('x') }])
  const r = store.replaceRefs('p2', 'platform', [])
  assert.equal(r.count, 0)
  assert.equal(store.refsSha('p2'), null)
})
