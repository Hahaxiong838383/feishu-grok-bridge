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

export function workerDependencyTree(root = DEFAULT_ROOT, entry = 'runner-worker.mjs') {
  const seen = new Set()
  const queue = [path.resolve(root, entry)]
  while (queue.length) {
    const file = queue.shift()
    if (seen.has(file) || !fs.existsSync(file)) continue
    seen.add(file)
    const text = fs.readFileSync(file, 'utf8')
    for (const re of [IMPORT_RE, DYN_IMPORT_RE, EXPORT_FROM_RE]) {
      re.lastIndex = 0
      let m
      while ((m = re.exec(text))) queue.push(path.resolve(path.dirname(file), m[1]))
    }
  }
  const rel = [...seen].map((f) => path.relative(root, f).split(path.sep).join('/'))
  return [...new Set([...rel, ...ALWAYS])].sort()
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv.includes('--root') ? process.argv[process.argv.indexOf('--root') + 1] : DEFAULT_ROOT
  console.log(workerDependencyTree(root).join('\n'))
}
