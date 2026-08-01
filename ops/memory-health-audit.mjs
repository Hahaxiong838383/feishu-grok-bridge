#!/usr/bin/env node
/**
 * 全租户记忆系统巡检（CLI 外壳）。
 *
 * **判据不在这里** —— 全部来自 lib/memory-health.mjs，与 bridge 推给控制面
 * 界面的健康数据同源。两份判据必然漂移，而漂移的那份会凭空造出假故障：
 * 2026-08-01 我拿 grok 判据查 kimi 用户，一次"发现"三个故障还建议挂起人家。
 *
 * 用法：
 *   node ops/memory-health-audit.mjs             # 人类可读
 *   node ops/memory-health-audit.mjs --json      # 给控制面/CI 消费
 *   node ops/memory-health-audit.mjs --uid u-x   # 只查一个
 *
 * 退出码：0 全绿 / 1 有租户不达标 / 2 巡检自身失败
 * ⚠️ 别用 `node … | grep` 之后取 $? —— 那是 grep 的退出码，我误读过一次。
 */
import fs from 'node:fs/promises'
import path from 'node:path'

import { checkMemoryHealth, healthSummary, MEMORY_ROOT, USERS_ROOT } from '../lib/memory-health.mjs'
// users.json 的位置走 bridge 的唯一真源（H_USERS_FILE，默认 /srv/h-platform/users.json）。
// ⚠️ 这里原本自己造了个 H_USERS_JSON —— 全仓只有本文件用，而 bridge 认的是
// H_USERS_FILE。于是 Mini 上（.env 里配的正是 H_USERS_FILE）巡检退回 dev198 的默认
// 路径、直接 ENOENT，工具事实上只能在 dev198 跑。判据不能有两份，**配置键同理**。
import { usersFilePath } from '../lib/app-registry.mjs'

const USERS_JSON = usersFilePath()
const SITE = process.env.H_EXECUTION_SITE || 'dev198'

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'))
}

async function auditUser(user, ports) {
  const uid = user.uid
  const site = user.executionSite || 'dev198'
  // 别的站点在跑的用户，这台机上本来就没有实例——不是故障
  if (site !== SITE) {
    return { uid, engine: user.engine, site, skipped: `executionSite=${site}，不在本站` }
  }
  let token = ''
  try {
    token = (await fs.readFile(path.join(MEMORY_ROOT, uid, 'auth.token'), 'utf8')).trim()
  } catch {
    /* 交给 checkMemoryHealth 统一报「无实例」 */
  }
  const h = await checkMemoryHealth(uid, {
    engine: user.engine,
    port: ports[uid],
    token,
    memoryRoot: MEMORY_ROOT,
    usersRoot: USERS_ROOT,
  })
  return { ...h, site }
}

function render(rows) {
  const lines = []
  for (const r of rows) {
    if (r.skipped) {
      lines.push(`  ⏭  ${r.uid.padEnd(16)} ${r.skipped}`)
      continue
    }
    const v = r.vectors || {}
    const eng = r.harness && r.harness !== r.engine ? `${r.engine}→${r.harness}` : String(r.engine)
    lines.push(
      `  ${r.ok ? '✅' : '❌'} ${r.uid.padEnd(16)} ${eng.padEnd(11)} ` +
        `块${r.blocks?.ok ? '✓' : '✗'} MCP${r.mcp?.ok ? '✓' : '✗'} ` +
        `页${r.pagesAll ?? '?'}/latest${r.pagesLatest ?? '?'}${r.crosscheck ? '=磁盘' : ''} ` +
        `向量${v.covered ?? '?'}/${v.latest ?? '?'} ` +
        `检索${r.queryHits ?? '?'}${r.ranked ? '(RRF)' : ''}`,
    )
    if (!r.ok) {
      const s = healthSummary(r)
      lines.push(`       └ ${s.text}`)
      if (r.statusError) lines.push(`       └ status: ${r.statusError}`)
      if (r.queryError) lines.push(`       └ 检索: ${r.queryError}`)
      else if (r.retrievalOk === false) {
        lines.push(`       └ 检索: 库里有 ${r.pagesAll} 页却零命中（作用域或索引异常）`)
      }
      if (r.crosscheck === false) {
        lines.push(`       └ 对撞失败: 服务报 latest=${r.pagesLatest}，直读磁盘=${v.latest}`)
      }
    }
  }
  return lines.join('\n')
}

async function main() {
  const argv = process.argv.slice(2)
  const asJson = argv.includes('--json')
  const only = argv.includes('--uid') ? argv[argv.indexOf('--uid') + 1] : ''

  const [cfg, ports] = await Promise.all([
    readJson(USERS_JSON),
    readJson(path.join(MEMORY_ROOT, 'ports.json')),
  ])
  let users = Array.isArray(cfg.users) ? cfg.users : []
  if (only) users = users.filter((u) => u.uid === only)
  if (!users.length) {
    console.error(only ? `未找到用户 ${only}` : 'users.json 里没有用户')
    return 2
  }

  const rows = []
  for (const u of users) rows.push(await auditUser(u, ports))

  const checked = rows.filter((r) => !r.skipped)
  const bad = checked.filter((r) => !r.ok)

  if (asJson) {
    console.log(
      JSON.stringify(
        { site: SITE, total: rows.length, checked: checked.length, bad: bad.length, rows },
        null,
        1,
      ),
    )
  } else {
    console.log(`\n记忆系统巡检 · site=${SITE} · ${checked.length} 个在本站（共 ${rows.length}）\n`)
    console.log(render(rows))
    console.log(`\n结果：${checked.length - bad.length}/${checked.length} 达标${bad.length ? `，${bad.length} 个待处理` : ''}\n`)
  }
  return bad.length ? 1 : 0
}

// 末尾用 exitCode 而不是 process.exit：后者在 stdout 是管道时会腰斩未 flush 的输出
main().then(
  (code) => {
    process.exitCode = code
  },
  (err) => {
    console.error('巡检自身失败:', err?.stack || err)
    process.exitCode = 2
  },
)
