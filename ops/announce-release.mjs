#!/usr/bin/env node
// 上线公告触发器：部署验收通过后跑一次，把「这个契约版本有没有要公告的」
// 从人的记忆里搬到仓库里。没有清单文件就静默退 0，什么都不发。
//
// 为什么读 healthz 而不是读仓库里的 BOT_BEHAVIOR_CONTRACT_VERSION：
// 仓库里的值只说明"代码写成什么样"，healthz 的值才说明"线上真在跑什么"。
// 两者不一致 = 部署没生效，这时候绝不能发公告——公告说的功能用户根本还用不上。
//
// 用法（在 dev198 上跑，它有全树 + 控制面凭据）：
//   node --env-file=.env ops/announce-release.mjs --health-url http://127.0.0.1:18765/healthz
// 退出码：0=已发布或无需发布；1=发布失败；2=用法/前置条件错误

import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BOT_BEHAVIOR_CONTRACT_VERSION } from '../lib/bot-behavior-contract.mjs'
import { MANIFEST_DIR, manifestFileName, validateManifest, toPublishPayload } from '../control-plane/lib/release-manifest.mjs'
import { createAnnouncementPublisher } from '../lib/announcement-publisher.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function arg(name, fallback = '') {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] || fallback : fallback
}
function fail(code, message) {
  console.error(message)
  process.exit(code)
}
function emit(payload) {
  console.log(JSON.stringify(payload))
}

const healthUrl = arg('--health-url', 'http://127.0.0.1:18765/healthz')
const dryRun = process.argv.includes('--dry-run')

// ── 1. 线上契约版本（部署真值，不信仓库）──────────────────────────────
let live
try {
  const response = await fetch(healthUrl, { signal: AbortSignal.timeout(10_000) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  live = await response.json()
} catch (error) {
  fail(2, `cannot read live contract version from ${healthUrl}: ${String(error?.message || error).slice(0, 120)}`)
}

const liveVersion = String(live?.behaviorContractVersion || '')
if (!liveVersion) fail(2, 'healthz has no behaviorContractVersion')

// 线上和仓库不一致 = 这次部署没真正生效。发公告等于对用户撒谎，直接红灯。
if (liveVersion !== BOT_BEHAVIOR_CONTRACT_VERSION) {
  fail(2, `live contract ${liveVersion} != repo ${BOT_BEHAVIOR_CONTRACT_VERSION} — deploy did not take effect, refusing to announce`)
}

// ── 2. 查清单：没有就静默不发 ────────────────────────────────────────
const manifestPath = path.join(REPO_ROOT, MANIFEST_DIR, manifestFileName(liveVersion))
let rawText
try {
  rawText = await fs.readFile(manifestPath, 'utf8')
} catch (error) {
  if (error?.code === 'ENOENT') {
    emit({ ok: true, contractVersion: liveVersion, published: 0, reason: 'no manifest for this contract version' })
    process.exit(0)
  }
  fail(2, `cannot read manifest: ${String(error?.message || error).slice(0, 120)}`)
}

let entries
try {
  entries = validateManifest(JSON.parse(rawText), liveVersion)
} catch (error) {
  // 清单写坏了必须红灯：一份坏清单静默跳过，等于这次上线的公告永远丢了
  fail(2, `manifest invalid: ${String(error?.message || error).slice(0, 200)}`)
}

// ── 3. 凭据：只在**确实有东西要发**时才要求，缺了就红灯 ──────────────
// 发布这一棒已拆到 lib/announcement-publisher.mjs（P1），本文件只剩「什么时候发、发什么」。
let publisher
try {
  publisher = createAnnouncementPublisher({
    baseUrl: process.env.H_CONTROL_URL,
    token: process.env.H_CONTROL_TOKEN,
    dryRun,
  })
} catch {
  fail(2, `manifest has ${entries.length} announcement(s) but H_CONTROL_URL/H_CONTROL_TOKEN are missing`)
}

// ── 4. 逐条发布。同 id 同内容幂等；同 id 异内容 409，属于要人看的冲突 ──
const payloads = []
for (const entry of entries) {
  try {
    payloads.push(toPublishPayload(entry, liveVersion))
  } catch (error) {
    fail(2, `manifest invalid: ${String(error?.message || error).slice(0, 200)}`)
  }
}
let results
try {
  results = await publisher.publishAll(payloads)
} catch (error) {
  // publisher 已保证错误信息里不含响应体与 token
  fail(1, String(error?.message || error).slice(0, 200))
}
if (dryRun) {
  // 输出形状必须与重构前逐字一致：dry-run 条目**不带 created 字段**。
  // publisher 为了 API 一致性会填 created:false，留着会让下面的 idempotent
  // 从 0 变成 N——一个只在 dry-run 里出现、且看起来像"真发过"的假数字。
  results = results.map(({ created, ...rest }, i) => ({
    ...rest,
    hasAction: Boolean(payloads[i]?.actionUrl),
  }))
}

emit({
  ok: true,
  contractVersion: liveVersion,
  published: results.filter((r) => r.created).length,
  idempotent: results.filter((r) => r.created === false).length,
  dryRun,
  results,
})
