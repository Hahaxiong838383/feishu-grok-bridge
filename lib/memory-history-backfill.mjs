/**
 * 用户聊天历史 → 长期记忆增量补偿。
 *
 * 历史正文只在执行机本地读取并交给 capture；ledger 只保存事件哈希，不保存正文。
 * 已处理但“不值得记”的交换也会记账，避免每轮巡检反复消耗 LLM。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

const DEFAULT_USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
const DEFAULT_MEMORY_ROOT = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory'

function exchangeHash(exchange) {
  return crypto
    .createHash('sha256')
    .update(`${exchange.at}\0${exchange.userText}\0${exchange.replyText}`)
    .digest('hex')
    .slice(0, 24)
}

async function readRows(file) {
  try {
    const raw = await fs.readFile(file, 'utf8')
    return raw
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line)
        } catch {
          return null
        }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

export async function loadHistoryExchanges(uid, { usersRoot = DEFAULT_USERS_ROOT, limit = 0 } = {}) {
  const dir = path.join(usersRoot, uid, 'workspace', '.chat-history')
  let files = []
  try {
    files = (await fs.readdir(dir)).filter((name) => name.endsWith('.jsonl'))
  } catch {
    return []
  }
  const exchanges = []
  for (const name of files) {
    const rows = await readRows(path.join(dir, name))
    let pending = null
    for (const row of rows) {
      if (row.role === 'user' && row.text) {
        pending = row
      } else if (row.role === 'assistant' && row.text && pending) {
        exchanges.push({
          userText: String(pending.text),
          replyText: String(row.text),
          at: String(row.at || pending.at || ''),
        })
        pending = null
      }
    }
  }
  exchanges.sort((a, b) => a.at.localeCompare(b.at))
  const max = Math.max(0, Number(limit) || 0)
  return max > 0 ? exchanges.slice(-max) : exchanges
}

async function loadLedger(file) {
  try {
    const data = JSON.parse(await fs.readFile(file, 'utf8'))
    return new Set(Array.isArray(data.processed) ? data.processed : [])
  } catch {
    return new Set()
  }
}

async function saveLedger(file, processed) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp.${process.pid}`
  const body = JSON.stringify({
    updatedAt: new Date().toISOString(),
    processed: [...processed].slice(-5_000),
  })
  await fs.writeFile(tmp, body, { mode: 0o600 })
  await fs.rename(tmp, file)
}

export async function backfillMemoryFromHistory(uid, {
  capture,
  usersRoot = DEFAULT_USERS_ROOT,
  memoryRoot = DEFAULT_MEMORY_ROOT,
  limit = 30,
  log = () => {},
} = {}) {
  if (typeof capture !== 'function') throw new TypeError('capture is required')
  const ledgerFile = path.join(memoryRoot, uid, 'history-backfill.json')
  const processed = await loadLedger(ledgerFile)
  const exchanges = await loadHistoryExchanges(uid, { usersRoot })
  const pending = exchanges.filter((exchange) => !processed.has(exchangeHash(exchange)))
  const batch = pending.slice(-Math.max(1, Number(limit) || 30))
  let checked = 0
  let written = 0
  const skipped = {}
  for (const exchange of batch) {
    const key = exchangeHash(exchange)
    const result = await capture(uid, {
      userText: exchange.userText,
      replyText: exchange.replyText,
      log,
    })
    checked += 1
    written += Number(result?.written || 0)
    const reason = String(result?.skipped || '')
    if (reason) skipped[reason] = (skipped[reason] || 0) + 1
    if (reason !== 'error' && reason !== 'no-target') processed.add(key)
  }
  if (checked) await saveLedger(ledgerFile, processed)
  return { checked, written, skipped, available: exchanges.length }
}
