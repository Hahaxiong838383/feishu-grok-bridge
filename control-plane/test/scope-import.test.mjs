/**
 * 权限导入助手（2026-08-11）：暂存 store + 端点/页面 wiring。
 *
 * 背景：租户权限缺口 JSON 走飞书消息复制不可靠（sendText 3500 切块把
 * 7174 字符的 JSON 切成 3 条，用户粘进后台报「格式错误」）。助手页把
 * 复制动作挪到浏览器 clipboard，一键复制永远拿到完整 JSON。
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createScopeImportStore, sanitizeImportJson } from '../lib/scope-import-store.mjs'

const IMPORT = {
  scopes: {
    tenant: ['contact:user.base:readonly', 'drive:drive:readonly'],
    user: ['contact:user.employee_id:readonly', 'drive:file:readonly'],
  },
}

test('sanitizeImportJson：合法形状原样通过（去重排序）', () => {
  const r = sanitizeImportJson({
    scopes: { tenant: ['b:x', 'a:y', 'b:x'], user: ['c:z'] },
  })
  assert.deepEqual(r, { scopes: { tenant: ['a:y', 'b:x'], user: ['c:z'] } })
})

test('sanitizeImportJson：拒收缺档/空清单/夹带脏值', () => {
  assert.equal(sanitizeImportJson({ scopes: { tenant: ['a:b'] } }), null, 'user 档缺失=形状不合法')
  assert.equal(sanitizeImportJson({ scopes: { tenant: [], user: [] } }), null, '两档全空没有暂存意义')
  assert.equal(sanitizeImportJson(null), null)
  const dirty = sanitizeImportJson({ scopes: { tenant: ['ok:scope', '<script>alert(1)</script>'], user: [] } })
  assert.deepEqual(dirty, { scopes: { tenant: ['ok:scope'], user: [] } }, '不合 scope 形状的串必须被剔除')
})

test('store：put/get 往返完整；坏 id 与不存在的 id 返回 null', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scope-import-'))
  const store = createScopeImportStore(dir)
  const r = await store.put({
    uid: 'u-test',
    appId: 'cli_abc123',
    importJson: IMPORT,
    consoleUrl: 'https://open.feishu.cn/app/cli_abc123/auth',
    summary: '通讯录(2)、云空间(2)',
    missingCount: 4,
  })
  assert.equal(r.ok, true)
  assert.match(r.id, /^[a-f0-9]{32}$/, 'id 必须是 128-bit hex（不可猜 capability）')
  const entry = await store.get(r.id)
  assert.deepEqual(entry.importJson, IMPORT, '取回的 JSON 必须一字不差')
  assert.equal(entry.appId, 'cli_abc123')
  assert.equal(entry.consoleUrl, 'https://open.feishu.cn/app/cli_abc123/auth')
  assert.equal(await store.get('not-an-id'), null)
  assert.equal(await store.get('0'.repeat(32)), null)
})

test('store：非飞书官方后台链接不进 consoleUrl（按钮/页面只认官方页）', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scope-import-'))
  const store = createScopeImportStore(dir)
  const r = await store.put({ uid: 'u', appId: 'cli_x1', importJson: IMPORT, consoleUrl: 'https://evil.example.com/x' })
  const entry = await store.get(r.id)
  assert.equal(entry.consoleUrl, '', '第三方链接必须被清空，不能进按钮')
})

test('store：过期条目 get 返回 null 且文件被清掉；put 顺带 sweep', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scope-import-'))
  const store = createScopeImportStore(dir, { ttlMs: 60_000 })
  const r = await store.put({ uid: 'u', appId: 'cli_x1', importJson: IMPORT })
  // 把磁盘上的条目改成已过期（不 mock 时钟，直接改数据更贴近真实读路径）
  const file = path.join(dir, `${r.id}.json`)
  const entry = JSON.parse(await readFile(file, 'utf8'))
  entry.expiresAt = Date.now() - 1000
  await writeFile(file, JSON.stringify(entry))
  assert.equal(await store.get(r.id), null, '过期必须拒')
  const left = (await readdir(dir)).filter((n) => n === `${r.id}.json`)
  assert.equal(left.length, 0, '过期文件应当被顺手删除')
})

test('store：拒收超大清单（防滥用暂存当网盘）', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scope-import-'))
  const store = createScopeImportStore(dir)
  const huge = {
    scopes: { tenant: [], user: Array.from({ length: 2001 }, (_, i) => `d${i}:r:x`) },
  }
  const r = await store.put({ uid: 'u', appId: 'cli_x1', importJson: huge })
  assert.equal(r.ok, false)
})

// ---- wiring：路由 / 页面 / 登记缺一条，按钮点开就是 404 ----

const serverSrc = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
const htmlSrc = await readFile(new URL('../lib/html.mjs', import.meta.url), 'utf8')
const registrySrc = await readFile(new URL('../lib/architecture-registry.mjs', import.meta.url), 'utf8')

test('wiring：server 挂了内部端点与公开页，URL 用 BASE_URL 拼', () => {
  assert.ok(serverSrc.includes("p === '/internal/scope-import'"), '内部暂存端点必须存在')
  assert.ok(serverSrc.includes("p.startsWith('/import-helper/')"), '公开助手页路由必须存在')
  assert.ok(serverSrc.includes('/import-helper/${r.id}'), '返回给执行面的必须是完整 URL')
  assert.ok(serverSrc.includes('scopeImportHelperPage(entry)'), '页面渲染必须接 store 条目')
})

test('wiring：助手页含一键复制与安全提示', () => {
  assert.ok(htmlSrc.includes('export function scopeImportHelperPage'), '页面函数必须导出')
  assert.ok(htmlSrc.includes('navigator.clipboard'), '一键复制必须走 clipboard API')
  assert.ok(htmlSrc.includes('别在后台用「全选」'), '全选警告不能丢——那会勾上人事/薪酬/门禁')
  const scriptBody = htmlSrc.split('function cpj()')[1] || ''
  assert.ok(!/\\n/.test(scriptBody.slice(0, 600)), '内联 script 禁写 \\n 字面量（模板字符串会断行导致整块静默失效）')
})

test('渲染契约：页面 JSON 与已验证可导入的参考格式逐字节同构（2 空格缩进美化+尾换行）、可逆 parse、双通道齐备', async () => {
  const { scopeImportHelperPage } = await import('../lib/html.mjs')
  const importJson = { scopes: { tenant: ['aa:bb', 'cc:dd:readonly'], user: ['ee:ff'] } }
  const page = scopeImportHelperPage({
    id: 'a'.repeat(32),
    appId: 'cli_demo1',
    importJson,
    summary: '演示',
    missingCount: 1,
    consoleUrl: 'https://open.feishu.cn/app/cli_demo1/auth',
  })
  const pre = /<pre id="sj"[^>]*>([\s\S]*?)<\/pre>/.exec(page)?.[1] || ''
  const text = pre.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
  // 基准=川哥亲测可导入的参考文件的格式特征（2026-08-11 教训：格式判断只认
  // 原始字节——曾凭字节数÷项数心算推断参考文件是「紧凑单行」，实为美化多行）
  assert.ok(text.startsWith('{\n  "scopes": {\n'), '必须是 2 空格缩进美化格式（与参考文件同构）')
  assert.ok(text.includes('\n      "aa:bb",\n'), 'scope 行必须 6 空格缩进（三层嵌套 × 2 空格）')
  assert.ok(text.endsWith('}\n'), '必须带尾换行（参考文件如此）')
  assert.deepEqual(JSON.parse(text), importJson, '页面文本 parse 后必须与源等价（复制即所得）')
  assert.equal(text, `${JSON.stringify(importJson, null, 2)}\n`, '整体=JSON.stringify(x,null,2)+尾换行，逐字节锁定')
  assert.ok(page.includes('function dlj()') && page.includes('lark-import-cli_demo1.json'), '下载 .json 兜底通道必须存在')
  const dlBody = page.split('function dlj()')[1] || ''
  assert.ok(!/\\n/.test(dlBody.slice(0, 400)), 'dlj 内联 script 禁写 \\n 字面量')
})

test('wiring：architecture registry 登记内部端点（公开参数页与 /go /au 同例不登记）', () => {
  assert.ok(registrySrc.includes("'/internal/scope-import'"))
  // 参数路由 drift 对账抽不到（只认 `p === '...'`），登记了反而恒报 critical
  assert.ok(!registrySrc.includes("'/import-helper/:id'"), '参数路由不得进 registry')
})
