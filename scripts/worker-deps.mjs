#!/usr/bin/env node
/**
 * 打印 runner-worker 的静态依赖树（相对仓根，一行一个）+ 依赖清单文件（package.json / lock）。
 *
 * 2026-09-06 重启机制 Phase 0 第 4a 项：ops/deploy-sites.sh 用它判断「本次变更要不要重启 worker」。
 * 近 30 天 93 个代码提交里只有 22 个碰到这棵树，此前却每次部署都重启 worker
 * （KillMode=control-group、8 s 后 SIGKILL 在途任务）。动态算而不是写死清单——写死的会烂。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_ROOT = path.resolve(HERE, '..')
/** 改了这些文件必须立即重启（bridge/worker 协议或帧格式），不能等夜间窗口跑版本错配。 */
export const PROTOCOL_CRITICAL = ['lib/runner-worker-ipc.mjs', 'lib/runner-rpc.mjs']
const ALWAYS = ['package.json', 'package-lock.json']
const IMPORT_RE = /^\s*import\s+(?:[^'"]+?\s+from\s+)?['"](\.{1,2}\/[^'"]+)['"]/gm
const DYN_IMPORT_RE = /import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g
const EXPORT_FROM_RE = /^\s*export\s+(?:\*|\{[^}]*\})\s+from\s+['"](\.{1,2}\/[^'"]+)['"]/gm
// Python programs executed from a module-relative URL are packaged as files, not JS modules.
const PYTHON_URL_RE = /\bnew\s+URL\(\s*['"](\.{1,2}\/[^'"\n]+\.py)['"]\s*,\s*import\.meta\.url\s*\)/g

export function workerDependencyTree(root = DEFAULT_ROOT, entry = 'runner-worker.mjs') {
  const seen = new Set()
  const resources = new Set()
  const queue = [path.resolve(root, entry)]
  while (queue.length) {
    const file = queue.shift()
    if (seen.has(file) || !fs.existsSync(file)) continue
    seen.add(file)
    const text = fs.readFileSync(file, 'utf8')
    for (const match of text.matchAll(PYTHON_URL_RE)) {
      resources.add(path.resolve(path.dirname(file), match[1]))
    }
    for (const re of [IMPORT_RE, DYN_IMPORT_RE, EXPORT_FROM_RE]) {
      re.lastIndex = 0
      let m
      while ((m = re.exec(text))) queue.push(path.resolve(path.dirname(file), m[1]))
    }
  }
  const rel = [...seen, ...resources].map((f) => path.relative(root, f).split(path.sep).join('/'))
  return [...new Set([...rel, ...ALWAYS])].sort()
}

/**
 * package.json 里只有这些字段影响运行时（scripts.test 改了不该逼 worker 重启——09-06 第一次跑就误判了）。
 * 两个版本任一字段不同 → true。package-lock.json 单独变化只在 dependencies 变时才有意义，故一并以此为准。
 */
export const PACKAGE_RUNTIME_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies', 'type', 'imports', 'engines', 'overrides']
export function packageRuntimeChanged(oldText, newText) {
  const parse = (t) => {
    try {
      return JSON.parse(t || '{}')
    } catch {
      return null
    }
  }
  const a = parse(oldText)
  const b = parse(newText)
  if (!a || !b) return true // 解析不了就按变了处理（宁可多重启一次）
  return PACKAGE_RUNTIME_FIELDS.some((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2)
  const root = argv.includes('--root') ? argv[argv.indexOf('--root') + 1] : DEFAULT_ROOT
  if (argv.includes('--package-changed')) {
    // 用法：--package-changed <oldCommit> <newCommit>（在仓库目录里跑，读两版 package.json）
    const i = argv.indexOf('--package-changed')
    const [oldRev, newRev] = [argv[i + 1], argv[i + 2]]
    const { execFileSync } = await import('node:child_process')
    const show = (rev) => {
      try {
        return execFileSync('git', ['show', `${rev}:package.json`], { cwd: root, encoding: 'utf8' })
      } catch {
        return null
      }
    }
    console.log(packageRuntimeChanged(show(oldRev), show(newRev)) ? 'yes' : 'no')
  } else {
    console.log(workerDependencyTree(root).join('\n'))
  }
}
