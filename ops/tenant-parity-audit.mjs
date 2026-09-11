#!/usr/bin/env node
/**
 * 全租户能力对等巡检（2026-07-30 立，川哥要「新增用户也要生效」）。
 *
 * 为什么需要：今天这些缺口全是人工 grep 才发现的——
 *   ① 某用户 23 个 fork 里两个关键 skill 冻在旧版（fork 跟随被记账落后卡死）
 *   ② kimi 引擎用户走的是另一条 harness 腿，托管块少了一条铁律
 *   ③ 某个 skill 因正文含内网地址被装前复扫永久拒收，卡了 5 天没人知道
 * 三者共同点：**零报错、纯静默**，只有逐户逐项对账才看得见。
 *
 * 本脚本对**每个登记用户**断言四件事，任一不过即列为 LAG：
 *   A 托管块：grok → <userRoot>/.grok/AGENTS.md；kimi/omp → workspace/AGENTS.md
 *     必须含当前平台铁律指纹（用 --marker 传，默认查多行传参那条）
 *   B L0 skill 落盘：manifest 记录的 sha == 控制面 sha（每个 platform skill）
 *   C 附件：manifest 的 refs 指纹与控制面 refsSha 一致
 *   D L2 fork 跟随：fork 正文 == 源 sha 为一致；不一致时分三类（lib/tenant-parity-classify.mjs）：
 *     frozen（仍等于记录的原版 sha = 跟随失效，进 lags）/ shell（正文不到共享版 30% = 疑似空壳遮蔽，进 lags）/
 *     personalized（合法 L2 个性化，进 notes 只报告）。2026-09-11 前一律「需人工判定」。
 *
 * 只读，不改任何东西。退出码：0 全绿 / 1 有 LAG（便于挂 timer + 告警）。
 *
 * 用法（dev198，bridge 仓根目录）：
 *   set -a; . ./.env; set +a
 *   node ops/tenant-parity-audit.mjs [--marker '给命令行传多行文本'] [--json]
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { ACTIONABLE_FORK_KINDS, classifyForkBody, describeForkClass, recordedForkSourceSha } from '../lib/tenant-parity-classify.mjs'

const USERS_JSON = process.env.H_USERS_FILE || '/srv/h-platform/users.json'
const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
const MANIFEST = process.env.H_SKILLS_MANIFEST || '/srv/h-platform/.skills-manifest.json'
const SHARED = process.env.H_SHARED_ROOT || '/srv/h-platform/shared'
const BASE = process.env.H_CONTROL_URL
const TOKEN = process.env.H_CONTROL_TOKEN

const argv = process.argv.slice(2)
const markerIdx = argv.indexOf('--marker')
const MARKER = markerIdx >= 0 ? argv[markerIdx + 1] : '给命令行传多行文本'
const asJson = argv.includes('--json')

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))

async function control(pathname) {
  if (!BASE || !TOKEN) throw new Error('缺 H_CONTROL_URL / H_CONTROL_TOKEN（先 source .env）')
  const res = await fetch(`${BASE.replace(/\/$/, '')}${pathname}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    signal: AbortSignal.timeout(20_000),
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`)
  return data
}

function agentsFileFor(uid, engine) {
  const root = path.join(USERS_ROOT, uid)
  // grok/xai 走 memory-routing → .grok/AGENTS.md；kimi/omp 走 omp-harness → workspace/AGENTS.md
  return /^(kimi|glm|zhipu|minimax|omp)/i.test(String(engine || ''))
    ? path.join(root, 'workspace', 'AGENTS.md')
    : path.join(root, '.grok', 'AGENTS.md')
}

const rows = []
let lagTotal = 0
let noteTotal = 0

const usersRaw = readJson(USERS_JSON)
const users = Array.isArray(usersRaw) ? usersRaw : usersRaw.users || Object.values(usersRaw)
const remote = await control('/internal/skills')
const remoteByKey = new Map(remote.skills.map((s) => [s.key, s]))
const manifest = (() => {
  try {
    return readJson(MANIFEST).installed || {}
  } catch {
    return {}
  }
})()

// ---- B/C：共享层（platform）落盘与附件，对全体用户共同生效，只查一次 ----
const platformLags = []
for (const s of remote.skills) {
  if (s.layer !== 'platform') continue
  const inst = manifest[s.key]
  if (!inst) {
    platformLags.push(`${s.key}: 未装（manifest 无记录）`)
    continue
  }
  if (inst.sha256 !== s.sha256) {
    platformLags.push(`${s.key}: 正文落后（装 ${String(inst.sha256).slice(0, 8)} ≠ 控制面 ${s.sha256.slice(0, 8)}）`)
    continue
  }
  const file = path.join(SHARED, 'skills', s.name, 'SKILL.md')
  try {
    if (sha256(fs.readFileSync(file)) !== s.sha256) platformLags.push(`${s.key}: 落盘文件与控制面不一致`)
  } catch {
    platformLags.push(`${s.key}: 落盘文件缺失 ${file}`)
  }
  const wantRefs = s.refsSha ?? null
  const haveRefs = inst.refsSha ?? null
  if (wantRefs !== haveRefs) {
    platformLags.push(`${s.key}: 附件指纹不一致（装 ${String(haveRefs).slice(0, 8)} ≠ 控制面 ${String(wantRefs).slice(0, 8)}）`)
  }
}

// 共享版正文长度（空壳判定用）：同一源 skill 只取一次
const sourceLengthCache = new Map()
async function sourceLength(srcKey) {
  if (sourceLengthCache.has(srcKey)) return sourceLengthCache.get(srcKey)
  let length = 0
  try {
    const full = await control(`/internal/skill?key=${encodeURIComponent(srcKey)}`)
    length = String(full?.skill?.content || '').length
  } catch {
    length = 0 // 拿不到就不判空壳（classifyForkBody 对 srcLength=0 不判 shell）
  }
  sourceLengthCache.set(srcKey, length)
  return length
}

// ---- A/D：逐用户 ----
for (const u of users) {
  const uid = String(u.uid || '')
  if (!uid) continue
  const lags = []
  const notes = []
  const items = []

  // A 托管块
  const af = agentsFileFor(uid, u.engine)
  try {
    if (!fs.readFileSync(af, 'utf8').includes(MARKER)) lags.push(`托管块缺铁律「${MARKER}」（${af}）`)
  } catch {
    lags.push(`托管块文件缺失 ${af}`)
  }

  // D fork 跟随
  for (const [key, s] of remoteByKey) {
    if (s.layer !== `user:${uid}`) continue
    const full = await control(`/internal/skill?key=${encodeURIComponent(key)}`).catch(() => null)
    if (!full?.skill) {
      lags.push(`${key}: 取正文失败`)
      continue
    }
    // 源 skill 的当前 sha 与历史，从控制面列表取（列表不含 shaHistory 时退化为只比当前）
    const srcKey = s.name
    const src = remoteByKey.get(srcKey)
    if (!src) continue // 没有同名共享版 = 用户自己装的，不参与跟随判定
    const forkBody = full.skill.content
    const stripped = forkBody.replace(/^(---\r?\n[\s\S]*?\r?\n?---[ \t]*\r?\n?)?(<!--\r?\n复制自 H 平台共享 skill[\s\S]*?-->\r?\n?)/, '$1')
    const bodySha = sha256(Buffer.from(stripped, 'utf8'))
    if (bodySha !== src.sha256) {
      const ctx = {
        bodySha,
        srcSha: src.sha256,
        recordedSourceSha: recordedForkSourceSha(forkBody),
        forkLength: stripped.length,
        srcLength: await sourceLength(srcKey),
      }
      const kind = classifyForkBody(ctx)
      const text = describeForkClass(key, kind, ctx)
      items.push({ key, kind, bodySha: bodySha.slice(0, 8), srcSha: src.sha256.slice(0, 8), text })
      if (ACTIONABLE_FORK_KINDS.has(kind)) lags.push(text)
      else notes.push(text)
    }
    // E fork 的**附件**要跟随共享版：fork 只复制正文，附件属共享资源。
    // 2026-07-30 实测某用户 144 个附件里有 1 个停在旧版（当晚重写过的模板），
    // 只查正文发现不了——Bot 顺着链接读到旧模板，不报错、只是照旧版做。
    const forkDir = path.join(USERS_ROOT, uid, '.grok', 'skills', s.name)
    const sharedDir = path.join(SHARED, 'skills', s.name)
    const walk = (dir, rel = '') => {
      const out = []
      let entries = []
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return out
      }
      for (const e of entries) {
        const r = rel ? `${rel}/${e.name}` : e.name
        if (e.isSymbolicLink()) continue
        if (e.isDirectory()) out.push(...walk(path.join(dir, e.name), r))
        else if (e.isFile() && r !== 'SKILL.md') out.push(r)
      }
      return out
    }
    for (const rel of walk(sharedDir)) {
      let want
      try {
        want = sha256(fs.readFileSync(path.join(sharedDir, rel)))
      } catch {
        continue
      }
      let have = null
      try {
        have = sha256(fs.readFileSync(path.join(forkDir, rel)))
      } catch {
        have = null
      }
      if (have !== want) {
        lags.push(`${key}: 附件 ${rel} ${have ? '内容落后' : '缺失'}（应随共享版更新）`)
      }
    }
  }

  if (lags.length) lagTotal += 1
  if (notes.length) noteTotal += 1
  rows.push({ uid, engine: u.engine || '', bot: u.botName || u.name || '', lags, notes, items })
}

if (asJson) {
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), marker: MARKER, platformLags, users: rows }, null, 2))
} else {
  console.log(`== 全租户能力对等巡检（marker: ${MARKER}）==`)
  console.log(`\n【共享层 platform】${platformLags.length ? `${platformLags.length} 项落后` : '全部一致 ✓'}`)
  for (const l of platformLags) console.log('  !', l)
  console.log(`\n【逐用户】共 ${rows.length} 人，${lagTotal} 人有待办项，${noteTotal} 人有个性化增量（只报告）`)
  for (const r of rows) {
    if (!r.lags.length) {
      console.log(`  ✓ ${r.uid.padEnd(16)} ${String(r.engine).padEnd(6)} ${r.bot}${r.notes.length ? `（个性化 ${r.notes.length} 项，只报告）` : ''}`)
    } else {
      console.log(`  ! ${r.uid.padEnd(16)} ${String(r.engine).padEnd(6)} ${r.bot}`)
      for (const l of r.lags) console.log(`      - ${l}`)
    }
    for (const n of r.notes) console.log(`      · ${n}`)
  }
  console.log(`\n结论：${platformLags.length || lagTotal ? '有落后项，见上' : '全平台对等 ✓'}`)
}

process.exitCode = platformLags.length || lagTotal ? 1 : 0
