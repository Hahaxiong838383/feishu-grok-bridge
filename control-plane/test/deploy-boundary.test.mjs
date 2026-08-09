// 部署边界守卫。
//
// 两个子系统的部署形态不对称，这是本守卫存在的唯一理由：
//   Bridge      —— 整棵仓库树发到 dev198 / Mini，`control-plane/` 也在里面，
//                  所以 lib/ 引用 ../control-plane/lib/ 是安全的（既有写法，多处在用）。
//   Control 面  —— 只 rsync `control-plane/` 这一个子树到 /srv/h-control/app，
//                  仓根 lib/ 从来不发。于是 control-plane/ 里任何指向子树之外的
//                  import，在生产上就是 ERR_MODULE_NOT_FOUND —— 控制面直接起不来。
//
// 2026-08-06 真实代价：control-plane/server.mjs 引了 '../lib/schedule-contract.mjs'，
// 本地全绿、npm test 全过、隔离实例第一次启动就崩。单测和语法检查都发现不了它，
// 因为在开发机上那个路径真实存在——只有部署形态才让它变成缺陷。
import assert from 'node:assert/strict'
import { access, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const CONTROL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function collectModules(dir) {
  const found = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) found.push(...(await collectModules(full)))
    else if (entry.name.endsWith('.mjs') || entry.name.endsWith('.js')) found.push(full)
  }
  return found
}

// 只取相对说明符；裸包名（node:*、npm 依赖）由 node_modules 解析，不受子树边界约束。
const RELATIVE_SPECIFIER = /(?:^|[\s{(,;])(?:import|export)\b[^'"]*?from\s*['"](\.[^'"]+)['"]|(?:^|[\s;])import\s*['"](\.[^'"]+)['"]/gm

test('控制面子树不得 import 到 control-plane/ 之外（部署时仓根 lib/ 不存在）', async () => {
  const modules = await collectModules(CONTROL_ROOT)
  assert.ok(modules.length > 40, `扫描到的模块数异常偏少（${modules.length}），守卫可能没真跑`)

  const escapes = []
  const parsed = []
  for (const file of modules) {
    const source = await readFile(file, 'utf8')
    for (const match of source.matchAll(RELATIVE_SPECIFIER)) {
      const specifier = match[1] || match[2]
      if (!specifier) continue
      const rel = path.relative(CONTROL_ROOT, file)
      parsed.push(`${rel} → ${specifier}`)
      const resolved = path.resolve(path.dirname(file), specifier)
      if (resolved !== CONTROL_ROOT && !resolved.startsWith(CONTROL_ROOT + path.sep)) {
        escapes.push(`${rel} → ${specifier}`)
      }
    }
  }

  // 期望零命中的检查必须配一个期望非零的锚，否则「通过」和「没执行」长得一模一样。
  // 锚用具名真值而不是数量阈值——阈值会随文件增删腐烂，且调到能过就失去意义。
  //
  // ⚠️ 锚必须落在【不会被注入的文件】上。第一版把锚钉在 server.mjs 的
  // schedule-contract 那一行，结果负向注入改的正是那行：锚跟着失配，守卫报
  // 「正则失效」而不是「越界引用」，escapes 断言根本没跑到 —— 红得像通过了。
  assert.ok(
    parsed.includes('lib/app-placement-store.mjs → ./file-mutation-queue.mjs'),
    `没解析到已知存在的 import，正则失效（共解析 ${parsed.length} 条）`,
  )
  assert.deepEqual(escapes, [], `控制面越界引用（生产上这些路径不存在）：\n  ${escapes.join('\n  ')}`)
})

test('schedule-contract 已落在控制面子树内且仍被 Bridge 侧复用', async () => {
  const contract = path.join(CONTROL_ROOT, 'lib/schedule-contract.mjs')
  const source = await readFile(contract, 'utf8')
  assert.match(source, /export function normalizeOnceScheduleInput/)

  const runnerPath = path.join(CONTROL_ROOT, '../lib/schedule-runner.mjs')
  if (process.env.H_CONTROL_SUBTREE_TEST === '1') {
    await assert.rejects(access(runnerPath), (error) => error?.code === 'ENOENT')
    return
  }
  const runner = await readFile(runnerPath, 'utf8')
  assert.match(
    runner,
    /from '\.\.\/control-plane\/lib\/schedule-contract\.mjs'/,
    'Bridge 侧必须复用同一份契约，不允许另存副本导致两侧漂移',
  )
})
