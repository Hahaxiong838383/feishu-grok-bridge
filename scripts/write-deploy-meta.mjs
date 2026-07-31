#!/usr/bin/env node
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadDeployMeta, writeDeployMeta } from '../lib/deploy-meta.mjs'

function parseArgs(argv) {
  const out = { root: process.cwd(), dirty: false, check: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--root') out.root = argv[++index]
    else if (arg === '--commit') out.commit = argv[++index]
    else if (arg === '--branch') out.branch = argv[++index]
    else if (arg === '--source-host') out.sourceHost = argv[++index]
    else if (arg === '--dirty') out.dirty = true
    else if (arg === '--check') out.check = true
    else throw new Error(`未知参数：${arg}`)
  }
  return out
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv)
  if (args.check) {
    const current = await loadDeployMeta(args.root)
    if (!current.available) throw new Error(`部署元数据不可用：${current.reason}`)
    return current
  }
  if (!args.commit || !args.branch || !args.sourceHost) {
    throw new Error('必须提供 --commit、--branch、--source-host')
  }
  return writeDeployMeta(args.root, args)
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  try {
    const result = await main()
    console.log(JSON.stringify(result))
  } catch (error) {
    console.error(`deploy meta failed: ${String(error?.message || error).slice(0, 200)}`)
    process.exit(1)
  }
}
