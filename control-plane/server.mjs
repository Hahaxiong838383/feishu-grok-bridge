#!/usr/bin/env node
/**
 * h-control · H 平台控制面（aliyun-hk, ai.kidshub.cn 反代 127.0.0.1:18790）
 *
 * P1.5/P1.6：dashboard v0（magic link 登录）+ BYOS device-flow OAuth（xAI/Kimi）
 * + AES vault + token-manager keep-warm + 执行面内部 API。
 *
 * 铁律：
 *  - refresh_token 永不离开本机（/internal/creds 只下发 access）。
 *  - owner 凭据不进 vault，本服务永不触碰。
 *  - secret 全部来自 .env / .vault-key，不入 git。
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import QRCode from 'qrcode'
import { createAppPlacementStore } from './lib/app-placement-store.mjs'
import { inspectArchitectureDrift } from './lib/architecture-drift.mjs'
import { createArchitectureHistoryStore } from './lib/architecture-history-store.mjs'
import { buildArchitectureSnapshot } from './lib/architecture-snapshot.mjs'
import { grokCliJobs } from './lib/grok-cli-jobs.mjs'
import { createBotStore } from './lib/bot-store.mjs'
import { createCompanyOntologyApprovalStore } from './lib/company-ontology-approval-store.mjs'
import { createDigestStore } from './lib/digest-store.mjs'
import { createMemoryManageStore } from './lib/memory-manage-store.mjs'
import { createOrphanRecoveryStore } from './lib/orphan-recovery-store.mjs'
import { createReleaseAnnouncementStore } from './lib/release-announcement-store.mjs'
import { createAnnouncementTemplateLoader } from './lib/announcement-template-loader.mjs'
import { renderTemplate } from './lib/announcement-template.mjs'
import { createIncidentWatcher, resolveIncidentGate } from './lib/incident-watcher.mjs'
import { atomicWriteJson } from './lib/file-mutation-queue.mjs'
import { createRuntimeMetricsStore, summarizeRuntimeStatus } from './lib/runtime-metrics-store.mjs'
import { createRuntimeReleaseProvenanceInspector } from './lib/runtime-release-provenance.mjs'
import { createFlows } from './lib/flows.mjs'
import {
  adminLoginPage,
  adminPage,
  companyOntologyLoginPage,
  dashboardPage,
  errorPage,
  landingPage,
  registerPage,
  scopeImportHelperPage,
} from './lib/html.mjs'
import { createScopeImportStore } from './lib/scope-import-store.mjs'
import { canRunAntigravity } from './lib/antigravity-execution.mjs'
import { createGrokMode, grokModeEnabled } from './lib/grok-mode.mjs'
import { createAntigravityEngine } from './lib/antigravity-engine.mjs'
import { acceptCatalogReadback, readSeatCatalog } from './lib/antigravity-catalog.mjs'
import { createAgyLoginSeats } from './lib/antigravity-login-seats.mjs'
import { createLoginHandoff } from './lib/antigravity-login-handoff.mjs'
import { H_ADDONS_REV, fetchBotProfile } from './lib/feishu-register.mjs'
import {
  diffModelIds,
  discoverEndpointModels,
  endpointBindingAllowed,
  normalizeContextWindow,
  resolveChannelSwitch,
  resolveEndpointGate,
  resolveEndpointModel,
  validateEndpointUrl,
} from './lib/grok-endpoint.mjs'
import { createOwnerEndpointStore } from './lib/owner-endpoint-store.mjs'
import { ENGINES, PROVIDERS, discoverModels, sanitizeEngine, validateProviderKey } from './lib/providers.mjs'
import {
  landSubState,
  markNeedRebind,
  migrateVaultToPersons,
  readMergedCreds,
  subStateFor,
  vaultKeyFor,
} from './lib/person-subs.mjs'
import {
  buildApplyUrl,
  buildAuthorizeUrl,
  deptNameToOrgSlug,
  exchangeCode,
  readIdentityViaTenant,
  readIdentityViaUserToken,
  readUnionId,
} from './lib/feishu-identity.mjs'
import { createRegisterFlows } from './lib/register-flows.mjs'
import { loadReminderGrants, resolveReminderRecipient } from './lib/reminder-grants.mjs'
import { createSessions } from './lib/session.mjs'
import { publishPlatformSkill } from './lib/skills-publish.mjs'
import { createSkillsStore } from './lib/skills-store.mjs'
import { createSkillRevisionsStore } from './lib/skill-revisions-store.mjs'
import { createSkillRefsStore, REFS_LIMITS } from './lib/skill-refs-store.mjs'
import { createStore } from './lib/store.mjs'
import { createTokenManager } from './lib/token-manager.mjs'
import { createTunnelProbe } from './lib/tunnel-probe.mjs'
import { createVault, loadVaultKey } from './lib/vault.mjs'
import { H_VERSION } from './lib/version.mjs'
import {
  collectCompanyOntologyStatus,
  companyOntologyDashboardPage,
} from './lib/company-ontology-dashboard.mjs'
import {
  DAILY_SCHEDULE_CAP,
  ONCE_SCHEDULE_CAP,
  countActiveSchedules,
  newDailySchedule,
  newOnceSchedule,
  publicSchedule,
  defaultExpectDelivery,
  normalizeExpectDelivery,
  scheduleCapError,
  scheduleDefinitionHashInput,
} from './lib/schedule-contract.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

async function loadEnvFile(file) {
  try {
    const text = await fs.readFile(file, 'utf8')
    for (const line of text.split('\n')) {
      const t = line.trim()
      if (!t || t.startsWith('#')) continue
      const i = t.indexOf('=')
      if (i <= 0) continue
      const k = t.slice(0, i).trim()
      let v = t.slice(i + 1).trim()
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1)
      }
      if (process.env[k] === undefined) process.env[k] = v
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
}

async function loadSharedPrivacyPatterns(file) {
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8'))
    return (Array.isArray(raw?.leakPatterns) ? raw.leakPatterns : []).flatMap((entry) => {
      if (!Array.isArray(entry) || entry.length < 3) return []
      try {
        return [[new RegExp(String(entry[0]), String(entry[1] || '')), String(entry[2]).slice(0, 80)]]
      } catch {
        return []
      }
    })
  } catch (err) {
    if (err.code !== 'ENOENT') log('shared skill privacy terms load fail', String(err.message || err).slice(0, 120))
    return []
  }
}

function log(...args) {
  console.log(`[${new Date().toISOString()}]`, ...args.map(String))
}

/**
 * 出站字段截断。原本是 /internal/context-report 处理块里的局部 const，
 * 结果同名调用出现在别的路由块里就是 ReferenceError——只在那条路由被真正
 * 请求时才炸，语法检查和源码断言都看不见（2026-08-05 /api/model-state 恒 500）。
 * 纯函数、无自由变量，提到模块作用域后语义与原局部实现逐字相同。
 */
function cap(v, n) {
  return v == null ? null : String(v).slice(0, n)
}

function json(res, code, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function html(res, code, body, headers = {}) {
  res.writeHead(code, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  })
  res.end(body)
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      if (!chunks.length) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('invalid json'))
      }
    })
    req.on('error', reject)
  })
}

/**
 * 多源市场搜索（服务端代理：浏览器有 CORS 且不引前端依赖）。管理台+用户共用。
 *  - skills.sh：/api/search，结果给 source(owner/repo)+skillId → 走候选路径解析
 *  - ClaudeSkills.info：/api/skills 全量，每条带 repo_url（GitHub tree 格式，
 *    正是 resolveImportUrl 已支持的）+ stars → **白名单零扩展**直接可装
 * 单源失败不影响另一源（Promise.allSettled）。
 */
async function marketSearch(qRaw, log, skillsStore) {
  const q = String(qRaw || '').trim().slice(0, 80)
  if (!q) return { ok: false, code: 400, error: '搜索词为空' }
  const lower = q.toLowerCase()

  const fromSkillsSh = async () => {
    const r = await fetch(`https://skills.sh/api/search?q=${encodeURIComponent(q)}`, {
      signal: AbortSignal.timeout(10_000),
    })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const d = await r.json()
    return (Array.isArray(d?.skills) ? d.skills : []).slice(0, 10).map((s) => ({
      hub: 'skills.sh',
      skillId: String(s.skillId || '').slice(0, 64),
      source: String(s.source || '').slice(0, 128),
      repoUrl: '',
      summary: '',
      metric: Number(s.installs) || 0,
      metricLabel: '装',
    }))
  }

  const fromClaudeSkills = async () => {
    // 走 store 的带缓存 + content-length 上限的目录读取（每次搜索整包拉 = 放大面）
    const list = await skillsStore.claudeSkillsCatalog()
    return list
      .filter((s) => {
        const hay = `${s.slug || ''} ${s.name || ''} ${s.summary || ''} ${(s.categories || []).join(' ')} ${(s.tags || []).join(' ')}`.toLowerCase()
        return hay.includes(lower)
      })
      .sort((a, b) => (Number(b.stars) || 0) - (Number(a.stars) || 0))
      .slice(0, 10)
      .map((s) => ({
        hub: 'ClaudeSkills',
        skillId: String(s.slug || '').slice(0, 64),
        source: '',
        repoUrl: String(s.repo_url || '').slice(0, 300),
        summary: String(s.summary || '').slice(0, 160),
        metric: Number(s.stars) || 0,
        metricLabel: '★',
      }))
      .filter((s) => s.repoUrl)
  }

  const settled = await Promise.allSettled([fromSkillsSh(), fromClaudeSkills()])
  const results = []
  const failed = []
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') results.push(...s.value)
    else {
      failed.push(i === 0 ? 'skills.sh' : 'ClaudeSkills')
      log('skill-search source fail', i === 0 ? 'skills.sh' : 'claudeskills', String(s.reason?.message || s.reason).slice(0, 80))
    }
  })
  if (!results.length && failed.length === 2) {
    return { ok: false, code: 502, error: '市场搜索超时或不可达，稍后再试' }
  }
  // 交替排列两源结果，避免一家刷屏
  const sh = results.filter((r) => r.hub === 'skills.sh')
  const cs = results.filter((r) => r.hub !== 'skills.sh')
  const mixed = []
  for (let i = 0; i < Math.max(sh.length, cs.length); i++) {
    if (cs[i]) mixed.push(cs[i])
    if (sh[i]) mixed.push(sh[i])
  }
  return { ok: true, results: mixed.slice(0, 14), partial: failed }
}

/**
 * skills 装/删/批的统一处理（管理台 + 用户 dashboard 共用）。
 * actor='admin' 可操作任意层与批准；actor='user' 由调用方强制 layer=user:<uid>，
 * remove 只允许删自己命名空间的 key，approve 拒绝。
 */
async function handleSkillMutation(skillsStore, body, { layer, actor, uid = null, log }) {
  const action = body.action
  // 归属：管理台装的记 'admin'，用户装的记 uid。管理台「归属」筛选靠它区分
  // 「我创建的」与「用户自建」——不能拿层级代替（部门负责人也能发 org 层）。
  const createdBy = actor === 'admin' ? 'admin' : uid || null
  if (action === 'add-url') {
    // multica 式：贴任意来源家族 URL → 解析 raw + 建议名 → 安全门入库
    const rs = await skillsStore.resolveImportUrl(String(body.url || ''))
    if (!rs.ok) return { ok: false, error: rs.error }
    const name = String(body.name || '').trim() || rs.suggestedName || ''
    if (!name) return { ok: false, error: '无法从链接推断名称，请在「名称」里手动填一个' }
    const r = await skillsStore.add({ name, url: rs.url, layer, origin: rs.origin, createdBy })
    if (!r.ok) return { ok: false, error: r.error }
    log(`${actor} skill add-url`, r.key, rs.origin.type)
    return { ok: true, status: r.skill.status, name: r.skill.name, key: r.key }
  }
  if (action === 'add-from-market') {
    // 两种市场结果：ClaudeSkills 直接给 repo_url（GitHub tree）；skills.sh 给
    // source(owner/repo)+skillId 需候选路径解析。两条路最终都归一到 raw URL。
    const skillId = String(body.skillId || '').trim()
    const repoUrl = String(body.repoUrl || '').trim()
    let rawUrl = ''
    let origin = null
    if (repoUrl) {
      // **不信前端传的 repoUrl**：回 ClaudeSkills 目录按 skillId 复查其登记的
      // repo_url。前端被改 / 中间人换包 → 这一步就挡掉（供应链身份校验）。
      const v = await skillsStore.verifyClaudeSkill(skillId)
      if (!v.ok) return { ok: false, error: v.error }
      const rs = await skillsStore.resolveImportUrl(v.repoUrl)
      if (!rs.ok) return { ok: false, error: rs.error }
      rawUrl = rs.url
      origin = { type: 'claudeskills', sourceUrl: v.repoUrl }
    } else {
      const source = String(body.source || '').trim()
      const rs = await skillsStore.resolveMarketUrl(source, skillId)
      if (!rs.ok) return { ok: false, error: rs.error }
      rawUrl = rs.url
      origin = { type: 'skills_sh', sourceUrl: `https://skills.sh/${source}/${skillId}` }
    }
    const r = await skillsStore.add({ name: skillId, url: rawUrl, layer, origin, createdBy })
    if (!r.ok) return { ok: false, error: r.error }
    log(`${actor} skill add-from-market`, r.key, origin.type)
    return { ok: true, status: r.skill.status, name: r.skill.name, key: r.key }
  }
  if (action === 'add-content') {
    // 手动创建 / 本地文件导入：内容不经网络，同样过全部安全门（intake）
    const kind = body.kind === 'file' ? 'file' : 'manual'
    const r = await skillsStore.addContent({
      name: String(body.name || '').trim(),
      content: String(body.content || ''),
      layer,
      origin: { type: kind, sourceUrl: String(body.filename || '').slice(0, 120) },
      summaryZh: String(body.summaryZh || ''),
      createdBy,
    })
    if (!r.ok) return { ok: false, error: r.error }
    log(`${actor} skill add-content`, r.key, kind)
    return { ok: true, status: r.skill.status, name: r.skill.name, key: r.key }
  }
  if (action === 'upsert-content') {
    const r = await skillsStore.upsertContent({
      name: String(body.name || '').trim(),
      content: String(body.content || ''),
      layer,
      origin: { type: String(body.originType || 'manual-update'), sourceUrl: String(body.proposalId || '').slice(0, 120) },
      summaryZh: String(body.summaryZh || ''),
      createdBy,
      expectedSha: body.expectedSha,
      revisionMeta: {
        reason: String(body.reason || 'manual-update').slice(0, 80),
        proposalId: String(body.proposalId || '').slice(0, 80),
      },
    })
    if (!r.ok) return { ok: false, code: r.code === 'STALE' ? 409 : 400, error: r.error, currentSha: r.currentSha || '' }
    log(`${actor} skill upsert-content`, r.key, r.changed ? 'changed' : 'unchanged')
    return { ok: true, changed: r.changed, status: r.skill.status, name: r.skill.name, key: r.key, sha256: r.skill.sha256 }
  }
  if (action === 'remove') {
    const key = String(body.key || body.name || '')
    if (actor === 'user' && !key.startsWith(`user:${uid}/`)) {
      return { ok: false, code: 403, error: '只能移除自己的 skill' }
    }
    const r = await skillsStore.remove(key)
    if (!r.ok) return { ok: false, code: 404, error: r.error }
    return { ok: true }
  }
  if (action === 'approve') {
    if (actor !== 'admin') return { ok: false, code: 403, error: '需要管理员' }
    const r = await skillsStore.approve(String(body.key || body.name || ''))
    if (!r.ok) return { ok: false, code: 404, error: r.error }
    return { ok: true }
  }
  return { ok: false, error: 'unknown action' }
}

/**
 * 账号名（uid）自动派生 —— 管理员不再手填。
 *
 * 用 openId 做种子而不是随机数：同一个飞书账号重扫（换机 / 重来一次）必须落到
 * **同一个 uid**，否则会凭空多出一个孤儿账号。飞书 PersonalAgent 与飞书号一一
 * 对应（2026-07-25 实测：川哥重扫返回的仍是原 appId），所以 openId 是稳定主键。
 * openId 缺失时退到 appId，两者都没有才拒绝。
 *
 * uid 只是内部句柄，界面一律显示飞书 Bot 名（user.name）。
 */
function deriveUid(openId, appId) {
  const seed = String(openId || appId || '').trim()
  if (!seed) return ''
  return `u-${crypto.createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 10)}`
}

/**
 * 角色模型（H-P3.3，川哥 2026-07-25 拍板）。
 *
 * 刻意只有三档、不做细粒度 ACL：底层隔离（bwrap `--ro-bind` 挂载 /org）本来
 * 就只有「能看 / 不能看」两态，上层做得再细也落不到实处，20 人规模下维护成本
 * 远超收益。leader 想放权就把人设成本部门 leader。
 */
const ROLES = new Set(['member', 'leader', 'admin'])
function roleOf(user) {
  const r = String(user?.role || 'member')
  return ROLES.has(r) ? r : 'member'
}

/**
 * 该用户能不能往这个层发布 / 审批。
 * - member：只能动自己的个人层
 * - leader：加上**本部门**的公司部门层（别的部门不行）
 * - admin：全部
 */
function canWriteLayer(user, layer) {
  const role = roleOf(user)
  if (role === 'admin') return true
  if (layer === `user:${user.uid}`) return true
  if (role === 'leader' && user.org && layer === `org:${user.org}`) return true
  return false
}

/**
 * 记忆系统健康的白名单净化（执行面 → 公网入口，不可信输入姿态）。
 *
 * ⚠️ 这里**一个判断都不写**。判据与人话措辞的唯一真源是执行面
 * `lib/memory-health.mjs`，控制面部署（/srv/h-control/app）只含 control-plane/，
 * import 不到它 —— 若在这边自己从布尔堆里判「算不算健康」，就等于把判据抄成
 * 第二份。两份判据必然漂移，而漂移的那份会凭空造出假故障（2026-08-01 拿 grok
 * 判据查 kimi 用户，一次造出三个假故障还建议把人挂起，就是这么来的）。
 *
 * 三条净化纪律：
 * ① **三态不许压成两态**：`typeof === 'boolean' ? x : null`。「没检查」和
 *    「检查不通过」在界面上必须能分开说，压成两态就把前者讲成了后者。
 * ② **数值用 typeof 判**，不用 `Number.isFinite(Number(x))` —— `Number(null)`
 *    是 0，会把「读不到」洗成「0 页」，正是本次要根治的那类假象。
 * ③ **不收 `port`**：内部端口号对界面零价值，公网少暴露一个是一个。
 *    token 本身执行面就没放进来（只有 `hasToken` 布尔），这里也不接。
 */
function cleanHealth(h) {
  if (!h || typeof h !== 'object') return null
  const bool3 = (v) => (typeof v === 'boolean' ? v : null)
  const num = (v, max = 999_999) => (typeof v === 'number' ? Math.max(0, Math.min(max, v)) : null)
  const str = (v, max) => (v ? String(v).slice(0, max) : null)
  const LEVELS = ['ok', 'warn', 'error', 'unknown']
  return {
    ok: bool3(h.ok),
    engine: str(h.engine, 24),
    harness: str(h.harness, 24),
    checkedAt: str(h.checkedAt, 32),
    reason: str(h.reason, 200),
    // 执行面算好的一句人话；level 过枚举，未知一律降级 unknown（不猜）
    summary:
      h.summary && typeof h.summary === 'object'
        ? {
            level: LEVELS.includes(String(h.summary.level)) ? String(h.summary.level) : 'unknown',
            text: String(h.summary.text || '').slice(0, 200),
          }
        : null,
    blocks:
      h.blocks && typeof h.blocks === 'object'
        ? {
            ok: bool3(h.blocks.ok),
            file: str(h.blocks.file, 120),
            reason: str(h.blocks.reason, 120),
            missing: (Array.isArray(h.blocks.missing) ? h.blocks.missing : [])
              .slice(0, 12)
              .map((x) => String(x).slice(0, 32)),
          }
        : null,
    mcp:
      h.mcp && typeof h.mcp === 'object'
        ? {
            ok: bool3(h.mcp.ok),
            file: str(h.mcp.file, 120),
            reason: str(h.mcp.reason, 120),
            hasUrl: bool3(h.mcp.hasUrl),
            hasToken: bool3(h.mcp.hasToken), // 布尔，不是 token 本身
          }
        : null,
    service: str(h.service, 120),
    pagesAll: num(h.pagesAll, 9999),
    pagesLatest: num(h.pagesLatest, 9999),
    crosscheck: bool3(h.crosscheck),
    retrievalOk: bool3(h.retrievalOk),
    retrievalProbed: bool3(h.retrievalProbed),
    vectors:
      h.vectors && typeof h.vectors === 'object'
        ? {
            ok: bool3(h.vectors.ok),
            latest: num(h.vectors.latest, 9999),
            covered: num(h.vectors.covered, 9999),
            missing: num(h.vectors.missing, 9999),
            reason: str(h.vectors.reason, 120),
          }
        : null,
  }
}

function bearerOk(req, token) {
  const h = String(req.headers.authorization || '')
  if (!h.startsWith('Bearer ')) return false
  const got = Buffer.from(h.slice(7))
  const want = Buffer.from(token)
  return got.length === want.length && crypto.timingSafeEqual(got, want)
}

async function main() {
  await loadEnvFile(path.join(__dirname, '.env'))
  await loadEnvFile('/srv/h-control/.env')

  const PORT = Number(process.env.PORT || 18790)
  const HOST = process.env.HOST || '127.0.0.1'
  const BASE_URL = (process.env.BASE_URL || 'https://ai.kidshub.cn').replace(/\/$/, '')
  const DATA_DIR = process.env.DATA_DIR || '/srv/h-control/data'
  const REMINDER_GRANTS_FILE = process.env.REMINDER_GRANTS_FILE || path.join(DATA_DIR, 'reminder-recipient-grants.json')
  const ISSUE_TRACKER_URL = String(process.env.H_ISSUE_TRACKER_URL || '').trim()
  const SERVICE_TOKEN = process.env.SERVICE_TOKEN || ''
  const SESSION_SECRET = process.env.SESSION_SECRET || ''
  const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || ''
  const COMPANY_ONTOLOGY_PASSWORD = process.env.COMPANY_ONTOLOGY_PASSWORD || ''
  if (!SERVICE_TOKEN || SERVICE_TOKEN.length < 32) {
    console.error('[fatal] SERVICE_TOKEN missing/short (need >=32 chars) — set it in .env')
    process.exit(2)
  }

  const vaultKey = await loadVaultKey(
    process.env.VAULT_KEY_FILE || path.join(DATA_DIR, '.vault-key'),
  )
  const vault = createVault(path.join(DATA_DIR, 'vault'), vaultKey)
  const store = createStore(path.join(DATA_DIR, 'users.json'), { log })
  await store.load()
  // 晨报送达 watchdog（2026-09-04 方案 A）· 存量 lazy migration：老 schedule 没有
  // expectDelivery 字段，启动时按名称启发补上（晨报/日报类=true）并落盘。幂等
  //（只补缺字段，显式 false 不会被翻回）；不靠人跑脚本，任何站点部署即迁移——
  // 「每个存量租户都吃到」的机械保证。
  {
    let migrated = 0
    for (const u of store.list()) {
      for (const sch of u.schedules || []) {
        if (sch.kind === 'once' || sch.expectDelivery !== undefined) continue
        sch.expectDelivery = defaultExpectDelivery(sch.name)
        migrated += 1
      }
    }
    if (migrated) {
      await store.save()
      log('schedule expectDelivery migrated', `${migrated} 条存量任务已按名称补默认`)
    }
  }
  const releaseAnnouncements = createReleaseAnnouncementStore(
    path.join(DATA_DIR, 'release-announcements.json'),
    { log },
  )
  await releaseAnnouncements.load()
  const appPlacements = createAppPlacementStore(path.join(DATA_DIR, 'app-placement-leases.json'), { log })
  await appPlacements.load()
  const companyOntologyApprovals = createCompanyOntologyApprovalStore(
    path.join(DATA_DIR, 'company-ontology-approval-simulation.json'),
    { log },
  )
  await companyOntologyApprovals.load()
  // Phase C1：存量 uid 级订阅凭据搬 person 条目（幂等；同 provider 多份合一，
  // 消 rotation war——同一个订阅在两个 Bot 各绑一次=两个 refresh 互相吊销）。
  try {
    const mig = await migrateVaultToPersons({ vault, store, providers: ENGINES, log })
    if (mig.moved || mig.dropped) log('person-subs migration', `moved=${mig.moved}`, `cleared=${mig.dropped}`)
  } catch (err) {
    log('person-subs migration error', String(err.message || err).slice(0, 160))
  }
  const sessions = createSessions({ secret: SESSION_SECRET, baseUrl: BASE_URL })
  const loginSeatFor = createAgyLoginSeats(store, process.env.H_AGY_LOGIN_SEATS, process.env.H_AGY_LOGIN_UIDS, log)
  // The verification-only edge serves the native settings and blocks Google's login RPCs.
  const seatVerificationEnabled = process.env.H_AGY_SEAT01_VERIFY === '1'
  const canVerifySeat = seat => seatVerificationEnabled && seat === 'rayman.chen'
  const lookupLoginApp = createLoginHandoff(process.env.H_AGY_LOGIN_APPLICATIONS, BASE_URL)
  const agyAdmissionToken = process.env.H_AGY_ADMISSION_TOKEN || ''
  const flows = createFlows({ vault, store, log })

  // 注册流（公网自助建 Bot）。需 FEISHU_CREDENTIAL_SECRET（与 dev198 同值）加密
  // Bot 凭据，dev198 拉过去直接可解。未配置则注册流禁用（不影响其余功能）。
  const FEISHU_SECRET = process.env.FEISHU_CREDENTIAL_SECRET || ''
  /**
   * 飞书用户授权（OAuth 读部门，路 B）总开关。**默认关**：走这条路要求每个
   * 用户的 Bot 都在开发者后台配了 `redirect_urls` 白名单，没配的话飞书在授权页
   * 就报「redirect_uri 请求不合法」——把用户送进一个报错页比不给入口更糟。
   * 主力是 union_id 接力（路 C，零配置），这条只是补充。
   */
  const FEISHU_AUTHZ_ENABLED = process.env.H_FEISHU_AUTHZ === '1'
  /**
   * grok「URL + API key」端点绑定的灰度门。**默认谁都不开**（川哥 2026-08-08
   * 拍板先只给 owner），代码里没有任何自动放开路径——放开必须改 .env 里的
   * `H_GROK_ENDPOINT_BINDING_UIDS` 并重启。启动时打一行，否则「现在这功能对谁
   * 开着」只能等有人来报问题才知道。
   */
  const ENDPOINT_GATE = resolveEndpointGate()
  log(
    'grok endpoint binding',
    `灰度=${ENDPOINT_GATE.mode}(${ENDPOINT_GATE.reason})`,
    ENDPOINT_GATE.mode === 'list' ? `名单 ${ENDPOINT_GATE.uids.length} 人` : '',
  )
  /**
   * v1.51.0 · Owner Bot 的端点绑定 —— 与租户链完全隔离的独立存储。
   * 入口在管理台（admin 密码后面，不走 ENDPOINT_GATE 灰度门——owner 本人
   * 就是管理员，给自己再设一道 env 名单没有意义）；key 进 vault 键 'owner'。
   */
  const ownerEndpoint = createOwnerEndpointStore(path.join(DATA_DIR, 'owner-endpoint.json'), { log })
  let botStore = null
  let registerFlows = null
  /** appId -> {flow, at}：/au 入口的节流缓存，防连点堆出一串轮询循环。 */
  const upgradeFlowCache = new Map()
  if (FEISHU_SECRET.length >= 32) {
    botStore = createBotStore(path.join(DATA_DIR, 'bot-accounts.json'), FEISHU_SECRET, { log })
    registerFlows = createRegisterFlows({
      botStore,
      log,
      // 授权成功（新建或增量）→ 记下这个 Bot 已授过哪一版 addons。
      // 补授权判定完全靠这个字段：与 H_ADDONS_REV 不一致即"该补了"。
      onGranted: async ({ appId, addonsRev }) => {
        const owner = store.list().find((u) => u.appId === appId)
        if (!owner) return // 新建流程 provision 失败时会走到这，等关联后由管理员补
        // 只有"我们问过他"或"他本来就是别的版本"才推确认卡：新用户刚注册完
        // 就收一张「授权已生效」是噪音，他压根不知道我们在说哪次授权。
        const asked = Boolean(owner.upgradeHint) || Boolean(owner.addonsRev && owner.addonsRev !== addonsRev)
        await store.upsert(owner.uid, {
          addonsRev,
          upgradeHint: null,
          upgradeConfirm: asked ? { rev: addonsRev, at: new Date().toISOString() } : null,
        })
        log('addons rev recorded', `uid=${owner.uid}`, addonsRev, asked ? 'confirm-queued' : '')
      },
      // 扫码成功即自动开通：建号 + 关联 Bot + 激活。dev198 同步器 ≤15s 拉到后
      // 热加载起该用户 App，全程管理员零手工。
      onProvision: async ({ uid, name, engine, org, appId, openId }) => {
        // 链接现在是通用的（管理员不填账号名）→ uid 由飞书身份确定性派生。
        // token 里若带了预分配 uid（旧链接 / 特殊指派）仍然优先用。
        let finalUid = uid || deriveUid(openId, appId)
        if (!/^[A-Za-z0-9_.-]{1,64}$/.test(finalUid)) return { ok: false, error: 'uid 不合法' }
        // v1.51.0：'owner' 是 /internal/creds 的保留字（Owner Bot 端点绑定用），
        // 派生 uid 恒为 u-<hash> 撞不上，这里防的是旧链接「预分配 uid」手滑。
        if (finalUid === 'owner') return { ok: false, error: 'uid "owner" 是保留字' }
        /**
         * **一个 Bot（appId）只能对应一个账号。**
         *
         * 此前只防「这个 uid 已关联别的 Bot」，没防反向——于是同一个 App 再走一次
         * 开通流程（v1.13.1 开放「选择已有应用」后这变得很容易），就会按飞书身份
         * 派生出一个**新 uid**，凭空多出一个空账号：同 appId、同 openId，但没有
         * 订阅绑定、没有用量、没有部门。真机踩到过（rayman.chen 旁边多出
         * u-ad7292bc60）。
         *
         * appId 才是 Bot 账号的唯一键：uid 可能是管理员当初手工指定的
         * （老链接支持预分配），也可能是按身份派生的，两者对同一个 App 不相等。
         * 所以认 appId、复用既有账号，把本次授权结果并进去 —— 重扫应当是幂等的
         * 增量更新，不是新增。
         */
        const boundTo = store.list().find((x) => x.appId === appId && x.uid !== finalUid)
        if (boundTo) {
          log('provision merge', `appId=${appId} 已属于 ${boundTo.uid}`, `放弃新建 ${finalUid}`)
          finalUid = boundTo.uid
        }
        const exist = store.get(finalUid)
        if (exist?.appId && exist.appId !== appId) {
          return { ok: false, error: `账号 ${finalUid} 已关联别的 Bot，请管理员处理` }
        }
        // 部门自动读取（管理员也不填部门了）。读不到不阻断开通——留 permHint，
        // 由机器人推授权卡片让用户点一下，之后 backfill 会补上。
        let orgSlug = org || null
        let orgLabel
        let permHint
        let unionId = ''
        let realName = ''
        if (openId) {
          const cred = await botStore.getDecrypted(appId).catch(() => null)
          if (cred) {
            // union_id 跨 App 通用，交给执行面的目录 Bot 查真实姓名/部门。
            // （open_id 按 App 隔离，别的 Bot 拿去查会报 99992361 cross app）
            unionId = await readUnionId({
              appId: cred.appId,
              appSecret: cred.appSecret,
              brand: cred.brand,
              openId,
            })
            if (unionId) log('union id resolved', finalUid)
          }
        }
        if (!orgSlug && openId) {
          const cred = await botStore.getDecrypted(appId).catch(() => null)
          if (cred) {
            const id = await readIdentityViaTenant({
              appId: cred.appId,
              appSecret: cred.appSecret,
              brand: cred.brand,
              openId,
            })
            // 通讯录里的**真人姓名**。此前这里只取了 deptName，把 id.name 扔了
            // ——于是 name 永远停在下面那个「Bot 名兜底」上。用户新建 Bot 时飞书
            // 恰好按用户名命名，所以看着是对的；一旦接入的是**已有 Bot**（它有
            // 自己的名字），显示的就是 Bot 名而不是人名。
            if (id.ok && id.name) {
              realName = id.name
              log('real name resolved', finalUid, id.name)
            }
            if (id.ok && id.deptName) {
              orgSlug = deptNameToOrgSlug(id.deptName)
              orgLabel = id.deptName
              log('dept auto-detected', finalUid, id.deptName, `→org=${orgSlug}`)
            } else if (id.needAuth) {
              permHint = {
                scope: 'contact',
                applyUrl: id.applyUrl || buildApplyUrl(appId, ['contact:user.base:readonly'], cred.brand),
                reason: id.reason,
                at: new Date().toISOString(),
                notifiedAt: '',
              }
              log('dept needs auth', finalUid, id.reason)
            }
          }
        }
        // 重扫既有账号（上面的 merge 分支）时，本轮若没读到通讯录，**不能**把
        // 已经正确的姓名/部门覆盖回去。upsert 跳过 undefined 但**会写入 null**，
        // 所以降级项一律给 undefined，不给 null。
        const hadRealName = Boolean(exist?.nameSource === 'directory' || exist?.realName)
        await store.upsert(finalUid, {
          appId,
          // 通讯录真名优先；拿不到（权限没开）才退回 Bot 名。nameSource 记下这次
          // 用的是哪一种 —— 没有它，backfill 无法区分「Bot 名兜底」和「已是真名」，
          // 也就永远不会再去补（这正是 AI 专家那条一直显示 Bot 名的原因）。
          name: realName || (hadRealName ? undefined : name) || undefined,
          nameSource: realName ? 'directory' : hadRealName ? undefined : 'bot',
          // Bot 名独立落字段（name 是「人」的显示名，botName 是「这个 Bot」的名字，
          // 多助手切换器靠后者区分）。空值给 undefined 别抹掉已有的。
          botName: name || undefined,
          openId: openId || undefined,
          unionId: unionId || undefined,
          engine,
          org: orgSlug || undefined,
          orgLabel,
          permHint,
          active: true,
        })
        log(
          'auto-provision',
          `uid=${finalUid}`,
          appId,
          `engine=${engine}`,
          orgSlug ? `org=${orgSlug}` : 'org=(待认领)',
        )
        return { ok: true, uid: finalUid }
      },
    })
  } else {
    log('register disabled', 'FEISHU_CREDENTIAL_SECRET 未配置 — 注册流不可用')
  }
  // D2 skills 市场：管理台装/删，执行面同步器拉取（内容已在控制面过安全门）
  // H-P3.2：执行面推来的记忆摘要（纯元数据，一 uid 一文件，600）
  const memoryDigests = createDigestStore(path.join(DATA_DIR, 'memory-digests'), { log })
  // 权限导入助手（2026-08-11）：执行面暂存缺口 JSON 换网页 URL，用户一键复制
  const scopeImports = createScopeImportStore(path.join(DATA_DIR, 'scope-imports'), { log })
  // H-P1：全文镜像 + 操作队列（用户后台记忆管理；隐私姿态变化见 memory-manage-store.mjs）
  const memoryManage = createMemoryManageStore(path.join(DATA_DIR, 'memory-manage'), { log })
  const orphanRecovery = createOrphanRecoveryStore(path.join(DATA_DIR, 'orphan-recovery'), { log })
  const runtimeMetrics = createRuntimeMetricsStore(path.join(DATA_DIR, 'runtime-metrics.json'), {
    expectedSites: String(process.env.H_RUNTIME_SITES || 'dev198,mini').split(',').map((site) => site.trim()).filter(Boolean),
  })
  await runtimeMetrics.load()
  const architectureHistory = createArchitectureHistoryStore(path.join(DATA_DIR, 'architecture-history.v1.json'), { log })
  await architectureHistory.load()
  const architectureServerSource = await fs.readFile(path.join(__dirname, 'server.mjs'), 'utf8').catch(() => '')
  const architectureClients = new Set()
  const cliJobs = grokCliJobs(DATA_DIR)
  let architectureRevision = ''
  async function architectureSnapshot(reason = 'poll', recoveryView = null) {
    const generatedAt = new Date().toISOString()
    const input = {
      runtime: runtimeMetrics.view(),
      users: store.list(),
      persons: store.listPersons(),
      leases: appPlacements.snapshot().leases,
      orphanRecovery: recoveryView || await orphanRecovery.view(),
      controlVersion: H_VERSION,
      generatedAt,
      reason,
    }
    const preliminary = buildArchitectureSnapshot(input)
    const drift = await inspectArchitectureDrift({
      snapshot: preliminary,
      repoRoot: path.resolve(__dirname, '..'),
      planeRoot: __dirname,
      serverSource: architectureServerSource,
      checkedAt: generatedAt,
    }).catch((error) => {
      log('architecture drift inspect error', String(error?.message || error).slice(0, 120))
      return {
        checkedAt: generatedAt,
        status: 'critical',
        summary: { total: 1, critical: 1, attention: 0, info: 0 },
        items: [{
          id: 'governance:drift-check-failed', category: 'governance', severity: 'critical',
          title: '架构漂移检查器运行失败', detail: '控制面已保持服务，但本次不能证明架构登记与运行真值一致。', source: 'architecture-drift',
        }],
      }
    })
    let snapshot = buildArchitectureSnapshot({ ...input, drift })
    try {
      const governance = await architectureHistory.record(snapshot)
      for (const event of governance.alerts.events || []) {
        if (event.notify) log('architecture alert', event.type, event.severity, event.title)
      }
      return { ...snapshot, history: governance.history, diff: governance.diff, alerts: governance.alerts }
    } catch (error) {
      log('architecture history persist error', String(error?.message || error).slice(0, 120))
      const persistenceDrift = {
        ...drift,
        items: [...(drift.items || []), {
          id: 'governance:history-persist-failed', category: 'governance', severity: 'critical',
          title: '架构历史持久化失败', detail: '实时画板仍可用，但本次历史、Diff 与告警审计不能可靠落盘。', source: 'architecture-history',
        }],
      }
      snapshot = buildArchitectureSnapshot({ ...input, drift: persistenceDrift })
      const fallback = architectureHistory.view()
      return { ...snapshot, history: fallback.history, diff: fallback.diff, alerts: fallback.alerts }
    }
  }
  function writeArchitectureEvent(res, snapshot) {
    res.write(`id: ${snapshot.revision}\n`)
    res.write('event: architecture\n')
    res.write(`data: ${JSON.stringify(snapshot)}\n\n`)
  }
  async function publishArchitecture(reason = 'change-detected', { force = false } = {}) {
    try {
      const snapshot = await architectureSnapshot(reason)
      if (!force && snapshot.revision === architectureRevision) return false
      architectureRevision = snapshot.revision
      for (const client of architectureClients) {
        try { writeArchitectureEvent(client, snapshot) } catch { architectureClients.delete(client) }
      }
      return true
    } catch (error) {
      log('architecture publish error', String(error?.message || error).slice(0, 120))
      return false
    }
  }
  const architectureWatch = setInterval(() => { void publishArchitecture('change-detected') }, 5_000)
  const architectureHeartbeat = setInterval(() => {
    for (const client of architectureClients) {
      try { client.write(`: heartbeat ${Date.now()}\n\n`) } catch { architectureClients.delete(client) }
    }
  }, 20_000)
  architectureWatch.unref?.()
  architectureHeartbeat.unref?.()
  const sharedPrivacyPatterns = await loadSharedPrivacyPatterns(
    process.env.SKILL_PRIVACY_TERMS_FILE || path.join(__dirname, 'scripts', 'scrub-terms.local.json'),
  )
  const skillRevisions = createSkillRevisionsStore({
    rootDir: path.join(DATA_DIR, 'skill-revisions'),
    log,
  })
  const skillsStore = createSkillsStore(path.join(DATA_DIR, 'skills.json'), {
    log,
    sharedPrivacyPatterns,
    revisionStore: skillRevisions,
  })
  await skillsStore.load()
  log('shared skill privacy gate ready', `extraPatterns=${sharedPrivacyPatterns.length}`)
  // E3：skill 附属文件（references/templates/scripts 子树）的 source of truth。
  // 执行面按 refsSha 差异增量同步 + 本地自愈；详见 lib/skill-refs-store.mjs。
  const skillRefs = createSkillRefsStore({ rootDir: path.join(DATA_DIR, 'skill-refs'), log })
  /**
   * 显示名补齐：注册当时 Bot 可能尚未就绪导致 app_name 取不到（真机遇到过），
   * 这里对「name 仍等于账号名」的已关联用户补抓一次，最终一致。
   * 管理台每次加载触发（fire-and-forget，不阻塞渲染），每个 uid 至多试 3 次。
   */
  const idFixTried = new Map()
  async function backfillDisplayNames() {
    if (!botStore) return
    for (const u of store.list()) {
      if (!u.appId) continue
      let cred = null
      // 「还是 Bot 名兜底」也算需要补：用户新建 Bot 时飞书按用户名命名，Bot 名
      // 恰好等于人名，看不出问题；接入**已有 Bot** 时它有自己的名字，就会一直
      // 显示成 Bot 名。只判空或等于 uid 的旧条件在这种情况下恒为 false。
      // realName 是执行面目录 Bot 写回的（/internal/identity），存量记录只有它、
      // 没有 nameSource —— 漏判会把已经正确的名字重新标成「机器人名」。
      const nameIsReal = u.nameSource === 'directory' || Boolean(u.realName)
      const needName = !u.name || u.name === u.uid || !nameIsReal
      // 部门也补：开通那刻若缺权限（用户还没点授权卡片），授权后这里自动补上。
      const needDept = !u.org && Boolean(u.openId)
      // union_id 补齐：本次改造前开通的老账号没有它，补上才能进目录查询工单
      const needUnion = !u.unionId && Boolean(u.openId)
      // Bot 名单独存（v1.16.1）：user.name 被通讯录真名占了之后，Bot 名此前
      // 没落任何字段——而「我的助手」切换器要靠它区分同一个人的多个 Bot
      //（人名两行一模一样，等于没标）。存量记录在这里补抓一次。
      const needBotName = !u.botName && Boolean(u.appId)
      if (!needName && !needDept && !needUnion && !needBotName) continue
      try {
        if (needBotName) {
          cred = cred || (await botStore.getDecrypted(u.appId))
          if (cred) {
            const prof = await fetchBotProfile(cred.appId, cred.appSecret, cred.brand, { retries: 0 })
            // 只认非空且不等于 uid 的名字；拿不到就留空，下轮再试（无计数上限：
            // bot/v3/info 只花 tenant_token，不占通讯录权限门与重试额度）
            if (prof.ok && prof.name && prof.name !== u.uid) {
              await store.upsert(u.uid, { botName: prof.name })
              log('bot name backfilled', u.uid, prof.name)
            }
          }
        }
        if (needUnion) {
          cred = cred || (await botStore.getDecrypted(u.appId))
          if (cred) {
            const uid2 = await readUnionId({
              appId: cred.appId,
              appSecret: cred.appSecret,
              brand: cred.brand,
              openId: u.openId,
            })
            if (uid2) {
              await store.upsert(u.uid, { unionId: uid2 })
              log('union id backfilled', u.uid)
            }
          }
        }
        // 真名与部门来自**同一个**通讯录接口，合并成一次调用：分开查等于同样的
        // 权限门走两遍、配额花两份，而且两个重试计数各算各的，状态会不一致。
        if (needName || needDept) {
          const tried = idFixTried.get(u.uid) || 0
          // 权限没开就一直读不到，别每次加载都空转。但**授权成功会清掉 permHint**
          // （见 /internal/perm-granted 与 onGranted），那时把计数清零重新试
          // —— 否则用户点了授权，名字和部门却因为额度早已耗尽而永远补不上。
          if (tried >= 6) continue
          idFixTried.set(u.uid, tried + 1)
          cred = cred || (await botStore.getDecrypted(u.appId))
          if (!cred) continue
          const id = await readIdentityViaTenant({
            appId: cred.appId,
            appSecret: cred.appSecret,
            brand: cred.brand,
            openId: u.openId,
          })
          const patch = {}
          if (needName && id.ok && id.name) {
            patch.name = id.name
            patch.nameSource = 'directory'
          }
          if (needDept && id.ok && id.deptName) {
            patch.org = deptNameToOrgSlug(id.deptName)
            patch.orgLabel = id.deptName
            patch.permHint = null
          }
          if (Object.keys(patch).length) {
            await store.upsert(u.uid, patch)
            log(
              'identity backfilled',
              u.uid,
              patch.name ? `name=${patch.name}` : '',
              patch.orgLabel ? `dept=${patch.orgLabel}` : '',
            )
          } else if (id.needAuth && !u.permHint?.applyUrl) {
            await store.upsert(u.uid, {
              permHint: {
                scope: 'contact',
                applyUrl: id.applyUrl,
                reason: id.reason,
                at: new Date().toISOString(),
                notifiedAt: '',
              },
            })
          }
          // 通讯录读不到真名时（权限未开）退回 Bot 名，至少别显示成账号 ID
          if (needName && !patch.name && (!u.name || u.name === u.uid)) {
            const prof = await fetchBotProfile(cred.appId, cred.appSecret, cred.brand, { retries: 0 })
            if (prof.ok && prof.name && prof.name !== u.uid) {
              await store.upsert(u.uid, { name: prof.name, nameSource: 'bot' })
              log('display name fallback to bot name', u.uid, prof.name)
            }
          }
        }
      } catch (err) {
        log('profile backfill fail', u.uid, String(err.message || err).slice(0, 80))
      }
    }
  }

  const tokenManager = createTokenManager({ vault, store, log })
  // 反向隧道探针：dev198 的 frpc 曾静默失联两天无人知晓（服务 active、日志空白）。
  // 它只影响运维通道（bridge 是出站连接，Bot 不受影响），所以永远不会由用户报障。
  const tunnelProbe = createTunnelProbe({ log })
  void tunnelProbe.start()

  // 事故恢复主动通报（H-0080）：站点由不健康转健康且中断超过阈值时，给**中断期间
  // 在该站点上的租户**发一张恢复说明。判据是 app-placement 租约——控制面本地就能算，
  // 不依赖站点自报（站点真挂了它就报不出来了）。判定与取舍全在 lib/incident-watcher.mjs。
  //
  // 发布走本地 store.publish，不经 HTTP：控制面内触发的好处之一，免 token 也免传输层失败。
  // 灰度默认 none（谁都不发），放开只能由人显式改 env——川哥 2026-08-08 定：
  // 灰度何时结束必须他拍板，代码里不留任何自动放开路径。
  const incidentStateFile = path.join(DATA_DIR, 'incident-watcher-state.json')
  const announcementTemplates = createAnnouncementTemplateLoader()
  const incidentWatcher = createIncidentWatcher({
    appPlacements,
    listUsers: () => store.list(),
    publish: (payload) => releaseAnnouncements.publish(payload),
    loadTemplate: () => announcementTemplates.load('incident-recovered'),
    render: renderTemplate,
    resolveGate: () => resolveIncidentGate(process.env),
    readState: async () => {
      try {
        return JSON.parse(await fs.readFile(incidentStateFile, 'utf8'))
      } catch (error) {
        if (error?.code === 'ENOENT') return null
        throw error
      }
    },
    writeState: (next) => atomicWriteJson(incidentStateFile, next, { mode: 0o600 }),
    log,
  })
  void incidentWatcher.start()

  tokenManager.startLoop({
    intervalMs: Number(process.env.TOKEN_SWEEP_INTERVAL_MS || 20 * 60 * 1000),
  })

  const startedAt = new Date().toISOString()
  const releaseProvenance = createRuntimeReleaseProvenanceInspector({ appRoot: __dirname })

  async function executionReady(user,seat) {
    if (!seat || seat !== user.uid || (seat === 'rayman.chen' && !canVerifySeat(seat))) return false
    const release=await releaseProvenance.inspect()
    return release.state==='in_sync' && await canRunAntigravity({...user,executionSite:user.executionSite||'dev198'},seat,release.sourceCommit)
  }
  function grokVersionSummary() {
    try {
      const {seen,report} = cliJobs.read()
      if (report?.sandbox && seen && Date.now()-seen <= 120000)
        return {current:report.sandbox,latest:report.latest,checkedAt:report.checkedAt}
    } catch {}
    return null
  }
  const grokMode = createGrokMode({dataDir:DATA_DIR, lookup:uid=>store.get(uid)})
  async function handleGrokMode(req,res,uid) {
    const body = await readBody(req,4096).catch(() => null)
    const result = await grokMode(body,uid)
    return json(res,result.code,result.body)
  }
  const agyEngine = createAntigravityEngine({
    dataDir: DATA_DIR, lookup: uid => store.get(uid), ready: user => executionReady(user,loginSeatFor(user)),
  })
  async function handleAgyEngine(req,res,channel,uid) {
    const body = await readBody(req,4096).catch(() => null)
    const result = await agyEngine(channel,body,uid)
    return json(res,result.code,result.body)
  }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'local'}`)
    const p = url.pathname
    try {
      if (p.startsWith('/internal/antigravity/seat-admission/')) {
        res.setHeader('Cache-Control','no-store')
        if (!/^[A-Za-z0-9_-]{43,128}$/.test(agyAdmissionToken) || agyAdmissionToken === SERVICE_TOKEN ||
            !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
            !bearerOk(req,agyAdmissionToken)) return json(res,404,{ok:false})
        if (req.method !== 'GET' || req.url !== p) return json(res,403,{ok:false})
        const user = store.get(sessions.verifyCookie(req.headers.cookie))
        if (!user) return json(res,401,{ok:false})
        const seat = loginSeatFor(user)
        if (!seat || p !== '/internal/antigravity/seat-admission/' + seat) return json(res,403,{ok:false})
        const owner = user.personId ? 'person:' + user.personId : 'agent:' + user.uid + ':' + user.appId
        const subject = crypto.createHash('sha256').update('h-agy-admission:v1:' + owner).digest('hex')
        res.writeHead(204, {'X-H-Agy-Subject':subject+'@h-identity.invalid','X-H-Agy-Group':'h-agy:'+seat})
        return res.end()
      }
      if (p==='/antigravity/personal-login' || p==='/antigravity/verify-seat') {
        res.setHeader('Cache-Control','no-store')
        res.setHeader('Referrer-Policy','no-referrer')
        const pilot=store.get(sessions.verifyCookie(req.headers.cookie))
        const seat = loginSeatFor(pilot)
        if (req.method!=='GET' || req.url!==p || !seat) return json(res,403,{ok:false})
        if (p==='/antigravity/verify-seat') {
          if (!canVerifySeat(seat)) return json(res,403,{ok:false})
          res.writeHead(303,{Location:'https://agy-seat-01.kidshub.cn:8443/verify-seat'})
          return res.end()
        }
        if (canVerifySeat(seat)) return json(res,503,{ok:false,error:'当前仅开放本人席位验证。'})
        const owner = pilot.personId
        const appId = pilot.appId
        const destination = await lookupLoginApp(pilot, seat)
        if (!destination) return json(res,503,{ok:false,error:'本人的独立授权页面尚未就绪；没有发起 Google 授权。'})
        const current = store.get(sessions.verifyCookie(req.headers.cookie))
        if (loginSeatFor(current)!==seat || current.personId!==owner || current.appId!==appId) return json(res,403,{ok:false})
        res.writeHead(303,{Location:destination})
        return res.end()
      }
      // ── public ────────────────────────────────────────────
      if (req.method === 'GET' && p === '/healthz') {
        const release = await releaseProvenance.inspect()
        return json(res, 200, {
          ok: true,
          service: 'h-control',
          // 版本号进 healthz：版本徽标只在登录后的页面上，公网无从核对「线上到底
          // 是不是新版」。部署验收要能在公网一条 curl 落地，故在此暴露（非敏感）。
          version: H_VERSION,
          startedAt,
          users: store.list().length,
          flows: flows.stats(),
          magicPending: sessions.pendingCount(),
          tokenManager: tokenManager.status,
          tunnel: tunnelProbe.snapshot(),
          release,
        })
      }
      if (req.method === 'GET' && p === '/favicon.ico') {
        res.writeHead(204, { 'Cache-Control': 'public, max-age=86400' })
        return res.end()
      }
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
        return html(res, 200, landingPage())
      }
      if (req.method === 'GET' && p.startsWith('/d/')) {
        const uid = sessions.consumeMagicLink(p.slice(3))
        if (!uid) return html(res, 400, errorPage('链接无效或已过期'))
        return html(res, 302, '', {
          'Set-Cookie': sessions.issueCookie(uid),
          Location: '/dashboard',
        })
      }
      // 飞书卡片「打开我的后台」按钮的落点：可重复点、7 天有效（卡片会长期躺在
      // 聊天记录里，一次性链接点开就是已失效）。**不接 next 参数**——省掉开放
      // 重定向这一整类问题。
      //
      // H-P5：需要「我的记忆」直达记忆面板，但不能因此开个 next 口子。做法是
      // **封闭白名单**：?to= 只认下面这张写死的表，取到的是常量片段，用户输入
      // 永远不进 Location。表外的值一律忽略（落默认 /dashboard），不报错。
      if (req.method === 'GET' && p.startsWith('/go/')) {
        const goUid = sessions.verifyAutoLogin(p.slice('/go/'.length))
        if (!goUid || !store.get(goUid)) {
          return html(res, 400, errorPage('链接已过期，回飞书发一句「配置」重新获取'))
        }
        const GO_SECTIONS = { memory: '#memory', skills: '#skills' }
        const frag = GO_SECTIONS[url.searchParams.get('to') || ''] || ''
        return html(res, 302, '', {
          'Set-Cookie': sessions.issueCookie(goUid),
          Location: `/dashboard${frag}`,
        })
      }

      // 权限批量导入助手（2026-08-11）：引导卡「一键复制导入 JSON」按钮的落点。
      // 免登录——不可猜 id（128-bit hex）即 capability，内容只有 scope 名清单
      // 与 appId，无任何凭据/身份载荷；TTL 7 天由 store 把关。
      if (req.method === 'GET' && p.startsWith('/import-helper/')) {
        const entry = await scopeImports.get(p.slice('/import-helper/'.length))
        if (!entry) {
          return html(res, 404, errorPage('链接已过期或不存在，回飞书让 Bot 重新触发一次权限引导'))
        }
        return html(res, 200, scopeImportHelperPage(entry))
      }

      // 补授权卡片按钮的落点（H-P6，2026-07-26）。
      //
      // **为什么不能把授权链接直接烤进卡片**：授权流是 device-grant，10 分钟就
      // 过期，而卡片会在聊天记录里躺几天。所以卡片里放的是这个**稳定入口**，
      // 用户什么时候点、什么时候现开一条流程再 302 过去。
      //
      // token 就是 /go 那套免登 token（7 天、可重复点），不新增凭据面：能拿到
      // 它的人本来就能进这个用户的后台。
      if (req.method === 'GET' && p.startsWith('/au/')) {
        const auUid = sessions.verifyAutoLogin(p.slice('/au/'.length))
        const auUser = auUid ? store.get(auUid) : null
        if (!auUser) {
          return html(res, 400, errorPage('链接已过期，回飞书发一句「配置」重新获取'))
        }
        if (!registerFlows || !auUser.appId) {
          return html(res, 503, errorPage('暂时无法发起授权，请联系管理员'))
        }
        try {
          // 节流：同一个 App 60 秒内复用同一条流程。每条流程都会起一个 5s 轮询
          // 循环打飞书，连点/预取会白白堆出一串。
          const cached = upgradeFlowCache.get(auUser.appId)
          let flow = cached && Date.now() - cached.at < 60_000 ? cached.flow : null
          if (!flow || flow.status !== 'pending') {
            flow = await registerFlows.start('feishu', null, { appId: auUser.appId })
            upgradeFlowCache.set(auUser.appId, { flow, at: Date.now() })
          }
          log('upgrade flow via card', `uid=${auUid}`, `flow=${flow.id}`)
          return html(res, 302, '', { Location: flow.qrUrl })
        } catch (err) {
          log('upgrade flow via card failed', String(err.message || err).slice(0, 160))
          return html(res, 502, errorPage('发起授权失败，请稍后重试或联系管理员'))
        }
      }

      // ── 飞书用户授权（读姓名/部门）。需该 App 已配回调白名单 ─────────
      if (req.method === 'GET' && p === '/feishu/authz/start') {
        if (!FEISHU_AUTHZ_ENABLED) {
          return html(res, 503, errorPage('飞书用户授权未启用（该 Bot 尚未配置回调地址白名单）'))
        }
        const who = sessions.verifyCookie(req.headers.cookie)
        const u = who ? store.get(who) : null
        if (!u) return html(res, 302, '', { Location: '/' })
        if (!u.appId) return html(res, 400, errorPage('账号还没关联飞书 Bot'))
        const cred = botStore ? await botStore.getDecrypted(u.appId) : null
        if (!cred) return html(res, 503, errorPage('取不到 Bot 凭据，请联系管理员'))
        const target = buildAuthorizeUrl({
          appId: cred.appId,
          redirectUri: `${BASE_URL}/feishu/authz/cb`,
          scopes: ['contact:user.base:readonly'],
          state: sessions.issueAuthzState({ uid: who, appId: cred.appId }),
          brand: cred.brand,
        })
        log('authz start', who, cred.appId)
        return html(res, 302, '', { Location: target })
      }
      if (req.method === 'GET' && p === '/feishu/authz/cb') {
        const st = sessions.verifyAuthzState(url.searchParams.get('state') || '')
        if (!st) return html(res, 400, errorPage('授权状态无效或已过期，请重新发起'))
        const code = url.searchParams.get('code') || ''
        if (!code) {
          const e = url.searchParams.get('error_description') || url.searchParams.get('error') || '授权被取消'
          return html(res, 400, errorPage(`飞书授权未完成：${String(e).slice(0, 120)}`))
        }
        const cred = botStore ? await botStore.getDecrypted(st.appId) : null
        if (!cred) return html(res, 503, errorPage('取不到 Bot 凭据，请联系管理员'))
        const ex = await exchangeCode({
          appId: cred.appId,
          appSecret: cred.appSecret,
          code,
          redirectUri: `${BASE_URL}/feishu/authz/cb`,
          brand: cred.brand,
        })
        if (!ex.ok) {
          log('authz exchange fail', st.uid, ex.error)
          return html(res, 502, errorPage(`换取授权失败：${ex.error}`))
        }
        const id = await readIdentityViaUserToken({ accessToken: ex.accessToken, brand: cred.brand })
        const patch = {}
        if (id.name) {
          patch.name = id.name
          patch.nameSource = 'directory' // 用户本人 token 读到的真名，等级同通讯录
        }
        if (id.deptName) {
          patch.org = deptNameToOrgSlug(id.deptName)
          patch.orgLabel = id.deptName
          patch.permHint = null
        }
        if (Object.keys(patch).length) await store.upsert(st.uid, patch)
        // 权限刚放开 → 清掉重试额度，让 backfill 能重新补（否则之前 6 次已耗尽）
        idFixTried.delete(st.uid)
        log('authz done', st.uid, `name=${id.name || '-'}`, `dept=${id.deptName || '-'}`, id.reason)
        return html(res, 302, '', {
          'Set-Cookie': sessions.issueCookie(st.uid),
          Location: id.deptName ? '/dashboard?authz=ok' : '/dashboard?authz=nodept',
        })
      }

      // ── 注册流（公网自助建 Bot，凭 register token，无需登录）──────
      // page 分支须排除 /register/api/*，否则 GET status 被当成 token。
      if (
        req.method === 'GET' &&
        p.startsWith('/register/') &&
        !p.startsWith('/register/api/')
      ) {
        const token = p.slice('/register/'.length)
        if (!registerFlows) return html(res, 503, errorPage('注册暂未开放'))
        const intent = sessions.verifyRegisterToken(token)
        if (!intent) {
          return html(res, 400, errorPage('注册链接无效或已过期'))
        }
        return html(res, 200, registerPage(token, intent))
      }
      if (req.method === 'POST' && p === '/register/api/start') {
        if (!registerFlows) return json(res, 503, { ok: false, error: '注册暂未开放' })
        const body = await readBody(req)
        const intent = sessions.verifyRegisterToken(body.token)
        if (!intent) {
          return json(res, 401, { ok: false, error: '注册链接无效或已过期' })
        }
        try {
          // createOnly=true 会让飞书落地页**隐藏「选择已有应用」**（v1.9.0 加的
          // 防护：防用户误选自己别的 App 被本流程的 addons 覆盖）。要把一个平台
          // 还不认识的存量 App 接进来时，必须关掉它 —— 开关签在 token 里，
          // 管理台生成链接时决定，前端改不了。
          const flow = await registerFlows.start('feishu', intent, {
            createOnly: !intent.existing,
          })
          const qrDataUri = await QRCode.toDataURL(flow.qrUrl, { margin: 1, width: 240 })
          return json(res, 200, { ok: true, flowId: flow.id, qrUrl: flow.qrUrl, qrDataUri })
        } catch (err) {
          log('register start error', String(err.message || err).slice(0, 200))
          return json(res, 502, { ok: false, error: '发起注册失败，请重试' })
        }
      }
      if (req.method === 'GET' && p === '/register/api/status') {
        if (!registerFlows) return json(res, 503, { ok: false, error: '注册暂未开放' })
        const flow = registerFlows.get(url.searchParams.get('id') || '')
        if (!flow) return json(res, 404, { ok: false, error: 'unknown flow' })
        return json(res, 200, {
          ok: true,
          status: flow.status,
          appId: flow.status === 'done' ? flow.appId : '',
          error: flow.error || '',
          uid: flow.uid || flow.intent?.uid || '',
          botName: flow.botName || '',
          provisioned: Boolean(flow.provisioned),
          provisionError: flow.provisionError || '',
        })
      }

      // ── internal（执行面，Bearer SERVICE_TOKEN）────────────
      if (p.startsWith('/internal/')) {
        if (!bearerOk(req, SERVICE_TOKEN)) return json(res, 401, { ok: false, error: 'unauthorized' })
        if (req.method === 'POST' && p === '/internal/grok/mode') return await handleGrokMode(req,res)
        if (req.method === 'POST' && p === '/internal/antigravity/engine') return await handleAgyEngine(req,res,'engine')
        if (req.method === 'POST' && p === '/internal/antigravity/updates') return await handleAgyEngine(req,res,'updates')
        if (req.method === 'POST' && p === '/internal/grok-cli/dev198') {
          const body = await readBody(req)
          try { return json(res, 200, cliJobs.report(body)) }
          catch (error) { return json(res, 409, { error: error.message }) }
        }
        if (req.method === 'POST' && p === '/internal/magic-link') {
          const body = await readBody(req)
          const uid = String(body.uid || '').trim()
          if (!/^[A-Za-z0-9_.-]{1,64}$/.test(uid)) {
            return json(res, 400, { ok: false, error: 'bad uid' })
          }
          await store.upsert(uid, {
            name: body.name ? String(body.name).slice(0, 64) : undefined,
            openId: body.openId ? String(body.openId).slice(0, 64) : undefined,
            appId: body.appId ? String(body.appId).slice(0, 64) : undefined,
          })
          const link = sessions.issueMagicLink(uid)
          log('magic link issued', `uid=${uid}`)
          return json(res, 200, { ok: true, url: link.url, expiresInSec: link.expiresInSec })
        }
        if (req.method === 'POST' && p === '/internal/runtime-report') {
          const body = await readBody(req, 64 * 1024)
          try {
            const view = await runtimeMetrics.ingest(body.report)
            log(
              'runtime report',
              `bots=${view.latest?.platform?.botsConnected || 0}/${view.latest?.platform?.botsTotal || 0}`,
              `risk=${view.capacity.level}`,
            )
            void publishArchitecture('runtime-report')
            return json(res, 200, { ok: true })
          } catch (error) {
            log('runtime report rejected', String(error?.message || error).slice(0, 120))
            return json(res, 400, { ok: false, error: 'bad runtime report' })
          }
        }
        if (req.method === 'GET' && p === '/internal/runtime-status') {
          return json(res, 200, {
            ok: true,
            status: summarizeRuntimeStatus(runtimeMetrics.view(), {
              controlVersion: H_VERSION,
              generatedAt: new Date().toISOString(),
            }),
          })
        }
        if (req.method === 'POST' && p === '/internal/context-report') {
          // 上下文装配实况（管理员白盒 B 档）。**只进管理台，不进用户后台**：
          // 公开 prompt 装配顺序给租户，等于给提示注入标靶点（对抗审查的结论）。
          const body = await readBody(req, 512 * 1024)
          const who = String(body.uid || '').trim()
          if (!store.get(who)) return json(res, 404, { ok: false, error: 'unknown uid' })
          const r = body.report
          if (!r || typeof r !== 'object') return json(res, 400, { ok: false, error: 'bad report' })
          const capList = (v, n) =>
            Array.isArray(v)
              ? v.slice(0, n).map((x) => ({
                  name: cap(x?.name, 64),
                  bytes: Math.max(0, Math.min(2 ** 32, Number(x?.bytes) || 0)),
                }))
              : null
          const runtimeEntry = (value) => {
            const entry = cap(value, 200)
            return /^\/(?:home|Users|srv|root|private|tmp)(?:\/|$)|^\/var\/folders(?:\/|$)/.test(entry || '')
              ? null
              : entry
          }
          const profileSource = (value) =>
            value && typeof value === 'object'
              ? {
                  label: cap(value.label, 48),
                  exists: Boolean(value.exists),
                  chars: Math.max(0, Math.min(100_000, Number(value.chars) || 0)),
                  via: cap(value.via, 100),
                }
              : null
          // P0b：模型现状随报告落到 user store（用户后台「模型」选择器的数据源；
          // 白名单抽取，列表上限 20 项防灌爆）。与下面 saveContext 的管理台档分开：
          // 模型列表不是 prompt 装配信息，进用户面无注入风险。
          if (r.grokModels && typeof r.grokModels === 'object') {
            const avail = Array.isArray(r.grokModels.available)
              ? r.grokModels.available.slice(0, 20).map((x) => cap(x, 64)).filter(Boolean)
              : []
            await store.upsert(who, {
              grokModelPinned: cap(r.grokModels.pinned, 64) || '',
              grokModelsAvailable: avail,
              grokModelsDefault: cap(r.grokModels.defaultModel, 64) || '',
              grokModelsAt: new Date().toISOString(),
            })
          }
          await memoryManage.saveContext(who, {
            uid: who,
            generatedAt: new Date().toISOString(),
            scopeNote: cap(r.scopeNote, 300),
            // v1.21.0 起报告按引擎出：name 进白名单，渲染端靠它分支
            engine: {
              name: cap(r.engine?.name, 16),
              // 老字段 `bin` 只兼容已升级执行面；服务端再次拒绝宿主私人路径，
              // 避免旧执行面或脏报告把管理员 HOME 带进管理台。
              bin: runtimeEntry(r.engine?.bin),
              entry: runtimeEntry(r.engine?.entry),
              runtime: ['bwrap', 'native'].includes(String(r.engine?.runtime || ''))
                ? String(r.engine.runtime)
                : null,
              executionSite: /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(String(r.engine?.executionSite || ''))
                ? String(r.engine.executionSite)
                : null,
              version: cap(r.engine?.version, 80),
            },
            systemPrompt: {
              via: cap(r.systemPrompt?.via, 60),
              // wired=false 表示「该引擎没接这条通道」；老执行面不发此字段 → 视为已接
              wired: r.systemPrompt?.wired !== false,
              note: cap(r.systemPrompt?.note, 160),
              soulExists: Boolean(r.systemPrompt?.soulExists),
              soulChars: r.systemPrompt?.soulChars == null ? null : Number(r.systemPrompt.soulChars) || 0,
            },
            conversationHead: {
              via: cap(r.conversationHead?.via, 120),
              agentsGlobal: r.conversationHead?.agentsGlobal || null,
              agentsGlobalNa: cap(r.conversationHead?.agentsGlobalNa, 120),
              agentsWorkspace: r.conversationHead?.agentsWorkspace || null,
              behavioralRules: r.conversationHead?.behavioralRules || null,
              behavioralRulesNa: cap(r.conversationHead?.behavioralRulesNa, 120),
              managedBlockNote: cap(r.conversationHead?.managedBlockNote, 300),
              profileSources: {
                soul: profileSource(r.conversationHead?.profileSources?.soul),
                global: profileSource(r.conversationHead?.profileSources?.global),
                workspace: profileSource(r.conversationHead?.profileSources?.workspace),
                rules: profileSource(r.conversationHead?.profileSources?.rules),
              },
            },
            skills: {
              via: cap(r.skills?.via, 80),
              l2: capList(r.skills?.l2, 100),
              l0: capList(r.skills?.l0, 100),
              l1: capList(r.skills?.l1, 100),
              shadowedByL2: Array.isArray(r.skills?.shadowedByL2)
                ? r.skills.shadowedByL2.slice(0, 50).map((x) => cap(x, 64))
                : [],
            },
            // v1.21.0：原是 `r.memory || null` 裸透传 —— 顺手收进白名单姿态
            memory: r.memory && typeof r.memory === 'object'
              ? {
                  wired: r.memory.wired !== false, // 老执行面不发此字段 → 视为已接
                  note: cap(r.memory.note, 160),
                  nativeNa: cap(r.memory.nativeNa, 80),
                  mcpConfigured: r.memory.mcpConfigured == null ? null : Boolean(r.memory.mcpConfigured),
                  memoryEnabled: r.memory.memoryEnabled == null ? null : Boolean(r.memory.memoryEnabled),
                  vectors: r.memory.vectors && typeof r.memory.vectors === 'object'
                    ? {
                        total: Math.max(0, Math.min(1e7, Number(r.memory.vectors.total) || 0)),
                        withVector: Math.max(0, Math.min(1e7, Number(r.memory.vectors.withVector) || 0)),
                        missing: Math.max(0, Math.min(1e7, Number(r.memory.vectors.missing) || 0)),
                      }
                    : null,
                }
              : null,
            // A 档轨迹。执行面已按白名单取字段，这里再封一层条数/长度
            // ——不可信输入姿态：上游改了什么我们不控制。
            trace: r.trace && typeof r.trace === 'object'
              ? {
                  ok: Boolean(r.trace.ok),
                  // 'trace-layer' = F1 统一轨迹（kimi/omp 用），无 source = grok 引擎日志
                  source: cap(r.trace.source, 20),
                  reason: cap(r.trace.reason, 120),
                  tasks: (Array.isArray(r.trace.tasks) ? r.trace.tasks : []).slice(0, 8).map((t) => ({
                    startedAt: cap(t?.startedAt, 24),
                    endedAt: cap(t?.endedAt, 24),
                    turns: Math.max(0, Math.min(999, Number(t?.turns) || 0)),
                    wallMs: Math.max(0, Math.min(2 ** 31, Number(t?.wallMs) || 0)),
                    totalMs: Math.max(0, Math.min(2 ** 31, Number(t?.totalMs) || 0)),
                    ttftMs: t?.ttftMs == null ? null : Math.max(0, Math.min(2 ** 31, Number(t.ttftMs) || 0)),
                    model: cap(t?.model, 48),
                    tokens: t?.tokens && typeof t.tokens === 'object' ? t.tokens : {},
                    // trace-layer 形状（数值/布尔 + 脱敏错误文本，执行面已白名单，这里再封一层）
                    ok: t?.ok == null ? null : Boolean(t.ok),
                    durationMs: t?.durationMs == null ? null : Math.max(0, Math.min(2 ** 31, Number(t.durationMs) || 0)),
                    promptChars: t?.promptChars == null ? null : Math.max(0, Math.min(1e7, Number(t.promptChars) || 0)),
                    replyChars: t?.replyChars == null ? null : Math.max(0, Math.min(1e7, Number(t.replyChars) || 0)),
                    exitCode: t?.exitCode == null ? null : Math.max(-255, Math.min(255, Number(t.exitCode) || 0)),
                    error: cap(t?.error, 160),
                    tools: (Array.isArray(t?.tools) ? t.tools : []).slice(0, 60).map((x) => ({
                      name: cap(x?.name, 48),
                      ms: x?.ms == null ? null : Math.max(0, Math.min(2 ** 31, Number(x.ms) || 0)),
                      ok: x?.ok !== false,
                    })),
                    errors: (Array.isArray(t?.errors) ? t.errors : []).slice(0, 20).map((e) => ({
                      kind: cap(e?.kind, 16),
                      detail: cap(e?.detail, 160),
                    })),
                  })),
                }
              : null,
            // 两周成败统计。执行面那边**设计上就不产生正文字段**，这里仍然
            // 逐字段挑一遍：上游多写了什么我们不控制，白名单是唯一守得住的姿态。
            friction: r.friction && typeof r.friction === 'object'
              ? {
                  total: Math.max(0, Math.min(1e6, Number(r.friction.total) || 0)),
                  ok: Math.max(0, Math.min(1e6, Number(r.friction.ok) || 0)),
                  failed: Math.max(0, Math.min(1e6, Number(r.friction.failed) || 0)),
                  okRate: r.friction.okRate == null ? null : Math.max(0, Math.min(100, Number(r.friction.okRate) || 0)),
                  p50Sec: r.friction.p50Sec == null ? null : Math.max(0, Math.min(1e6, Number(r.friction.p50Sec) || 0)),
                  p90Sec: r.friction.p90Sec == null ? null : Math.max(0, Math.min(1e6, Number(r.friction.p90Sec) || 0)),
                  lastAt: cap(r.friction.lastAt, 24),
                  byKind: Object.fromEntries(
                    Object.entries(r.friction.byKind || {})
                      .slice(0, 12)
                      .map(([k, v]) => [String(k).slice(0, 24), Math.max(0, Math.min(1e6, Number(v) || 0))]),
                  ),
                  recent: (Array.isArray(r.friction.recent) ? r.friction.recent : []).slice(0, 8).map((x) => ({
                    ts: cap(x?.ts, 24),
                    kind: cap(x?.kind, 24),
                    ok: x?.ok === true,
                    sec: x?.sec == null ? null : Math.max(0, Math.min(1e6, Number(x.sec) || 0)),
                    promptChars: x?.promptChars == null ? null : Math.max(0, Math.min(1e7, Number(x.promptChars) || 0)),
                    replyChars: x?.replyChars == null ? null : Math.max(0, Math.min(1e7, Number(x.replyChars) || 0)),
                  })),
                }
              : null,
          })
          log('context report', who, `engine=${cap(r.engine?.version, 40)}`)
          return json(res, 200, { ok: true })
        }
        if (req.method === 'POST' && p === '/internal/orphan-report') {
          const body = await readBody(req, 512 * 1024)
          if (!body.report || typeof body.report !== 'object') {
            return json(res, 400, { ok: false, error: 'bad report' })
          }
          const site = String(body.site || 'legacy')
          const report = await orphanRecovery.saveReport(site, body.report)
          log('orphan report', `site=${site}`, `total=${report.summary.total}`, `replayable=${report.summary.replayable}`)
          return json(res, 200, { ok: true })
        }
        if (req.method === 'GET' && p === '/internal/orphan-ops') {
          const site = String(url.searchParams.get('site') || 'legacy')
          return json(res, 200, { ok: true, ops: await orphanRecovery.pendingOps(site) })
        }
        if (req.method === 'POST' && p === '/internal/orphan-ops-result') {
          const body = await readBody(req, 256 * 1024)
          const site = String(body.site || 'legacy')
          const results = Array.isArray(body.results) ? body.results.slice(0, 50) : []
          return json(res, 200, { ok: true, ...(await orphanRecovery.applyResults(site, results)) })
        }
        if (req.method === 'GET' && p === '/internal/tunnel-status') {
          // bridge 拉这个决定要不要给管理员推「隧道断了」的卡片。
          // 放在控制面探测是因为 frps 与它同机；放 bridge 探则测不到自己那一段。
          return json(res, 200, { ok: true, tunnel: tunnelProbe.snapshot() })
        }
        if (req.method === 'GET' && p === '/internal/schedules') {
          // F3 · 执行面调度器拉取：全量激活用户的定时任务定义（声明式意图，
          // 运行状态归执行面记账——penguin「意图与状态分离」语义）。
          // defHash 覆盖全部行为字段：任一变化 = 新任务实例，执行面据此
          // 重置 no-backfill 基线。
          const schedules = []
          for (const u of store.list()) {
            if (!u.appId) continue // Bot 未激活的不下发（无处触发也无处送达）
            for (const sch of u.schedules || []) {
              const enabled = sch.enabled !== false
              schedules.push({
                uid: u.uid,
                appId: u.appId,
                openId: u.openId || '',
                id: sch.id || null,
                kind: sch.kind === 'once' ? 'once' : 'daily',
                name: sch.name,
                hhmm: sch.hhmm,
                runAt: sch.runAt || null,
                timezone: sch.timezone || 'Asia/Shanghai',
                prompt: sch.prompt,
                recipient: sch.recipient || 'self',
                recipientUid: sch.recipientUid || u.uid,
                recipientName: sch.recipientName || u.name || u.uid,
                receiveId: sch.receiveId || u.openId || '',
                receiveIdType: sch.receiveIdType || 'open_id',
                sendAs: sch.sendAs || 'bot',
                actionType: sch.actionType || (sch.kind === 'once' ? 'reminder' : 'proactive_task'),
                // 晨报送达 watchdog：执行面据此决定终态后是否对账 lark-audit
                expectDelivery: sch.expectDelivery === true,
                status: sch.status || (enabled ? 'active' : 'cancelled'),
                enabled,
                defHash: crypto
                  .createHash('sha1')
                  .update(scheduleDefinitionHashInput(sch), 'utf8')
                  .digest('hex'),
              })
            }
          }
          return json(res, 200, { ok: true, schedules })
        }
        if (req.method === 'POST' && p === '/internal/schedule-action') {
          const body = await readBody(req)
          const uid = String(body.uid || '').trim()
          const action = String(body.action || '').trim()
          const user = store.get(uid)
          if (!user?.appId || !user?.openId) {
            return json(res, 404, { ok: false, error: '用户尚未激活 Bot 或缺少私聊身份' })
          }
          if (action === 'list') {
            return json(res, 200, {
              ok: true,
              schedules: store.listSchedules(uid).map(publicSchedule),
            })
          }
          if (action === 'create') {
            // 名额分池（2026-09-20）：daily / once 各 20，计数器在 schedule-contract，
            // 与 /api/schedule-save 共用——别在这里再 filter 一遍。
            const active = countActiveSchedules(store.listSchedules(uid))
            // H-0094：daily 走 saveSchedule 的 upsert-by-name——同名覆盖更新不算
            // 新增名额，只有新名字才受上限；once 保持原语义。
            if (String(body.kind || 'once') === 'daily') {
              let daily
              try {
                daily = newDailySchedule(body)
              } catch (error) {
                return json(res, 400, { ok: false, error: String(error?.message || error).slice(0, 160) })
              }
              const existed = store.listSchedules(uid).some((schedule) =>
                schedule.kind !== 'once' && schedule.name === daily.name &&
                schedule.enabled !== false && !['cancelled'].includes(schedule.status || ''),
              )
              if (!existed && active.daily >= DAILY_SCHEDULE_CAP) {
                return json(res, 400, { ok: false, error: scheduleCapError('daily', { surface: 'cli' }) })
              }
              const saved = await store.saveSchedule(uid, daily)
              log('daily schedule saved', `uid=${uid}`, saved.name, saved.hhmm, existed ? 'updated' : 'created')
              return json(res, 200, { ok: true, schedule: publicSchedule(saved) })
            }
            if (active.once >= ONCE_SCHEDULE_CAP) {
              return json(res, 400, { ok: false, error: scheduleCapError('once', { surface: 'cli' }) })
            }
            let schedule
            try {
              const grants = await loadReminderGrants(REMINDER_GRANTS_FILE)
              const resolvedRecipient = resolveReminderRecipient({
                sender: user,
                requested: body.recipient,
                users: store.list(),
                grants,
              })
              schedule = newOnceSchedule(body, { resolvedRecipient })
            } catch (error) {
              return json(res, 400, { ok: false, error: String(error?.message || error).slice(0, 160) })
            }
            await store.createOnceSchedule(uid, schedule)
            log('once schedule created', `uid=${uid}`, schedule.id, schedule.runAt, `recipient=${schedule.recipient}`)
            return json(res, 200, { ok: true, schedule: publicSchedule(schedule) })
          }
          if (action === 'cancel') {
            const id = String(body.id || '').trim()
            const current = store.listSchedules(uid).find((schedule) => schedule.id === id)
            if (!current) return json(res, 404, { ok: false, error: '提醒不存在' })
            // H-0094：daily 也可按 id 取消（无终态语义，直接置 cancelled；
            // 同名重建即复活——saveSchedule 的 upsert 会用新 def 覆盖旧状态）。
            if (current.kind === 'once' && ['delivered', 'failed', 'missed'].includes(current.status)) {
              return json(res, 409, { ok: false, error: `提醒已是终态：${current.status}` })
            }
            const schedule = await store.updateScheduleById(uid, id, {
              status: 'cancelled',
              enabled: false,
              cancelledAt: new Date().toISOString(),
            })
            log('schedule cancelled', `uid=${uid}`, `kind=${current.kind === 'once' ? 'once' : 'daily'}`, id)
            return json(res, 200, { ok: true, schedule: publicSchedule(schedule) })
          }
          return json(res, 400, { ok: false, error: '未知 schedule action' })
        }
        if (req.method === 'POST' && p === '/internal/schedule-result') {
          const body = await readBody(req)
          const uid = String(body.uid || '').trim()
          const id = String(body.id || '').trim()
          const status = String(body.status || '').trim()
          if (!['delivered', 'failed', 'missed'].includes(status)) {
            return json(res, 400, { ok: false, error: '非法提醒状态' })
          }
          const current = store.listSchedules(uid).find((schedule) => schedule.id === id)
          if (!current) return json(res, 404, { ok: false, error: '提醒不存在' })
          if (['delivered', 'failed', 'missed', 'cancelled'].includes(current.status)) {
            if (current.status === status) {
              return json(res, 200, { ok: true, schedule: publicSchedule(current), idempotent: true })
            }
            return json(res, 409, { ok: false, error: `提醒已是终态：${current.status}` })
          }
          const fields = {
            status,
            enabled: false,
            messageId: status === 'delivered' ? String(body.messageId || '').slice(0, 128) || null : null,
            deliveredAt: status === 'delivered' ? new Date().toISOString() : null,
            lastError: status === 'delivered' ? null : String(body.error || '').slice(0, 240) || null,
          }
          const schedule = await store.updateScheduleById(uid, id, fields)
          log('once schedule result', `uid=${uid}`, id, status)
          return json(res, 200, { ok: true, schedule: publicSchedule(schedule) })
        }
        if (req.method === 'GET' && p === '/internal/users') {
          // dev198 同步器拉取：返回全部 user + active 标志（同步器据此合并，
          // 保留控制面没有的本地独有 user，避免误删）。
          const users = store.list().map((u) => ({
            uid: u.uid,
            name: u.realName || u.name || u.uid,
            appId: u.appId || '',
            openId: u.openId || '',
            engine: sanitizeEngine(u.engine),
            active: Boolean(u.active && u.appId),
            org: u.org || null,
            orgLabel: u.orgLabel || '',
            botName: u.botName || '',
            role: u.role || 'member',
            executionSite: String(u.executionSite || 'dev198'),
            // P0b：用户自选 grok 模型（空 = 平台默认）；执行面 merge 后钉进 config
            grokModel: String(u.grokModel || ''),
            ...(u.antigravityModelPreference ? {antigravityModelPreference:u.antigravityModelPreference} : {}),
            // v1.50.2：端点模式下用户选的模型是**另一个字段**。不推下去的话
            // 执行面拿 grokModel（端点模式恒空）→ ensureGrokModelPin 回退到平台
            // 默认 grok-4.5，而 runner 的 `-m` 走的是端点模型 —— 两者只在
            // 「用户恰好也选了 grok-4.5」时一致。选 gpt-5.5 就会 config 钉
            // grok-4.5、实际跑 gpt-5.5、「什么模型」卡片报 grok-4.5，三处三个样。
            grokEndpointModel: String(u.grokEndpointModel || ''),
            endpointMode: subStateFor(store, u, 'xai')?.mode === 'endpoint',
            endpointHost: (() => {
              const raw = subStateFor(store, u, 'xai')?.baseUrl || ''
              try {
                return raw ? new URL(raw).hostname : ''
              } catch {
                return ''
              }
            })(),
            endpointContextWindow: Number(subStateFor(store, u, 'xai')?.contextWindow) || 0,
          }))
          return json(res, 200, { ok: true, users })
        }
        if (req.method === 'POST' && p === '/internal/release-announcements/publish') {
          const body = await readBody(req)
          try {
            const result = await releaseAnnouncements.publish(body)
            log('release announcement published', result.announcement.announcementId, `created=${result.created}`)
            return json(res, result.created ? 201 : 200, { ok: true, ...result })
          } catch (error) {
            const message = String(error?.message || error).slice(0, 160)
            return json(res, /already published/.test(message) ? 409 : 400, { ok: false, error: message })
          }
        }
        if (req.method === 'GET' && p === '/internal/release-announcements/pending') {
          const site = String(url.searchParams.get('site') || '').trim()
          if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(site)) {
            return json(res, 400, { ok: false, error: 'invalid site' })
          }
          const pending = releaseAnnouncements.pending(store.list(), { site, limit: 100 })
          return json(res, 200, { ok: true, pending, snapshot: releaseAnnouncements.snapshot() })
        }
        if (req.method === 'POST' && p === '/internal/release-announcements/ack') {
          const body = await readBody(req)
          try {
            const delivery = await releaseAnnouncements.ack(body)
            return json(res, 200, { ok: true, delivery })
          } catch (error) {
            return json(res, 400, { ok: false, error: String(error?.message || error).slice(0, 160) })
          }
        }
        if (req.method === 'POST' && p === '/internal/app-placement/set') {
          const body = await readBody(req)
          const uid = String(body.uid || '').trim()
          const site = String(body.site || '').trim()
          if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(site)) {
            return json(res, 400, { ok: false, error: 'invalid site' })
          }
          const user = store.get(uid)
          if (!user?.appId) return json(res, 404, { ok: false, error: 'unknown or inactive uid' })
          const current = String(user.executionSite || 'dev198')
          if (body.expectedSite && String(body.expectedSite) !== current) {
            return json(res, 409, { ok: false, error: 'execution site changed', current })
          }
          await store.upsert(uid, { executionSite: site })
          return json(res, 200, { ok: true, uid, site, previousSite: current })
        }
        if (req.method === 'POST' && p === '/internal/app-placement/claim') {
          const body = await readBody(req)
          const appId = String(body.appId || '').trim()
          const user = store.list().find((item) => item.active && item.appId === appId)
          if (!user) return json(res, 404, { ok: false, error: 'unknown active app' })
          const desiredSite = String(user.executionSite || 'dev198')
          if (String(body.site || '') !== desiredSite) {
            return json(res, 409, { ok: false, error: 'app assigned to another site', desiredSite })
          }
          const result = await appPlacements.claim(body)
          if (!result.ok) return json(res, 409, { ok: false, error: 'app lease held', lease: result.lease })
          return json(res, 200, { ok: true, lease: result.lease, reused: result.reused })
        }
        if (req.method === 'POST' && p === '/internal/app-placement/renew') {
          const body = await readBody(req)
          const appId = String(body.appId || '').trim()
          const user = store.list().find((item) => item.active && item.appId === appId)
          const desiredSite = String(user?.executionSite || 'dev198')
          if (!user || String(body.site || '') !== desiredSite) {
            return json(res, 409, { ok: false, error: 'app assignment changed', desiredSite })
          }
          const result = await appPlacements.renew(body)
          if (!result.ok) return json(res, 409, { ok: false, error: 'app lease lost' })
          return json(res, 200, { ok: true, lease: result.lease })
        }
        if (req.method === 'POST' && p === '/internal/app-placement/release') {
          const body = await readBody(req)
          const result = await appPlacements.release(body)
          return json(res, 200, result)
        }
        if (req.method === 'GET' && p === '/internal/app-placement') {
          const appId = String(url.searchParams.get('appId') || '').trim()
          if (!appId) return json(res, 400, { ok: false, error: 'appId required' })
          const user = store.list().find((item) => item.appId === appId)
          if (!user) return json(res, 404, { ok: false, error: 'unknown app' })
          return json(res, 200, {
            ok: true,
            uid: user.uid,
            site: String(user.executionSite || 'dev198'),
            lease: appPlacements.get(appId),
          })
        }
        if (req.method === 'POST' && p === '/internal/usage') {
          const body = await readBody(req)
          const uid = String(body.uid || '')
          if (store.get(uid)) await store.recordUsage(uid, { ok: body.ok !== false })
          return json(res, 200, { ok: true })
        }
        if (req.method === 'POST' && p === '/internal/tenant-key') {
          // 用户记录原本**没有租户维度**：两条现网记录 appId 不同、union_id 相同，
          // 说明的是"同一个人开了两个 App"，而不是"跨租户"——库里根本区分不了。
          // union_id 只在**同一开发者**下跨 App 通用，不同租户的值不可比，
          // 所以将来做身份合并，主键必须是 (tenantKey, unionId) 复合。
          // 这个端点先把 tenantKey 收下来。写入只在变化时发生（避免每条消息一次写盘）。
          const body = await readBody(req)
          const uid = String(body.uid || '')
          const tk = String(body.tenantKey || '').slice(0, 64)
          const u = store.get(uid)
          if (!u) return json(res, 404, { ok: false, error: 'unknown uid' })
          if (!tk) return json(res, 400, { ok: false, error: 'no tenantKey' })
          if (u.tenantKey !== tk) {
            await store.upsert(uid, { tenantKey: tk })
            log('tenant key recorded', uid, u.tenantKey ? '(changed)' : '(new)')
          }
          return json(res, 200, { ok: true, changed: u.tenantKey !== tk })
        }
        if (req.method === 'GET' && p === '/internal/identity-pending') {
          // union_id 接力第 2 棒的工单：执行面持 owner 凭据来认领。
          // 控制面**不碰 owner 凭据**（既有铁律），所以只出题不解题。
          const pending = []
          for (const u of store.list()) {
            if (!u.unionId) continue
            const needName = !u.realName
            // 没有 org、或 org 是「未经飞书确认」的（orgLabel 空且非管理员手填）
            // 都要认领一次。否则手填的 `product` 和自动识别的「产品」会分裂成两个
            // 部门层，同一个部门的同事互相看不见共享 skills。
            // 管理员显式手填的（orgManual）不动——那是人的决定，机器不覆盖。
            const needDept = !u.org || (!u.orgLabel && !u.orgManual)
            if (needName || needDept) {
              pending.push({ uid: u.uid, unionId: u.unionId, needName, needDept })
            }
          }
          return json(res, 200, { ok: true, pending })
        }
        if (req.method === 'POST' && p === '/internal/identity-resolved') {
          const body = await readBody(req)
          const who = String(body.uid || '')
          const u = store.get(who)
          if (!u) return json(res, 404, { ok: false, error: 'unknown uid' })
          const patch = {}
          const realName = String(body.name || '').trim().slice(0, 64)
          if (realName) {
            // 真实飞书姓名优先于 Bot 名当显示名（川哥要「直接显示飞书账号」）
            patch.realName = realName
            patch.name = realName
            patch.nameSource = 'directory'
          }
          const deptName = String(body.deptName || '').trim().slice(0, 64)
          if (deptName) {
            patch.org = deptNameToOrgSlug(deptName)
            patch.orgLabel = deptName
            patch.permHint = null
          }
          if (Object.keys(patch).length) {
            await store.upsert(who, patch)
            idFixTried.delete(who) // 同上：拿到真身份就重置重试额度
            log('identity resolved', who, realName || '-', deptName || '(无部门)')
          }
          return json(res, 200, { ok: true, applied: Object.keys(patch) })
        }
        if (req.method === 'POST' && p === '/internal/memory-digest') {
          // H-P3.2：执行面推来的记忆**摘要**（只有元数据，正文永远留在 dev198）。
          // 控制面在公网 → 一律当不可信输入处理：体积、条数、字段全部封顶后再落盘。
          const body = await readBody(req, 128 * 1024)
          const who = String(body.uid || '').trim()
          if (!store.get(who)) return json(res, 404, { ok: false, error: 'unknown uid' })
          const d = body.digest
          if (!d || typeof d !== 'object' || !Array.isArray(d.projects)) {
            return json(res, 400, { ok: false, error: 'bad digest' })
          }
          const clean = {
            uid: who,
            generatedAt: new Date().toISOString(), // 用服务端时间，不信客户端时钟
            receivedAt: Date.now(),
            truncated: Boolean(d.truncated),
            totals: {
              projects: Math.max(0, Math.min(9999, Number(d.totals?.projects) || 0)),
              pages: Math.max(0, Math.min(999999, Number(d.totals?.pages) || 0)),
              bytes: Math.max(0, Math.min(2 ** 40, Number(d.totals?.bytes) || 0)),
            },
            projects: d.projects.slice(0, 50).map((pr) => ({
              name: String(pr?.name || '').slice(0, 64),
              pages: Math.max(0, Math.min(99999, Number(pr?.pages) || 0)),
              lastUpdated: String(pr?.lastUpdated || '').slice(0, 32),
              items: (Array.isArray(pr?.items) ? pr.items : []).slice(0, 50).map((it) => ({
                title: String(it?.title || '').slice(0, 120),
                path: String(it?.path || '').slice(0, 200),
                bytes: Math.max(0, Math.min(2 ** 32, Number(it?.bytes) || 0)),
                updatedAt: String(it?.updatedAt || '').slice(0, 32),
              })),
            })),
          }
          await memoryDigests.put(who, clean)
          log('memory digest', who, `pages=${clean.totals.pages}`, `projects=${clean.totals.projects}`)
          return json(res, 200, { ok: true })
        }
        if (req.method === 'POST' && p === '/internal/memory-mirror') {
          // H-P1：执行面推来的全文镜像（正文已在执行面 scrub）。公网入口 →
          // 不可信输入姿态：条数/字段/体积全部封顶后再落盘（600，仅本人+admin 可读）。
          const body = await readBody(req, 8 * 1024 * 1024)
          const who = String(body.uid || '').trim()
          if (!store.get(who)) return json(res, 404, { ok: false, error: 'unknown uid' })
          const m = body.mirror
          if (!m || typeof m !== 'object' || !Array.isArray(m.pages)) {
            return json(res, 400, { ok: false, error: 'bad mirror' })
          }
          const clean = {
            uid: who,
            generatedAt: new Date().toISOString(),
            truncated: Boolean(m.truncated),
            totals: {
              pages: Math.max(0, Math.min(9999, Number(m.totals?.pages) || 0)),
              bytes: Math.max(0, Math.min(2 ** 40, Number(m.totals?.bytes) || 0)),
            },
            pages: m.pages.slice(0, 300).map((pg) => ({
              workspace: String(pg?.workspace || '').slice(0, 64),
              project: String(pg?.project || '').slice(0, 64),
              path: String(pg?.path || '').slice(0, 200),
              title: String(pg?.title || '').slice(0, 120),
              note: pg?.note ? String(pg.note).slice(0, 200) : null,
              tier: ['working', 'episodic', 'semantic', 'procedural'].includes(String(pg?.tier || ''))
                ? String(pg.tier)
                : null,
              lifecycle: ['short', 'mid', 'long'].includes(String(pg?.lifecycle || ''))
                ? String(pg.lifecycle)
                : 'long',
              cognitiveType: ['episodic', 'semantic'].includes(String(pg?.cognitiveType || ''))
                ? String(pg.cognitiveType)
                : 'semantic',
              kind: ['fact', 'rule', 'decision', 'gotcha'].includes(String(pg?.kind || ''))
                ? String(pg.kind)
                : 'fact',
              // H-0065 分类来源（多跳白名单：bridge 产出 → 本白名单 → dashboard 徽章。
              // 2026-08-10 真机：漏了这跳，执行面 source=auto 落了盘、界面永远没徽章）
              classifySource: ['auto', 'manual', 'default'].includes(String(pg?.classifySource || ''))
                ? String(pg.classifySource)
                : 'default',
              classifyConfidence:
                Number.isFinite(Number(pg?.classifyConfidence)) &&
                Number(pg.classifyConfidence) >= 0 && Number(pg.classifyConfidence) <= 1
                  ? Math.round(Number(pg.classifyConfidence) * 100) / 100
                  : null,
              expiresAt: pg?.expiresAt ? String(pg.expiresAt).slice(0, 32) : null,
              autoExpire: Boolean(pg?.autoExpire),
              expired: Boolean(pg?.expired),
              pinned: Boolean(pg?.pinned),
              createdAt: pg?.createdAt ? String(pg.createdAt).slice(0, 32) : null,
              lastAccessedAt: pg?.lastAccessedAt ? String(pg.lastAccessedAt).slice(0, 32) : null,
              accessCount: Math.max(0, Math.min(10 ** 9, Number(pg?.accessCount) || 0)),
              updatedAt: String(pg?.updatedAt || '').slice(0, 32),
              bytes: Math.max(0, Math.min(2 ** 32, Number(pg?.bytes) || 0)),
              // 三态：true 能语义检索 / false 在库里但搜不到 / null 向量状态读不到。
              // 不能用 Boolean() 压成两态——「读不到」和「没有」在界面上必须能分开说。
              hasVector: typeof pg?.hasVector === 'boolean' ? pg.hasVector : null,
              content: String(pg?.content || '').slice(0, 64_000),
            })),
            vectors:
              m.vectors && typeof m.vectors === 'object'
                ? {
                    total: Math.max(0, Math.min(9999, Number(m.vectors.total) || 0)),
                    withVector: Math.max(0, Math.min(9999, Number(m.vectors.withVector) || 0)),
                    missing: Math.max(0, Math.min(9999, Number(m.vectors.missing) || 0)),
                    source: m.vectors.source
                      ? {
                          model: String(m.vectors.source.model || '').slice(0, 64),
                          dim: Math.max(0, Math.min(65536, Number(m.vectors.source.dim) || 0)),
                          mixed: Array.isArray(m.vectors.source.mixed)
                            ? m.vectors.source.mixed.slice(0, 5).map((x) => ({
                                model: String(x?.model || '').slice(0, 64),
                                dim: Math.max(0, Math.min(65536, Number(x?.dim) || 0)),
                                n: Math.max(0, Math.min(99999, Number(x?.n) || 0)),
                              }))
                            : null,
                        }
                      : null,
                  }
                : null,
            syncLedger:
              m.syncLedger && typeof m.syncLedger === 'object'
                ? {
                    tracked: Math.max(0, Math.min(9999, Number(m.syncLedger.tracked) || 0)),
                    synced: Math.max(0, Math.min(9999, Number(m.syncLedger.synced) || 0)),
                    quarantined: Math.max(0, Math.min(9999, Number(m.syncLedger.quarantined) || 0)),
                    lastSyncAt: m.syncLedger.lastSyncAt
                      ? String(m.syncLedger.lastSyncAt).slice(0, 32)
                      : null,
                    recent: (Array.isArray(m.syncLedger.recent) ? m.syncLedger.recent : [])
                      .slice(0, 20)
                      .map((r) => ({
                        path: String(r?.path || '').slice(0, 200),
                        at: r?.at ? String(r.at).slice(0, 32) : null,
                      })),
                  }
                : null,
            quarantined: (Array.isArray(m.quarantined) ? m.quarantined : [])
              .slice(0, 100)
              .map((q) => ({
                path: String(q?.path || '').slice(0, 200),
                hit: (Array.isArray(q?.hit) ? q.hit : []).slice(0, 5).map((x) => String(x).slice(0, 24)),
                at: String(q?.at || '').slice(0, 32),
              })),
            soul: String(m.soul || '').slice(0, 16_000),
            profiles: (Array.isArray(m.profiles) ? m.profiles : []).slice(0, 10).map((f) => ({
              key: String(f?.key || '').slice(0, 32),
              label: String(f?.label || '').slice(0, 64),
              desc: String(f?.desc || '').slice(0, 300),
              scope: String(f?.scope || '').slice(0, 64),
              rel: String(f?.rel || '').slice(0, 120),
              exists: Boolean(f?.exists),
              content: String(f?.content || '').slice(0, 16_000),
            })),
            // 记忆系统健康。⚠️ 这个白名单是逐字段拷贝的，**新字段不加就静默丢弃**
            // ——执行面 3aae526 起就在推 health，而落盘的一直是这个 clean，
            // 于是生产 11 个镜像无一带 health，界面永远拿不到判据。
            health: cleanHealth(m.health),
            // H-D3 双真源冲突（SOUL vs 常驻记忆）：用户后台「记忆校准」仲裁卡的数据。
            // scanOk=false 必须原样透传——「检测暂不可用」与「无冲突」在界面上必须分开说。
            conflicts:
              m.conflicts && typeof m.conflicts === 'object'
                ? {
                    scanOk: m.conflicts.scanOk !== false,
                    lastScanAt: m.conflicts.lastScanAt ? String(m.conflicts.lastScanAt).slice(0, 32) : null,
                    lastOkScanAt: m.conflicts.lastOkScanAt
                      ? String(m.conflicts.lastOkScanAt).slice(0, 32)
                      : null,
                    error: m.conflicts.error ? String(m.conflicts.error).slice(0, 160) : null,
                    open: (Array.isArray(m.conflicts.open) ? m.conflicts.open : []).slice(0, 20).map((c) => ({
                      id: String(c?.id || '').slice(0, 16),
                      topic: String(c?.topic || '').slice(0, 120),
                      soul: { excerpt: String(c?.soul?.excerpt || '').slice(0, 600) },
                      memory: {
                        excerpt: String(c?.memory?.excerpt || '').slice(0, 600),
                        path: String(c?.memory?.path || '').slice(0, 200),
                        project: String(c?.memory?.project || '').slice(0, 64),
                        updatedAt: c?.memory?.updatedAt ? String(c.memory.updatedAt).slice(0, 32) : null,
                      },
                      detectedAt: c?.detectedAt ? String(c.detectedAt).slice(0, 32) : null,
                    })),
                    dismissed: Math.max(0, Math.min(999, Number(m.conflicts.dismissed) || 0)),
                    resolved: (Array.isArray(m.conflicts.resolved) ? m.conflicts.resolved : [])
                      .slice(0, 10)
                      .map((r) => ({
                        id: String(r?.id || '').slice(0, 16),
                        topic: String(r?.topic || '').slice(0, 120),
                        choice: ['memory', 'soul', 'custom', 'dismiss'].includes(String(r?.choice || ''))
                          ? String(r.choice)
                          : '',
                        decidedAt: r?.decidedAt ? String(r.decidedAt).slice(0, 32) : null,
                      })),
                  }
                : null,
          }
          await memoryManage.saveMirror(who, clean)
          log('memory mirror', who, `pages=${clean.totals.pages}`, `q=${clean.quarantined.length}`)
          return json(res, 200, { ok: true })
        }
        if (req.method === 'GET' && p === '/internal/memory-ops') {
          const who = String(url.searchParams.get('uid') || '').trim()
          if (!store.get(who)) return json(res, 404, { ok: false, error: 'unknown uid' })
          return json(res, 200, { ok: true, ops: await memoryManage.pendingOps(who) })
        }
        if (req.method === 'POST' && p === '/internal/memory-ops-result') {
          const body = await readBody(req, 256 * 1024)
          const who = String(body.uid || '').trim()
          if (!store.get(who)) return json(res, 404, { ok: false, error: 'unknown uid' })
          const results = (Array.isArray(body.results) ? body.results : []).slice(0, 40).map((r) => ({
            id: String(r?.id || '').slice(0, 16),
            ok: Boolean(r?.ok),
            error: r?.error ? String(r.error).slice(0, 160) : undefined,
          }))
          const st = await memoryManage.applyResults(who, results)
          return json(res, 200, { ok: true, ...st })
        }
        if (req.method === 'POST' && p === '/internal/autologin') {
          // 飞书卡片按钮用的免登链接（7 天、可重复点）。只给已存在的账号签。
          const body = await readBody(req)
          const who = String(body.uid || '').trim()
          if (!store.get(who)) return json(res, 404, { ok: false, error: 'unknown uid' })
          const link = sessions.issueAutoLogin(who)
          return json(res, 200, {
            ok: true,
            url: link.url,
            // 同一个 token 的补授权入口。执行面别自己拼 URL——base 与 token 格式
            // 都是控制面的实现细节，拼错了表现为卡片按钮点开是 400。
            upgradeUrl: `${BASE_URL}/au/${link.token}`,
            expiresInSec: link.expiresInSec,
          })
        }
        if (req.method === 'GET' && p === '/internal/perm-pending') {
          // 需求 2 的控制面侧来源：开通/补齐时发现缺飞书权限 → 执行面拉去推
          // 授权卡片。applyUrl 是**飞书自己在错误报文里给的**官方申请链接。
          const now = Date.now()
          const cooldown = Number(process.env.PERM_NOTIFY_COOLDOWN_MS || 24 * 3600 * 1000)
          const pending = []
          for (const u of store.list()) {
            if (!u.active || !u.appId || !u.openId) continue
            const h = u.permHint
            if (!h?.applyUrl) continue
            const last = h.notifiedAt ? Date.parse(h.notifiedAt) : 0
            if (now - last <= cooldown) continue
            pending.push({
              uid: u.uid,
              appId: u.appId,
              openId: u.openId,
              scope: h.scope || 'contact',
              applyUrl: h.applyUrl,
              reason: h.reason || '',
            })
          }
          return json(res, 200, { ok: true, pending })
        }
        if (req.method === 'POST' && p === '/internal/perm-notified') {
          const body = await readBody(req)
          const who = String(body.uid || '')
          const u = store.get(who)
          if (u?.permHint) {
            await store.upsert(who, {
              permHint: { ...u.permHint, notifiedAt: new Date().toISOString() },
            })
          }
          return json(res, 200, { ok: true })
        }
        if (req.method === 'GET' && p === '/internal/upgrade-pending') {
          // H-P6：平台加了权限/事件订阅后，存量用户需要重扫一次确认才生效。
          // 判定靠 addonsRev（授权当时记下的 addons 指纹）与当前 H_ADDONS_REV
          // 比对 —— **不是靠管理员记得自己改过什么**。
          //
          // 没有 addonsRev 的存量记录一律算"待补"：这个字段是 v1.11.0 才有的，
          // 而这批人恰恰就是没授过新事件的那批。宁可多问一次，也别让事件永远
          // 收不到（那种失败是静默的，不报错、不告警）。
          const now = Date.now()
          const cooldown = Number(process.env.UPGRADE_NOTIFY_COOLDOWN_MS || 72 * 3600 * 1000)
          const maxPushes = Number(process.env.UPGRADE_NOTIFY_MAX || 3)
          const pending = []
          for (const u of store.list()) {
            if (!u.active || !u.appId || !u.openId) continue
            if (u.addonsRev === H_ADDONS_REV) continue
            const h = u.upgradeHint || {}
            // 同一版 addons 最多打扰 maxPushes 次，之后只留管理台手动兜底
            if (h.rev === H_ADDONS_REV && (h.pushes || 0) >= maxPushes) continue
            const last = h.rev === H_ADDONS_REV && h.notifiedAt ? Date.parse(h.notifiedAt) : 0
            if (now - last <= cooldown) continue
            pending.push({ uid: u.uid, appId: u.appId, openId: u.openId, rev: H_ADDONS_REV })
          }
          return json(res, 200, { ok: true, pending, rev: H_ADDONS_REV })
        }
        if (req.method === 'POST' && p === '/internal/upgrade-notified') {
          const body = await readBody(req)
          const who = String(body.uid || '')
          const u = store.get(who)
          if (u) {
            // 计数按 rev 归零：换了一版 addons 就重新给 maxPushes 次机会
            const h = u.upgradeHint || {}
            const same = h.rev === H_ADDONS_REV
            await store.upsert(who, {
              upgradeHint: {
                rev: H_ADDONS_REV,
                pushes: (same ? h.pushes || 0 : 0) + 1,
                notifiedAt: new Date().toISOString(),
              },
            })
          }
          return json(res, 200, { ok: true })
        }
        if (req.method === 'GET' && p === '/internal/upgrade-confirm-pending') {
          // 授权刚生效、还没告诉用户的。让用户**不用回来问**——他在手机上点完
          // 授权，最自然的下一步就是回飞书问"好了吗"，而沙箱里的助手看不到
          // 控制面的用户记录，答不了（2026-07-26 真机踩到）。
          const pending = []
          for (const u of store.list()) {
            if (!u.active || !u.appId || !u.openId || !u.upgradeConfirm) continue
            pending.push({ uid: u.uid, appId: u.appId, openId: u.openId, rev: u.upgradeConfirm.rev })
          }
          return json(res, 200, { ok: true, pending })
        }
        if (req.method === 'POST' && p === '/internal/upgrade-confirmed') {
          const body = await readBody(req)
          const who = String(body.uid || '')
          if (store.get(who)) await store.upsert(who, { upgradeConfirm: null })
          return json(res, 200, { ok: true })
        }
        if (req.method === 'GET' && p === '/internal/auth-status') {
          // 「授权好了吗」的真值来源。网关层直接拿这个回答，不经 LLM ——
          // 助手在沙箱里看不到这些字段，让它猜必然猜到别的系统上去。
          const who = String(url.searchParams.get('uid') || '').trim()
          const u = store.get(who)
          if (!u) return json(res, 404, { ok: false, error: 'unknown uid' })
          const link = sessions.issueAutoLogin(who)
          return json(res, 200, {
            ok: true,
            uid: who,
            addons: {
              upToDate: u.addonsRev === H_ADDONS_REV,
              // 只回是否一致 + 当前版本，不回他的旧指纹（对用户无意义）
              current: H_ADDONS_REV,
              everGranted: Boolean(u.addonsRev),
            },
            ...Object.fromEntries(
              ENGINES.map((id) => {
                const st = subStateFor(store, u, id)
                return [id, { bound: Boolean(st?.bound), needRebind: Boolean(st?.needRebind) }]
              }),
            ),
            engine: sanitizeEngine(u.engine),
            dashboardUrl: link.url,
            upgradeUrl: `${BASE_URL}/au/${link.token}`,
          })
        }
        if (req.method === 'GET' && p === '/internal/rebind-pending') {
          // B2：needRebind 且冷却期外的 → bridge 拉去主动推飞书卡片
          const now = Date.now()
          const cooldown = Number(process.env.REBIND_COOLDOWN_MS || 6 * 3600 * 1000)
          const pending = []
          // Phase C1：person 视角 + 同人去重——订阅是人的，别给一个人的每个
          // Bot 各推一张重绑卡（骚扰翻倍，信息量为零）。
          const seenPerson = new Set()
          for (const u of store.list()) {
            if (!u.active || !u.appId || !u.openId) continue
            if (u.personId && seenPerson.has(u.personId)) continue
            let hit = false
            for (const prov of ENGINES) {
              const st = subStateFor(store, u, prov)
              if (st?.needRebind) {
                const last = st?.rebindNotifiedAt ? Date.parse(st.rebindNotifiedAt) : 0
                if (now - last > cooldown) {
                  pending.push({ uid: u.uid, appId: u.appId, openId: u.openId, provider: prov })
                  hit = true
                }
              }
            }
            if (hit && u.personId) seenPerson.add(u.personId)
          }
          return json(res, 200, { ok: true, pending })
        }
        if (req.method === 'POST' && p === '/internal/rebind-notified') {
          const body = await readBody(req)
          const uid = String(body.uid || '')
          const prov = PROVIDERS[body.provider]?.id || 'xai'
          if (store.get(uid)) {
            await landSubState({ store }, uid, prov, { rebindNotifiedAt: new Date().toISOString() })
          }
          return json(res, 200, { ok: true })
        }
        if (req.method === 'GET' && p === '/internal/share-pending') {
          // H-0086：H-0028 分享创建后，接收方 Bot 主动发提醒卡（B2 模式：
          // 控制面出清单，执行面发卡回报）。只返回接收方可送达（active +
          // appId + openId 齐全）的条目——执行面拿到的都是能直接发的。
          const pending = []
          for (const share of skillsStore.shareNotifyPending()) {
            const to = store.get(share.toUid)
            if (!to?.active || !to.appId || !to.openId) continue
            const from = store.get(share.fromUid)
            pending.push({
              id: share.id,
              name: share.name,
              fromUid: share.fromUid,
              fromName: from?.realName || from?.name || share.fromUid,
              toUid: share.toUid,
              appId: to.appId,
              openId: to.openId,
            })
          }
          return json(res, 200, { ok: true, pending })
        }
        if (req.method === 'POST' && p === '/internal/share-notified') {
          const body = await readBody(req)
          return json(res, 200, await skillsStore.shareMarkNotified(String(body.id || '')))
        }
        if (req.method === 'POST' && p === '/internal/scope-import') {
          // 权限导入助手：执行面把缺口 JSON 暂存过来，换回网页 URL 放进引导卡
          // 按钮。JSON 最大见过 38KB（415 项），readBody 默认 64KB 不够余量，
          // 显式放到 128KB。
          const body = await readBody(req, 128 * 1024)
          const r = await scopeImports.put({
            uid: body.uid,
            appId: body.appId,
            importJson: body.importJson,
            consoleUrl: body.consoleUrl,
            summary: body.summary,
            missingCount: body.missingCount,
          })
          if (!r.ok) return json(res, 400, r)
          return json(res, 200, { ok: true, id: r.id, url: `${BASE_URL}/import-helper/${r.id}` })
        }
        if (req.method === 'GET' && p === '/internal/skills') {
          // 执行面同步器：只给元数据（sha 变了才拉正文，省流量）。
          // org 层 pending（双审批未批）不下发。key 是跨层唯一句柄。
          const skills = skillsStore
            .list()
            .filter((s) => s.status === 'active')
            .map((s) => ({
              key: s.key,
              name: s.name,
              layer: s.layer,
              sha256: s.sha256,
              size: s.size,
              // E3：附件指纹；null=无附件。执行面据此决定要不要拉附件清单。
              refsSha: skillRefs.refsSha(s.key),
            }))
          return json(res, 200, { ok: true, skills })
        }
        if (req.method === 'POST' && p === '/internal/skills-publish') {
          // owner 私有目录不是 L0 真源。发布必须走控制面固定 platform 层，经过
          // 危险扫描 + 共享隐私扫描，再由执行面同步器落盘并回报 installedSha。
          const body = await readBody(req, 160 * 1024)
          const result = await publishPlatformSkill(skillsStore, body)
          if (result.ok) log('platform skill published', result.key, result.sha256.slice(0, 8))
          return json(res, result.ok ? 200 : 400, result)
        }
        if (req.method === 'GET' && p === '/internal/skill') {
          // 正文按 key 取（query 传参——user 层 key 含 '/'，路径段解析不动它）
          const s = skillsStore.get(url.searchParams.get('key') || '')
          if (!s) return json(res, 404, { ok: false, error: 'unknown skill' })
          return json(res, 200, {
            ok: true,
            skill: { name: s.name, layer: s.layer, sha256: s.sha256, content: s.content },
          })
        }
        if (req.method === 'GET' && p === '/internal/skill-status') {
          const key = url.searchParams.get('key') || ''
          const skill = skillsStore.get(key)
          if (!skill) return json(res, 404, { ok: false, error: 'unknown skill' })
          return json(res, 200, {
            ok: true,
            key,
            sha256: skill.sha256,
            installedSha: skill.installedSha || '',
            installedAt: skill.installedAt || null,
            status: skill.status,
          })
        }
        if (req.method === 'POST' && p === '/internal/skill-action') {
          const body = await readBody(req, 160 * 1024)
          const uid = String(body.uid || '')
          const user = store.get(uid)
          if (!user) return json(res, 404, { ok: false, error: 'unknown uid' })
          const action = String(body.action || '')
          if (!['create', 'update', 'fork_update'].includes(action)) {
            return json(res, 400, { ok: false, error: 'bad skill action' })
          }
          const name = String(body.name || '').trim()
          const targetLayer = `user:${uid}`
          const targetKey = `user:${uid}/${name}`
          if (body.targetKey && String(body.targetKey) !== targetKey) {
            return json(res, 403, { ok: false, error: 'target skill is outside user layer' })
          }
          if (action === 'update') {
            const current = skillsStore.get(targetKey)
            if (!current || current.layer !== targetLayer) {
              return json(res, 404, { ok: false, error: 'target personal skill not found' })
            }
          }
          let origin = { type: 'bot-assisted', sourceUrl: `proposal:${String(body.proposalId || '').slice(0, 80)}` }
          if (action === 'fork_update') {
            const sourceKey = String(body.sourceKey || '')
            const source = skillsStore.get(sourceKey)
            const visible = source && (
              source.layer === 'platform' || (user.org && source.layer === `org:${user.org}`)
            )
            if (!visible) return json(res, 403, { ok: false, error: 'shared skill is not visible to user' })
            if (source.name !== name) return json(res, 400, { ok: false, error: 'fork target name mismatch' })
            if (!body.sourceSha || String(body.sourceSha) !== String(source.sha256 || '')) {
              return json(res, 409, { ok: false, error: 'shared source skill changed; regenerate proposal' })
            }
            // 2026-08-09 劫持防线：fork content 必须包含共享正文。引擎缺陷曾把
            // 全新模板空壳当 fork 送来（30 行、无 source 正文），带原名落 L2
            // 覆盖 L0 = 租户静默降级且 bot-assisted-fork 永不跟随上游自愈
            // （lark-schedule-collab / lark-whiteboard-lite 真机两例）。
            // 不含 source 正文的 content 不配叫 fork，fail fast。
            if (!String(body.content || '').includes(String(source.content || '').trimEnd())) {
              return json(res, 400, { ok: false, error: 'fork content must contain the shared source body' })
            }
            origin = { type: 'bot-assisted-fork', sourceUrl: sourceKey }
          }
          const result = await skillsStore.upsertContent({
            name,
            content: String(body.content || ''),
            layer: targetLayer,
            origin,
            summaryZh: String(body.summaryZh || ''),
            createdBy: uid,
            expectedSha: String(body.expectedSha || ''),
            revisionMeta: {
              reason: `bot-${action}`,
              proposalId: String(body.proposalId || '').slice(0, 80),
            },
          })
          if (!result.ok) {
            return json(res, result.code === 'STALE' ? 409 : 400, result)
          }
          log('bot skill action', uid, action, result.key, result.skill.sha256.slice(0, 8))
          return json(res, 200, {
            ok: true,
            changed: result.changed,
            key: result.key,
            name: result.skill.name,
            sha256: result.skill.sha256,
            status: result.skill.status,
          })
        }
        if (req.method === 'POST' && p === '/internal/skills-installed') {
          const body = await readBody(req)
          await skillsStore.markInstalled(String(body.key || body.name || ''), body.sha256)
          return json(res, 200, { ok: true })
        }
        if (req.method === 'GET' && p === '/internal/skill-refs') {
          // E3：某 skill 的附件清单（path+sha+size）。key 走 query（user 层 key 含 '/'）。
          const key = url.searchParams.get('key') || ''
          if (!skillsStore.get(key)) return json(res, 404, { ok: false, error: 'unknown skill' })
          return json(res, 200, { ok: true, refs: skillRefs.listRefs(key) })
        }
        if (req.method === 'GET' && p === '/internal/skill-ref') {
          // E3：单个附件正文，base64（附件可为二进制，如模板渲染图）。
          const key = url.searchParams.get('key') || ''
          const refPath = url.searchParams.get('path') || ''
          if (!skillsStore.get(key)) return json(res, 404, { ok: false, error: 'unknown skill' })
          try {
            const buf = skillRefs.readRef(key, refPath)
            return json(res, 200, { ok: true, ref: { path: refPath, contentBase64: buf.toString('base64') } })
          } catch (e) {
            return json(res, 404, { ok: false, error: `unknown ref: ${String(e.message || e).slice(0, 80)}` })
          }
        }
        if (req.method === 'POST' && p === '/internal/skill-refs-put') {
          // E3：全量替换某 skill 的附件集合（种子脚本/管理入口）。安全门在 store 内：
          // 路径白名单 + 上限 + 文本危险扫描 + 共享层基础隐私扫描。
          const body = await readBody(req, Math.ceil(REFS_LIMITS.maxTotalBytes * 1.4))
          const key = String(body.key || '').trim()
          const rec = skillsStore.get(key)
          if (!rec) return json(res, 404, { ok: false, error: 'unknown skill' })
          try {
            const result = skillRefs.replaceRefs(key, rec.layer, Array.isArray(body.files) ? body.files : [])
            log('skill refs put', key, `files=${result.count}`)
            return json(res, 200, { ok: true, ...result })
          } catch (e) {
            return json(res, 400, { ok: false, error: String(e.message || e).slice(0, 200) })
          }
        }
        if (req.method === 'POST' && p === '/internal/register-link') {
          const body = await readBody(req)
          const link = sessions.issueRegisterLink({
            uid: String(body.uid || '').trim(),
            engine: body.engine,
            org: String(body.org || '').trim(),
          })
          log('register link issued')
          return json(res, 200, { ok: true, url: link.url, expiresInSec: link.expiresInSec })
        }
        if (req.method === 'GET' && p.startsWith('/internal/bot-cred/')) {
          if (!botStore) return json(res, 503, { ok: false, error: 'register disabled' })
          const appId = p.slice('/internal/bot-cred/'.length)
          const entry = await botStore.getEncrypted(appId)
          if (!entry) return json(res, 404, { ok: false, error: 'unknown appId' })
          // 返回与 dev198 accounts 完全同构的加密条目（appSecret 仍是 {iv,tag,ct}）
          return json(res, 200, { ok: true, account: entry })
        }
        /**
         * v1.51.0 · owner 端点绑定的**非敏感元数据**——bridge 的「什么模型」
         * 卡片用。与 /internal/creds/owner 分开：卡片只需要 host/model/窗口，
         * 没必要把 API key 也搬一趟。
         */
        if (req.method === 'GET' && p === '/internal/owner-endpoint') {
          const st = await ownerEndpoint.load()
          return json(res, 200, {
            ok: true,
            bound: Boolean(st.bound),
            host: st.host || '',
            model: st.model || '',
            contextWindow: Number(st.contextWindow) || 0,
          })
        }
        if (req.method === 'GET' && p.startsWith('/internal/creds/')) {
          const uid = p.slice('/internal/creds/'.length)
          /**
           * v1.51.0 · Owner Bot 的凭据分支 —— 在 store 查询**之前**提前返回。
           *
           * owner 不在 users store（进去就会被 /internal/users 下发、被同步器
           * 当租户 App 启动），所以走独立存储。返回形状与租户端点模式逐字段
           * 相同：执行面 makeCredentialSync 的 grok 分支一个字不用改。
           *
           * 未绑定 → xai:null 且**不带 needRebind**：执行面 owner 分支据此
           * 静默 fall through 走本机 auth.json（device OAuth），行为与本功能
           * 上线前完全一致——解绑即回退，没有第二条要维护的回退代码路径。
           */
          if (uid === 'owner') {
            const st = await ownerEndpoint.load()
            let key = ''
            if (st.bound) {
              try {
                key = (await vault.read('owner'))?.xaiEndpoint?.api_key || ''
              } catch (err) {
                log('owner vault read error', String(err.message || err).slice(0, 120))
                return json(res, 500, { ok: false, error: 'vault error' })
              }
            }
            const ready = Boolean(st.bound && key && st.model)
            return json(res, 200, {
              ok: true,
              uid: 'owner',
              engine: 'grok',
              // 绑了 key 但没选模型：与租户同语义——不下发凭据，让执行面
              // 报「还没选模型」而不是放行到 grok 自己挑（会挑到图像模型）。
              xaiNeedsModel: Boolean(st.bound && key && !st.model),
              xai: ready
                ? {
                    mode: 'endpoint',
                    access: key,
                    base_url: st.baseUrl,
                    model: st.model,
                    context_window: Number(st.contextWindow) || 0,
                    candidates: (st.models || []).map((m) => m.id || m).filter(Boolean),
                  }
                : null,
              kimi: null,
              xaiNeedRebind: false,
              kimiNeedRebind: false,
            })
          }
          const user = store.get(uid)
          if (!user) return json(res, 404, { ok: false, error: 'unknown uid' })
          let cred = null
          let kimiRevoked = false
          try {
            // Kimi Code 的 access token 实测仅 15 分钟。旧版只靠 20 分钟
            // token-manager 轮询，会留下必现的过期窗口；每次任务拉凭据前按需
            // 保鲜，并由 token-manager 的 per-person 锁合并并发刷新。
            if (sanitizeEngine(user.engine) === 'kimi') {
              const fresh = await tokenManager.ensureFreshKimi(user)
              if (fresh.error && !fresh.revoked) {
                return json(res, 503, { ok: false, error: 'kimi refresh failed' })
              }
              kimiRevoked = Boolean(fresh.revoked)
            }
            // Phase C1：person 条目优先、uid 条目兜底的合并读——同一个人的
            // 任何一个 Bot 拉凭据，拿到的都是同一份订阅。
            cred = await readMergedCreds(vault, user)
            if (kimiRevoked) cred = { ...cred, kimi: null }
          } catch (err) {
            log('vault read error', uid, String(err.message || err).slice(0, 120))
            return json(res, 500, { ok: false, error: 'vault error' })
          }
          // 只下发 access —— refresh_token 永不出控制面。needRebind 让执行面
          // 区分「从未绑定」与「绑过但订阅授权失效」，给用户不同提示。
          // Phase B：apikey 型订阅（智谱/MiniMax）。envVar/ompModel 一并下发
          // ——执行面不自持第二份注册表，避免两份漂移（单一真源在 providers.mjs）。
          const subs = {}
          for (const prov of Object.values(PROVIDERS)) {
            if (prov.authType !== 'apikey') continue
            const c = cred?.[prov.id]?.api_key
            subs[`${prov.id}NeedRebind`] = Boolean(subStateFor(store, user, prov.id)?.needRebind)
            if (!c) {
              subs[prov.id] = null
              continue
            }
            // v1.19.0 模型动态化：存量绑定没有列表 → 现场补一次（同步，
            // 国内直连数百 ms）；超 24h 旧 → 后台刷不阻塞本次
            let st = subStateFor(store, user, prov.id) || {}
            const ageMs = st.modelsAt ? Date.now() - Date.parse(st.modelsAt) : Infinity
            if (!st.models?.length) {
              const d = await discoverModels(prov.id, c)
              if (d.ok) {
                await landSubState({ store }, uid, prov.id, {
                  models: d.models,
                  modelsAt: new Date().toISOString(),
                })
                st = subStateFor(store, user, prov.id) || {}
              }
            } else if (ageMs > 24 * 3600 * 1000) {
              void discoverModels(prov.id, c)
                .then(
                  (d) =>
                    d.ok &&
                    landSubState({ store }, uid, prov.id, {
                      models: d.models,
                      modelsAt: new Date().toISOString(),
                    }),
                )
                .catch(() => {})
            }
            const list = (st.models || []).map((m) => m.id)
            // 首选：用户显式选的（仍在列表内才认）> 厂商列表最新（跳过已知
            // 解析异常的默认黑名单，用户手选不受限）> 兜底
            const bad = new Set(prov.knownBadDefaults || [])
            const autoPick = list.find((id) => !bad.has(id)) || list[0] || prov.fallbackModel
            const picked =
              user.engineModels?.[prov.id] && list.includes(user.engineModels[prov.id])
                ? user.engineModels[prov.id]
                : autoPick
            subs[prov.id] = {
              api_key: c,
              envVar: prov.envVar,
              model: `${prov.ompProvider}/${picked}`,
              // 执行面还要与 omp catalog 求交集（omp 拒跑 catalog 外模型），
              // 候选按新→旧下发，runner 挑第一个 omp 认识的
              candidates: list,
              ompProvider: prov.ompProvider,
              fallbackModel: prov.fallbackModel,
            }
          }
          /**
           * v1.48.0 · grok 的两种绑定模式在这里汇流成同一个 `xai` 对象。
           *
           * 两种模式的 key 都放在 `access` 字段 —— 执行面拿它注入 `XAI_API_KEY`，
           * 那一段代码一个字都不用改。端点模式额外带 `base_url`（注入
           * `GROK_MODELS_BASE_URL`）和 `model`（`-m` 用）。
           *
           * 端点模式**没绑模型就不下发凭据**：宁可让任务报「还没选模型」，
           * 也不能放行到 grok 自己挑默认——实测它会挑到图像模型，那种失败
           * 表现为答非所问，比直接报错难查得多。
           */
          const xaiSub = subStateFor(store, user, 'xai')
          let xaiPayload = null
          if (xaiSub?.mode === 'endpoint' && cred?.xaiEndpoint?.api_key) {
            const model = resolveEndpointModel(user.grokEndpointModel, xaiSub.models)
            xaiPayload = model
              ? {
                  mode: 'endpoint',
                  access: cred.xaiEndpoint.api_key,
                  base_url: cred.xaiEndpoint.base_url || xaiSub.baseUrl || '',
                  model,
                  // 0 / 缺失 = 用户没设，执行面不写覆盖、由 grok 自己兜底
                  context_window: Number(xaiSub.contextWindow) || 0,
                  candidates: (xaiSub.models || []).map((m) => m.id || m).filter(Boolean),
                }
              : null
          }
          return json(res, 200, {
            ok: true,
            uid,
            engine: sanitizeEngine(user.engine),
            xaiNeedsModel: xaiSub?.mode === 'endpoint' && Boolean(cred?.xaiEndpoint?.api_key) && !xaiPayload,
            xai: xaiPayload
              ? xaiPayload
              : cred?.xai?.access
              ? {
                  mode: 'device',
                  access: cred.xai.access,
                  expires_at: cred.xai.expires_at,
                  email: cred.xai.email || '',
                  user_id: cred.xai.user_id || '',
                }
              : null,
            kimi: cred?.kimi?.access_token
              ? {
                  access_token: cred.kimi.access_token,
                  expires_at: cred.kimi.expires_at,
                  expires_in: cred.kimi.expires_in,
                }
              : null,
            xaiNeedRebind: Boolean(subStateFor(store, user, 'xai')?.needRebind),
            kimiNeedRebind: Boolean(subStateFor(store, user, 'kimi')?.needRebind),
            ...subs,
          })
        }
        return json(res, 404, { ok: false, error: 'not found' })
      }

      // ── admin 管理台（ADMIN_PASSWORD + admin cookie）──────────
      if (p === '/admin' || p.startsWith('/admin/')) {
        if (req.method === 'POST' && p === '/admin/login') {
          const body = await readBody(req)
          if (!ADMIN_PASSWORD || body.password !== ADMIN_PASSWORD) {
            return json(res, 401, { ok: false, error: '密码错误' })
          }
          res.writeHead(200, {
            'Set-Cookie': sessions.issueAdminCookie(),
            'Content-Type': 'application/json; charset=utf-8',
          })
          return res.end(JSON.stringify({ ok: true }))
        }
        if (req.method === 'GET' && p === '/admin/logout') {
          return html(res, 302, '', {
            'Set-Cookie': 'hadm=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax',
            Location: '/admin',
          })
        }
        if (req.method === 'POST' && p === '/admin/company-ontology/login') {
          const body = await readBody(req)
          if (!COMPANY_ONTOLOGY_PASSWORD || body.password !== COMPANY_ONTOLOGY_PASSWORD) {
            return json(res, 401, { ok: false, error: '密码错误' })
          }
          res.writeHead(200, {
            'Set-Cookie': sessions.issueOntologyCookie(),
            'Content-Type': 'application/json; charset=utf-8',
          })
          return res.end(JSON.stringify({ ok: true }))
        }
        if (req.method === 'GET' && p === '/admin/company-ontology/logout') {
          return html(res, 302, '', {
            'Set-Cookie': 'hont=; Path=/admin; Max-Age=0; HttpOnly; Secure; SameSite=Lax',
            Location: '/admin/company-ontology',
          })
        }
        const isAdmin = sessions.verifyAdminCookie(req.headers.cookie)
        const isOntology = isAdmin || sessions.verifyOntologyCookie(req.headers.cookie)
        // F5.4 滑动续期：活跃管理员不再隔天被踢（原 12h 硬过期）
        if (isAdmin) {
          const renewed = sessions.renewAdminCookie(req.headers.cookie)
          if (renewed) res.setHeader('Set-Cookie', renewed)
        } else if (isOntology) {
          const renewed = sessions.renewOntologyCookie(req.headers.cookie)
          if (renewed) res.setHeader('Set-Cookie', renewed)
        }
        if (req.method === 'GET' && p === '/admin') {
          if (!ADMIN_PASSWORD) return html(res, 503, errorPage('管理台未启用（ADMIN_PASSWORD 未配置）'))
          if (!isAdmin) return html(res, 200, adminLoginPage())
          const users = store.list()
          const linked = new Set(users.map((u) => u.appId).filter(Boolean))
          const unlinkedBots = botStore
            ? (await botStore.list()).filter((b) => !linked.has(b.appId))
            : []
          void backfillDisplayNames().catch(() => {}) // 缺显示名的后台补抓，不阻塞
          const skills = skillsStore.list()
          // 组织聚合：users.org ∪ skills 的 org: 层 → {name, members, skills}
          const orgMap = new Map()
          for (const u of users) {
            if (!u.org) continue
            const o = orgMap.get(u.org) || { name: u.org, label: '', members: 0, skills: 0 }
            // 中文部门名当不了层名（层名限小写 ASCII），所以层名是 slug、展示用
            // orgLabel。装 L1 skills 时管理员填的是 slug，面板两个都要给出来。
            if (u.orgLabel && !o.label) o.label = u.orgLabel
            o.members += 1
            orgMap.set(u.org, o)
          }
          for (const s of skills) {
            if (!s.layer.startsWith('org:')) continue
            const name = s.layer.slice(4)
            const o = orgMap.get(name) || { name, members: 0, skills: 0 }
            o.skills += 1
            orgMap.set(name, o)
          }
          const recoveryView = await orphanRecovery.view()
          return html(res, 200, adminPage({
            users,
            unlinkedBots,
            skills,
            orgs: [...orgMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
            // 当前 addons 指纹：用户表据此标出谁还没补授权
            addonsRev: H_ADDONS_REV,
            // Phase C：person 视角（绑定状态真源 + 一人多 Bot 聚簇/归属标注）
            persons: store.listPersons(),
            orphanRecovery: recoveryView,
            runtimeMetrics: runtimeMetrics.view(),
            architecture: await architectureSnapshot('page-render', recoveryView),
            issueTrackerUrl: ISSUE_TRACKER_URL,
            // v1.51.0：Owner Bot 引擎面板（当前绑定状态 + 可选模型列表）
            ownerEndpoint: await ownerEndpoint.load(),
          }))
        }
        if (req.method === 'GET' && p === '/admin/company-ontology') {
          if (!COMPANY_ONTOLOGY_PASSWORD && !isAdmin) {
            return html(res, 503, errorPage('Ontology 独立入口未启用'))
          }
          if (!isOntology) return html(res, 200, companyOntologyLoginPage())
          return html(res, 200, companyOntologyDashboardPage({ isAdmin }), {
            'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
            'Referrer-Policy': 'no-referrer',
          })
        }
        if (req.method === 'GET' && p === '/admin/api/company-ontology') {
          if (!isOntology) return json(res, 401, { ok: false, error: 'unauthorized' })
          try {
            const status = await collectCompanyOntologyStatus({
              releaseProvenance: await releaseProvenance.inspect(),
            })
            return json(res, status.ok ? 200 : 503, { ok: status.ok, status })
          } catch (error) {
            log('company ontology status error', String(error?.message || error).slice(0, 120))
            return json(res, 503, { ok: false, error: 'company ontology status unavailable' })
          }
        }
        if (req.method === 'GET' && p === '/admin/api/company-ontology/approvals') {
          if (!isOntology) return json(res, 401, { ok: false, error: 'unauthorized' })
          return json(res, 200, { ok: true, approvals: companyOntologyApprovals.snapshot() })
        }
        if (req.method === 'POST' && p === '/admin/api/company-ontology/approvals') {
          if (!isOntology) return json(res, 401, { ok: false, error: 'unauthorized' })
          const body = await readBody(req)
          const action = String(body.action || '')
          try {
            if (action === 'update') {
              const approvals = await companyOntologyApprovals.update(body)
              return json(res, 200, { ok: true, approvals })
            }
            if (action === 'apply_recommendations') {
              if (String(body.confirm || '') !== 'APPLY_ENGINEERING_RECOMMENDATIONS') {
                return json(res, 400, { ok: false, error: 'engineering recommendation confirmation required' })
              }
              const approvals = await companyOntologyApprovals.applyRecommendations()
              return json(res, 200, { ok: true, approvals })
            }
            if (action === 'reset') {
              if (String(body.confirm || '') !== 'RESET_ENGINEERING_SIMULATION') {
                return json(res, 400, { ok: false, error: 'engineering simulation reset confirmation required' })
              }
              const approvals = await companyOntologyApprovals.reset()
              return json(res, 200, { ok: true, approvals })
            }
            return json(res, 400, { ok: false, error: 'unknown approval simulation action' })
          } catch (error) {
            log('company ontology approval simulation error', String(error?.message || error).slice(0, 120))
            return json(res, 400, { ok: false, error: String(error?.message || 'approval simulation failed').slice(0, 120) })
          }
        }
        if (!isAdmin) return json(res, 401, { ok: false, error: 'unauthorized' })
        if (req.method === 'GET' && p === '/admin/api/orphans') {
          return json(res, 200, { ok: true, ...(await orphanRecovery.view()) })
        }
        if (req.method === 'GET' && p === '/admin/api/runtime') {
          return json(res, 200, { ok: true, runtime: runtimeMetrics.view() })
        }
        if (req.method === 'GET' && p === '/admin/api/architecture') {
          return json(res, 200, { ok: true, architecture: await architectureSnapshot('poll') })
        }
        if (p === '/admin/api/grok-cli') {
          if (!isAdmin) return json(res, 403, {error:'需要管理员权限'})
          if (req.method === 'GET') return json(res, 200, cliJobs.read())
          if (req.method === 'POST') {
            if (req.headers['x-h-admin-action'] !== 'grok-cli') return json(res, 403, {error:'请求来源无效'})
            const body = await readBody(req)
            try { return json(res, 202, cliJobs.submit(body)) }
            catch (error) { return json(res, 409, {error:error.message}) }
          }
        }
        if (req.method === 'GET' && p === '/admin/api/architecture/events') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-store',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          })
          res.write('retry: 5000\n\n')
          architectureClients.add(res)
          writeArchitectureEvent(res, await architectureSnapshot('sse-connect'))
          req.on('close', () => architectureClients.delete(res))
          return
        }
        if (req.method === 'POST' && p === '/admin/api/orphan') {
          const body = await readBody(req)
          const orphanId = String(body.orphanId || '')
          const action = String(body.action || '')
          const result = await orphanRecovery.enqueue(orphanId, action, { confirm: String(body.confirm || '') })
          log('admin orphan op', action, orphanId.slice(0, 16), result.ok ? 'queued' : 'rejected')
          return json(res, result.ok ? 200 : 400, result)
        }
        /**
         * v1.51.0 · Owner Bot 的 grok 自定义端点绑定（管理台版）。
         *
         * 与租户版（/api/subscribe-endpoint*）逻辑对齐——同一套 SSRF 校验、
         * 同一套「GET /models 验活 + 拿真实模型表」、同一套「没选模型不下发」，
         * 但落点完全隔离：元数据进 owner-endpoint.json、key 进 vault 键 'owner'，
         * 不碰 users store（O2：租户链零接触）。鉴权靠上面统一的 isAdmin gate。
         */
        if (req.method === 'POST' && p === '/admin/api/owner-endpoint') {
          const body = await readBody(req)
          const v = await validateEndpointUrl(body.url)
          if (!v.ok) return json(res, 400, { ok: false, error: v.error })
          const key = String(body.key || '').trim()
          if (!key || key.length < 8 || key.length > 512) {
            return json(res, 400, { ok: false, error: 'API key 为空或长度不合理' })
          }
          const cw = normalizeContextWindow(body.contextWindow)
          if (!cw.ok) return json(res, 400, { ok: false, error: cw.error })
          const d = await discoverEndpointModels(v.url, key)
          if (!d.ok) return json(res, 400, { ok: false, error: d.error })
          await vault.merge('owner', { xaiEndpoint: { api_key: key, base_url: v.url } })
          await ownerEndpoint.save({
            bound: true,
            baseUrl: v.url,
            host: (() => {
              try {
                return new URL(v.url).hostname
              } catch {
                return ''
              }
            })(),
            // 换网关后旧选的模型多半不在新池子里——清掉逼着重选，
            // 不留「看着选着、实际跑不了」的残值（与租户版同语义）。
            model: '',
            contextWindow: cw.value,
            models: d.models,
            modelsAt: new Date().toISOString(),
            boundAt: new Date().toISOString(),
          })
          log('owner endpoint bound', v.url, `models=${d.models.length}`)
          return json(res, 200, { ok: true, models: d.models.map((m) => m.id) })
        }
        /**
         * v1.64.0 · owner 侧刷新模型列表。语义与租户版
         * `/api/endpoint-models-refresh` 逐条对齐：复用 vault 里的 key、
         * 重跑 SSRF 校验、失败保留旧列表、**不动已选模型**。
         */
        if (req.method === 'POST' && p === '/admin/api/owner-endpoint-refresh') {
          const st = await ownerEndpoint.load()
          if (!st.bound) return json(res, 400, { ok: false, error: '还没有绑定自定义接口地址' })
          let ep = null
          try {
            ep = (await vault.read('owner'))?.xaiEndpoint || null
          } catch (err) {
            log('owner vault read error', String(err.message || err).slice(0, 120))
            return json(res, 500, { ok: false, error: 'vault error' })
          }
          if (!ep?.api_key || !ep?.base_url) {
            return json(res, 400, { ok: false, error: '找不到已保存的接口凭据，请重新绑定一次' })
          }
          const v = await validateEndpointUrl(ep.base_url)
          if (!v.ok) return json(res, 400, { ok: false, error: v.error })
          const d = await discoverEndpointModels(v.url, ep.api_key)
          if (!d.ok) return json(res, 400, { ok: false, error: d.error })
          const diff = diffModelIds(st.models, d.models, st.model)
          await ownerEndpoint.update({
            models: d.models,
            modelsAt: new Date().toISOString(),
            // 同租户版：被下架就清，不留「看着还选着、实际跑不了」的残值。
            ...(diff.dropped ? { model: '' } : {}),
          })
          log(
            'owner endpoint models refreshed',
            `total=${diff.total}`,
            `added=${diff.added.length}`,
            `removed=${diff.removed.length}`,
            diff.dropped ? 'current-dropped' : '',
          )
          return json(res, 200, {
            ok: true,
            models: d.models.map((m) => m.id),
            added: diff.added,
            removed: diff.removed,
            dropped: diff.dropped,
          })
        }
        if (req.method === 'POST' && p === '/admin/api/owner-endpoint-model') {
          const st = await ownerEndpoint.load()
          if (!st.bound) return json(res, 400, { ok: false, error: '还没有绑定自定义接口地址' })
          const body = await readBody(req)
          const picked = resolveEndpointModel(body.model, st.models)
          if (!picked) {
            return json(res, 400, { ok: false, error: '请从列表里选一个模型（自定义接口没有默认模型可用）' })
          }
          await ownerEndpoint.update({ model: picked })
          log('owner endpoint model', picked)
          return json(res, 200, { ok: true, model: picked })
        }
        if (req.method === 'POST' && p === '/admin/api/owner-endpoint-context') {
          const st = await ownerEndpoint.load()
          if (!st.bound) return json(res, 400, { ok: false, error: '还没有绑定自定义接口地址' })
          const body = await readBody(req)
          const cw = normalizeContextWindow(body.contextWindow)
          if (!cw.ok) return json(res, 400, { ok: false, error: cw.error })
          await ownerEndpoint.update({ contextWindow: cw.value })
          log('owner endpoint context window', String(cw.value || '(引擎默认)'))
          return json(res, 200, { ok: true, contextWindow: cw.value })
        }
        if (req.method === 'POST' && p === '/admin/api/owner-endpoint-clear') {
          await vault.merge('owner', { xaiEndpoint: null })
          await ownerEndpoint.clear()
          log('owner endpoint cleared')
          return json(res, 200, { ok: true })
        }
        if (req.method === 'POST' && p === '/admin/api/user') {
          const body = await readBody(req)
          const uid = String(body.uid || '')
          if (!store.get(uid)) return json(res, 404, { ok: false, error: 'unknown uid' })
          if (body.action === 'activate') await store.upsert(uid, { active: true })
          else if (body.action === 'deactivate') await store.upsert(uid, { active: false })
          else if (body.action === 'engine') {
            if (!ENGINES.includes(body.engine)) return json(res, 400, { ok: false, error: '引擎不合法' })
            await store.upsert(uid, { engine: body.engine })
          } else if (body.action === 'role') {
            // H-P3.3：三档角色。leader 可发布/审批**本部门**公司部门层。
            const role = String(body.role || 'member')
            if (!ROLES.has(role)) return json(res, 400, { ok: false, error: '角色不合法' })
            const u = store.get(uid)
            if (role === 'leader' && !u?.org) {
              return json(res, 400, { ok: false, error: '先给该用户设部门，再设为负责人' })
            }
            await store.upsert(uid, { role })
          } else if (body.action === 'org') {
            // 空串=移出组织。org 变更经同步器下发，执行面热加载重启该 App 换挂载。
            const org = String(body.org || '').trim()
            if (org && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(org)) {
              return json(res, 400, { ok: false, error: '部门名只能用小写字母、数字、连字符（如 sales-team）' }) // prettier-ignore
            }
            // 手填时 slug 即展示名（清掉自动读来的飞书原名，免得两者打架）。
            // orgManual 标记让自动识别绕开这条——人的决定优先于机器。
            await store.upsert(uid, { org: org || null, orgLabel: null, orgManual: Boolean(org) })
          } else return json(res, 400, { ok: false, error: 'unknown action' })
          log('admin op', body.action, `uid=${uid}`, body.engine || body.org || '')
          return json(res, 200, { ok: true })
        }
        if (req.method === 'POST' && p === '/admin/api/link') {
          const body = await readBody(req)
          const uid = String(body.uid || '').trim()
          const appId = String(body.appId || '')
          if (!/^[A-Za-z0-9_.-]{1,64}$/.test(uid)) return json(res, 400, { ok: false, error: 'bad uid' })
          if (!botStore) return json(res, 503, { ok: false, error: 'no bot-store' })
          const bot = await botStore.getEncrypted(appId)
          if (!bot) return json(res, 404, { ok: false, error: 'unknown appId' })
          await store.upsert(uid, { appId, openId: bot.openId || '', active: true })
          log('admin link', `uid=${uid}`, appId)
          return json(res, 200, { ok: true })
        }
        if (req.method === 'POST' && p === '/admin/api/register-link') {
          // 通用开通链接：不预分配账号名、不预设部门。谁扫谁开通——账号名由飞书
          // 身份派生、显示名取 Bot 名、部门扫码后自动读（读不到标待认领）。
          // 同一条链接可以发给多个人，各自扫各自成号。
          const body = await readBody(req)
          const existing = body.existing === true
          const link = sessions.issueRegisterLink({ engine: body.engine, existing })
          log('admin register-link', '(通用链接)', link.engine, existing ? '允许选已有App' : '')
          return json(res, 200, { ok: true, url: link.url, engine: link.engine, existing })
        }
        if (req.method === 'POST' && p === '/admin/api/register-upgrade') {
          // H-P5 增量授权：给**已存在**的用户 Bot 补权限/事件订阅。
          // 用户重扫一次二维码确认权限 diff 即可，不用逐个进开发者后台发版审核。
          // 典型场景：平台新增了一个事件订阅（如"用户进入与机器人的会话"），
          // 新用户走 addons 自动带上，存量用户就靠这条链路补齐。
          if (!registerFlows) return json(res, 503, { ok: false, error: '注册暂未开放' })
          if (!botStore) return json(res, 503, { ok: false, error: 'no bot-store' })
          const body = await readBody(req)
          const appId = String(body.appId || '').trim()
          if (!/^cli_[A-Za-z0-9]+$/.test(appId)) {
            return json(res, 400, { ok: false, error: 'bad appId' })
          }
          // 只允许升级本平台已托管的 Bot —— 否则这就成了「给任意 App 요求授权」
          // 的通用入口，管理员密码一泄就是横向面。
          const known = await botStore.getEncrypted(appId)
          if (!known) return json(res, 404, { ok: false, error: '该 appId 不在本平台托管范围内' })
          try {
            const flow = await registerFlows.start('feishu', null, { appId })
            const qrDataUri = await QRCode.toDataURL(flow.qrUrl, { margin: 1, width: 240 })
            log('admin register-upgrade', appId, `flow=${flow.id}`)
            return json(res, 200, {
              ok: true,
              flowId: flow.id,
              qrUrl: flow.qrUrl,
              qrDataUri,
              mode: flow.mode,
              appId,
            })
          } catch (err) {
            log('admin register-upgrade error', String(err.message || err).slice(0, 200))
            return json(res, 502, { ok: false, error: '发起增量授权失败，请重试' })
          }
        }
        if (req.method === 'GET' && p === '/admin/api/skill-search') {
          const r = await marketSearch(url.searchParams.get('q'), log, skillsStore)
          return json(res, r.ok ? 200 : r.code, r)
        }
        // 管理员可读任意层正文（他本来就能装/删/改，读是更弱的权限）
        if (req.method === 'GET' && p === '/admin/api/skill-content') {
          const s = skillsStore.get(String(url.searchParams.get('key') || ''))
          if (!s) return json(res, 404, { ok: false, error: '该 skill 不存在（可能已被移除）' })
          return json(res, 200, {
            ok: true,
            name: s.name,
            layer: s.layer,
            size: s.size,
            content: s.content || '',
          })
        }
        if (req.method === 'POST' && p === '/admin/api/skill') {
          const body = await readBody(req, 160 * 1024) // 手动创建/本地导入内容最大 100KB
          if (body.action === 'summary') {
            const r = await skillsStore.setSummary(String(body.key || ''), body.summaryZh)
            return json(res, r.ok ? 200 : 404, r)
          }
          const r = await handleSkillMutation(skillsStore, body, {
            layer: String(body.layer || 'platform'),
            actor: 'admin',
            log,
          })
          return json(res, r.ok ? 200 : r.code || 400, r)
        }
        if (req.method === 'GET' && p === '/admin/api/context') {
          // 上下文装配实况（B 档白盒）。走 admin 会话鉴权，与 /admin/api/memory 同档。
          // ⚠️ 它最初被误放进 /internal/ 分支 —— 那里按路径前缀进入，
          // '/admin/...' 永远匹配不到，于是成了死代码、管理台点了报 not found。
          const who = String(url.searchParams.get('uid') || '').trim()
          if (!store.get(who)) return json(res, 404, { ok: false, error: 'unknown uid' })
          return json(res, 200, { ok: true, context: await memoryManage.getContext(who) })
        }
        if (req.method === 'GET' && p === '/admin/api/memory') {
          // H-P1 管理台：查看任一用户的记忆概览 + 隔离清单（admin 会话专属）
          const who = String(url.searchParams.get('uid') || '').trim()
          const u = store.get(who)
          if (!u) return json(res, 404, { ok: false, error: 'unknown uid' })
          const mirror = await memoryManage.getMirror(who)
          const ops = await memoryManage.status(who)
          // engine 只用于**显示**是哪个引擎，不再拿它推断记忆状态。
          // 原注释写「kimi/omp 的记忆尚未接入引擎，概览为空是预期」——该前提
          // 2026-08-01 已被证伪：kimi 用户的 ai-memory 实例在跑、MCP 挂着、
          // 向量覆盖 100%、检索带 RRF 分数。按引擎猜空只会把「他还没攒下记忆」
          // 和「他的记忆系统坏了」继续糊成一件事，而这正是要答的那个问题。
          // 真结论在 mirror.health（判据真源 = 执行面 lib/memory-health.mjs）。
          return json(res, 200, { ok: true, mirror, ops, engine: u.engine || 'grok' })
        }
        return json(res, 404, { ok: false, error: 'not found' })
      }

      // ── dashboard（cookie session）─────────────────────────
      const uid = sessions.verifyCookie(req.headers.cookie)
      // F5.4 滑动续期：带有效 cookie 的任何 dashboard/api 请求都可能换发新
      // cookie（每小时最多一次）。开着的页面每分钟轮询 → 自动续命不掉线。
      if (uid) {
        const renewed = sessions.renewCookie(req.headers.cookie)
        if (renewed) res.setHeader('Set-Cookie', renewed)
      }
      if (req.method === 'GET' && p === '/dashboard') {
        // F5.4：未登录不再无言跳首页——给明确的取链接指引（302 到 / 用户
        // 只看到落地页，不知道自己为什么"登不上"，07-28 川哥实录）
        if (!uid)
          return html(
            res,
            401,
            errorPage(
              '登录已过期或尚未登录。回飞书对你的智能助手发「配置」，点击新链接即可进入（聊天记录里 30 天内的「打开我的后台」按钮也可以直接点）。',
            ),
          )
        const user = store.get(uid)
        if (!user) return html(res, 400, errorPage('账号不存在，请回飞书重新获取链接'))
        const all = skillsStore.list().filter((s) => s.status === 'active')
        // 我的（L2 个人层，可管理）+ 共享（L0 平台 + 本人 org 的 L1，只读）
        const mySkills = all.filter((s) => s.layer === `user:${uid}`)
        const sharedSkills = all.filter(
          (s) => s.layer === 'platform' || (user.org && s.layer === `org:${user.org}`),
        )
        const authz = url.searchParams.get('authz') || ''
        // H-P3.2：记忆摘要只服务给本人（管理员另有入口），且只有元数据
        const digest = await memoryDigests.get(uid)
        // Phase A（Person 层）：同一个人的全部助手。person 为空（身份未齐 /
        // 单账号）时给空数组——页面只在 ≥2 个时渲染切换器，单助手体验不变。
        const person = store.personOf(uid)
        const agents = person ? store.agentsOfPerson(person.personId) : []
        // Phase C1：绑定状态 person 真源（孤账号回退 user 级），UI 只认这份
        const subs = Object.fromEntries(ENGINES.map((id) => [id, subStateFor(store, user, id)]))
        // v1.62.0 · 线路切换控件要知道「两份凭据是否都真的在」。subState 的
        // bound 两种绑定都写 true 分不出是谁的，所以按 vault 合并读取证——
        // 只出布尔，凭据内容绝不进页面。
        const xaiCreds = await readMergedCreds(vault, user).catch(() => null)
        const loginSeat = loginSeatFor(user)
        const agyVerifySeat = canVerifySeat(loginSeat)
        return html(
          res,
          200,
          dashboardPage(user, {
            mySkills,
            sharedSkills,
            authz,
            authzEnabled: FEISHU_AUTHZ_ENABLED,
            memory: digest,
            memoryStale: digest ? memoryDigests.isStale(digest) : false,
            agents,
            subs,
            schedules: store.listSchedules(uid),
            agyVerifySeat,
            grokModeReady: grokModeEnabled(user),
            grokVersion: grokModeEnabled(user) ? grokVersionSummary() : null,
            agyExecutionReady: await executionReady(user,loginSeat),
            agyCatalog: agyVerifySeat ? await readSeatCatalog(user, loginSeat) : null,
            agyLoginReachable: !agyVerifySeat && Boolean(await lookupLoginApp(user, loginSeat)),
            // P0b：grok 模型选择器数据（current=用户选择，available=Bot 上报）
            grokModel: {
              current: user.grokModel || '',
              available: Array.isArray(user.grokModelsAvailable) ? user.grokModelsAvailable : [],
              defaultModel: user.grokModelsDefault || 'grok-4.7',
            },
            // v1.48.0：自定义端点绑定。`allowed` 关着时整段不渲染——灰度期
            // 让没开放的用户看见一个点了会 403 的入口，比不给入口更糟。
            endpointBinding: {
              allowed: endpointBindingAllowed(ENDPOINT_GATE, uid),
              mode: subs.xai?.mode || '',
              baseUrl: subs.xai?.baseUrl || '',
              models: (subs.xai?.models || []).map((m) => m.id || m).filter(Boolean),
              current: user.grokEndpointModel || '',
              contextWindow: Number(subs.xai?.contextWindow) || 0,
              // v1.64.0：列表是绑定/刷新那一刻的快照，不会自己更新。把快照时间
              // 摆出来，用户才知道「网关新上的模型没出现」该点刷新，而不是以为
              // 平台坏了或者网关没上。
              modelsAt: subs.xai?.modelsAt || '',
              // v1.62.0：线路切换控件的渲染条件（双份凭据都在才显示）
              hasSubCreds: Boolean(xaiCreds?.xai),
              hasEndpointCreds: Boolean(xaiCreds?.xaiEndpoint?.api_key),
            },
          }),
        )
      }
      if (p.startsWith('/api/')) {
        if (!uid) return json(res, 401, { ok: false, error: 'unauthorized' })
        const user = store.get(uid)
        if (!user) return json(res, 401, { ok: false, error: 'unknown user' })
        if (req.method === 'POST' && ['/api/antigravity/engine','/api/grok/mode'].includes(p)) {
          if (req.headers.origin !== new URL(BASE_URL).origin ||
              req.headers['content-type']?.split(';')[0].trim() !== 'application/json')
            return json(res,403,{ok:false,error:'请在本人后台操作'})
          if (p === '/api/grok/mode') return await handleGrokMode(req,res,uid)
          return await handleAgyEngine(req,res,'web',uid)
        }

        // 新用户可能先打开后台、后完成第一次 Bot 对话。模型目录由 Grok CLI
        // 在首次任务时生成，再经 context report 回传；页面不能永远停在首次渲染
        // 的空列表。只返回当前登录 uid 的白名单模型元数据，供待同步占位区轮询。
        if (req.method === 'GET' && p === '/api/model-state') {
          const available = Array.isArray(user.grokModelsAvailable)
            ? user.grokModelsAvailable.slice(0, 20).map((x) => cap(x, 64)).filter(Boolean)
            : []
          return json(res, 200, {
            ok: true,
            engine: sanitizeEngine(user.engine),
            current: cap(user.grokModel, 64) || '',
            available,
            defaultModel: cap(user.grokModelsDefault, 64) || 'grok-4.7',
            updatedAt: cap(user.grokModelsAt, 40) || null,
          })
        }

        /**
         * Phase A · 助手切换。这是全站唯一一扇「跨 uid」的门，判定只认
         * store 的 personId（服务端派生），前端传什么都越不过去：
         * 只有会话 uid 与目标 uid 同属一个非空 person 才放行，然后给目标
         * uid 换发会话 cookie —— 其余所有 /api/* 继续按 cookie uid 隔离，
         * 一行都不用改。
         */
        // P0b（2026-08-03）：用户自选 grok 模型。空值 = 恢复平台默认。
        // 校验两层：形状白名单（对话模型 grok-N 系，imagine/build 不收）+
        // 已知可用列表内（列表来自 Bot 上报的 models_cache，随 CLI 自动更新——
        // grok-4.6 上线后无需改平台代码即可被选）。列表还没上报时只做形状校验，
        // 钉入端 ensureGrokModelPin 仍会按池校验兜底，不会把不存在的名字写死。
        if (req.method === 'POST' && p === '/api/antigravity/catalog-readback') {
          const seat = loginSeatFor(user)
          if (!canVerifySeat(seat) || req.headers.origin !== new URL(BASE_URL).origin ||
              req.headers['content-type']?.split(';')[0].trim() !== 'application/json')
            return json(res,403,{ok:false})
          const body = await readBody(req,45000)
          const ok = await acceptCatalogReadback(store,user,seat,body)
          return json(res,ok ? 200 : 409,{ok})
        }

        if (req.method === 'POST' && p === '/api/antigravity/model-preference') {
          if (req.headers.origin !== new URL(BASE_URL).origin ||
              req.headers['content-type']?.split(';')[0].trim() !== 'application/json')
            return json(res, 403, { ok:false, error:'请在本人后台保存' })
          const seat = loginSeatFor(user)
          const catalog = canVerifySeat(seat) && await readSeatCatalog(user, seat)
          if (!catalog) return json(res, 403, { ok:false, error:'当前助手没有已核验的 Antigravity 席位' })
          const body = await readBody(req)
          if (!body || Object.keys(body).length !== 1 || typeof body.model !== 'string')
            return json(res, 400, { ok:false, error:'请选择本席位的模型' })
          if (body.model && (catalog.stale || !catalog.models.some(m => m.id === body.model)))
            return json(res, 409, { ok:false, error:'模型目录已变化，请重新核对' })
          if(user.engine==='antigravity' && body.model && !body.model.startsWith('gemini-')) return json(res,409,{ok:false,error:'当前 H 执行器支持 Gemini 模型'})
          await store.upsert(uid, { antigravityModelPreference:body.model })
          return json(res, 200, { ok:true, model:body.model })
        }

        if (req.method === 'POST' && p === '/api/model') {
          const body = await readBody(req)
          const v = String(body.model || '').trim()
          if (v) {
            if (!/^grok-[a-z0-9.-]{1,40}$/.test(v) || /imagine|build/.test(v)) {
              return json(res, 400, { ok: false, error: '模型名不合法' })
            }
            const avail = Array.isArray(user.grokModelsAvailable) ? user.grokModelsAvailable : []
            if (avail.length && !avail.includes(v)) {
              return json(res, 400, {
                ok: false,
                error: '该模型不在你的可用列表里（列表随助手下一次任务自动刷新）',
              })
            }
          }
          await store.upsert(uid, { grokModel: v })
          log('user model choice', uid, v || '(platform-default)')
          return json(res, 200, { ok: true, model: v })
        }

        if (req.method === 'POST' && p === '/api/agent-switch') {
          const body = await readBody(req)
          const target = String(body.uid || '')
          if (!target || !store.samePerson(uid, target)) {
            return json(res, 403, { ok: false, error: '无权切换到该助手' })
          }
          res.setHeader('Set-Cookie', sessions.issueCookie(target))
          log('agent switch', uid, '->', target)
          return json(res, 200, { ok: true })
        }

        if (req.method === 'GET' && p === '/api/skill-search') {
          const r = await marketSearch(url.searchParams.get('q'), log, skillsStore)
          return json(res, r.ok ? 200 : r.code, r)
        }
        // H-0028：分享双视角列表（收件箱 + 发出管理）。显示名服务端补齐，
        // 不把 users 全表暴露给前端。
        if (req.method === 'GET' && p === '/api/skill-shares') {
          const lists = skillsStore.shareList({ uid })
          const nameOf = (u2) => {
            const rec = store.get(u2)
            return rec?.realName || rec?.name || u2
          }
          const dress = (s) => ({ ...s, fromName: nameOf(s.fromUid), toName: nameOf(s.toUid) })
          return json(res, 200, {
            ok: true,
            outgoing: lists.outgoing.map(dress),
            incoming: lists.incoming.map(dress),
          })
        }
        // H-0028：可分享对象 = 全员已激活用户（v1.58.1 川哥拍板放开；姓名在
        // 公司通讯录本就互见，安全防护在接收方确认/隐私门/同名拒绝三道门）。
        if (req.method === 'GET' && p === '/api/share-targets') {
          const targets = store
            .list()
            .filter((u2) => u2.active && u2.appId && u2.uid !== uid)
            .map((u2) => ({ uid: u2.uid, name: u2.realName || u2.name || u2.uid, orgLabel: u2.orgLabel || '' }))
          return json(res, 200, { ok: true, targets })
        }
        /**
         * H-P4.1 · skill 正文只读。
         *
         * 在此之前用户只看得到 skill 的名字和简介——「装了什么」可见，「它让助手
         * 怎么做事」不可见。方法论落在 L0 层之后这块就成了白盒的唯一缺口。
         *
         * 可见性必须服务端判，不能信前端传什么就读什么：只放行**该用户实际挂载
         * 得到的三层**（平台 / 本部门 / 自己），越界一律 403 —— 否则任意用户
         * 猜个 `user:<别人uid>/<名字>` 就能读到别人的私有 skill。
         */
        if (req.method === 'GET' && p === '/api/skill-content') {
          const key = String(url.searchParams.get('key') || '')
          const s = skillsStore.get(key)
          if (!s) return json(res, 404, { ok: false, error: '该 skill 不存在（可能已被移除）' })
          const visible =
            s.layer === 'platform' ||
            s.layer === `user:${uid}` ||
            (Boolean(user.org) && s.layer === `org:${user.org}`)
          if (!visible) return json(res, 403, { ok: false, error: '无权查看该 skill' })
          return json(res, 200, {
            ok: true,
            name: s.name,
            layer: s.layer,
            size: s.size,
            // platform / org 层是平台或部门负责人维护的，用户只读；自己的可以改
            editable: s.layer === `user:${uid}`,
            sha256: s.sha256,
            summaryZh: s.summaryZh || '',
            content: s.content || '',
          })
        }
        if (req.method === 'GET' && p === '/api/skill-revisions') {
          const key = String(url.searchParams.get('key') || '')
          const skill = skillsStore.get(key)
          if (!skill || skill.layer !== `user:${uid}`) {
            return json(res, 403, { ok: false, error: '只能查看自己 skill 的版本' })
          }
          return json(res, 200, { ok: true, revisions: await skillRevisions.list(key) })
        }
        if (req.method === 'GET' && p === '/api/context') {
          // 用户自己的「助手怎么工作」白盒。**接口无 uid 参数位**——uid 恒取会话，
          // 与 /api/memory 同一条结构性隔离（想指别人连参数都不存在）。
          //
          // 与管理台那份的差别不是"界面少显示几行"，而是**服务端就不下发**：
          // engine.bin 是执行机上的文件系统路径，属于内部拓扑，租户拿了没用、
          // 泄露了有害。纵深防御的原则是敏感字段根本不出后端。
          const c = await memoryManage.getContext(uid)
          if (!c) return json(res, 200, { ok: true, context: null })
          const { engine, ...rest } = c
          return json(res, 200, {
            ok: true,
            context: { ...rest, engine: { version: engine?.version ?? null } },
          })
        }
        if (req.method === 'GET' && p === '/api/memory') {
          // H-P1：只回**本人**的镜像与队列——uid 恒取会话，接口无 uid 参数
          //（结构性隔离：想指别人连参数位都不存在）。
          const mirror = await memoryManage.getMirror(uid)
          const ops = await memoryManage.status(uid)
          return json(res, 200, { ok: true, mirror, ops })
        }
        if (req.method === 'POST' && p === '/api/memory-op') {
          // 用户操作只入队；执行面轮询后在**该用户自己的实例**上执行。
          const body = await readBody(req, 128 * 1024)
          const kind = String(body.action || '')
          if (!['create', 'edit', 'delete', 'soul', 'profile', 'profile-reset', 'resolve-conflict'].includes(kind)) {
            return json(res, 400, { ok: false, error: 'bad action' })
          }
          const PROFILE_KEYS = ['soul', 'agents-global', 'agents-workspace', 'rules']
          const op = { kind }
          if (kind === 'resolve-conflict') {
            // H-D3 仲裁判决：只带 conflictId + 选择，正文替换发生在执行面
            //（那边持有磁盘真源做乐观锁）。id 是执行面生成的 12 位 hash。
            const cid = String(body.conflictId || '').trim()
            if (!/^[0-9a-f]{6,16}$/.test(cid)) return json(res, 400, { ok: false, error: 'bad conflictId' })
            const choice = String(body.choice || '')
            if (!['memory', 'soul', 'custom', 'dismiss'].includes(choice)) {
              return json(res, 400, { ok: false, error: 'bad choice' })
            }
            op.conflictId = cid
            op.choice = choice
            if (choice === 'custom') {
              const custom = String(body.custom || '').trim()
              if (!custom) return json(res, 400, { ok: false, error: 'empty custom' })
              op.custom = custom.slice(0, 500)
            }
          } else if (kind === 'soul') {
            op.content = String(body.content || '').slice(0, 16_000)
          } else if (kind === 'profile' || kind === 'profile-reset') {
            const pk = String(body.profileKey || '')
            if (!PROFILE_KEYS.includes(pk)) {
              return json(res, 400, { ok: false, error: 'bad profileKey' })
            }
            op.profileKey = pk
            if (kind === 'profile') op.content = String(body.content || '').slice(0, 16_000)
          } else {
            const pth = kind === 'create'
              ? `grok/manual/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID().slice(0, 8)}.md`
              : String(body.path || '').trim()
            if (!pth || pth.includes('..') || pth.startsWith('/') || pth.length > 200) {
              return json(res, 400, { ok: false, error: 'bad path' })
            }
            op.path = pth
            op.workspace = String(body.workspace || 'default').slice(0, 64)
            op.project = String(body.project || 'main').slice(0, 64)
            if (kind === 'edit' || kind === 'create') {
              const title = kind === 'create' ? String(body.title || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80) : ''
              const rawContent = String(body.content || '')
              if (kind === 'create' && !title) return json(res, 400, { ok: false, error: 'empty title' })
              const content = kind === 'create' ? `# ${title}\n\n${rawContent.trim()}\n` : rawContent
              if (!content.trim()) return json(res, 400, { ok: false, error: 'empty content' })
              op.content = content.slice(0, 64_000)
              if (body.pinned != null) op.pinned = Boolean(body.pinned)
              const lifecycle = String(body.lifecycle || '')
              if (lifecycle && !['short', 'mid', 'long'].includes(lifecycle)) {
                return json(res, 400, { ok: false, error: 'bad lifecycle' })
              }
              const cognitiveType = String(body.cognitiveType || '')
              if (cognitiveType && !['episodic', 'semantic'].includes(cognitiveType)) {
                return json(res, 400, { ok: false, error: 'bad cognitiveType' })
              }
              const memoryKind = String(body.memoryKind || '')
              if (memoryKind && !['fact', 'rule', 'decision', 'gotcha'].includes(memoryKind)) {
                return json(res, 400, { ok: false, error: 'bad memoryKind' })
              }
              const tier = String(body.tier || '')
              if (tier && !['working', 'episodic', 'semantic', 'procedural'].includes(tier)) {
                return json(res, 400, { ok: false, error: 'bad tier' })
              }
              const expiresAt = body.expiresAt ? new Date(String(body.expiresAt)) : null
              if (expiresAt && !Number.isFinite(expiresAt.getTime())) {
                return json(res, 400, { ok: false, error: 'bad expiresAt' })
              }
              if (lifecycle) op.lifecycle = lifecycle
              if (cognitiveType) op.cognitiveType = cognitiveType
              if (memoryKind) op.memoryKind = memoryKind
              if (tier) op.tier = tier
              op.expiresAt = expiresAt ? expiresAt.toISOString() : null
              op.autoExpire = Boolean(body.autoExpire && expiresAt)
            }
          }
          const r = await memoryManage.enqueueOp(uid, op)
          return json(res, r.ok ? 200 : 429, { ...r, ...(kind === 'create' && r.ok ? { path: op.path } : {}) })
        }
        if (req.method === 'POST' && p === '/api/skill') {
          // 用户装卸自己的 L2：layer 强制 user:<uid>，approve 拒绝，remove 限本人
          const body = await readBody(req, 160 * 1024) // 手动创建/本地导入内容最大 100KB
          if (body.action === 'summary') {
            const k = String(body.key || '')
            if (!k.startsWith(`user:${uid}/`)) {
              return json(res, 403, { ok: false, error: '只能改自己 skill 的简介' })
            }
            const r = await skillsStore.setSummary(k, body.summaryZh)
            return json(res, r.ok ? 200 : 404, r)
          }
          if (body.action === 'fork') {
            // 复制共享 skill 到自己的个人层（附来源注释）。可见性校验：
            // 只能复制系统全局层，或本人所在部门的公司部门层。
            const srcKey = String(body.key || '')
            const src = skillsStore.get(srcKey)
            if (!src) return json(res, 404, { ok: false, error: 'unknown skill' })
            const visible =
              src.layer === 'platform' || (user.org && src.layer === `org:${user.org}`)
            if (!visible) return json(res, 403, { ok: false, error: '只能复制你可见的共享 skill' })
            const r = await skillsStore.fork({
              key: srcKey,
              uid,
              layerLabel: src.layer === 'platform' ? '系统全局层' : `公司部门层·${src.layer.slice(4)}`,
            })
            return json(res, r.ok ? 200 : 400, r.ok ? { ok: true, name: r.skill.name } : r)
          }
          // ── H-0028 指定用户分享：发起 / 接收方审批 / 撤回 ──────────
          // 领域校验在 store（自分享/越权/同名 fail-closed/隐私门），路由只做
          // 会话身份绑定与全员分享范围——身份一律取会话 uid，永不信 body。
          if (body.action === 'share') {
            const srcKey = String(body.key || '')
            if (!srcKey.startsWith(`user:${uid}/`)) {
              return json(res, 403, { ok: false, error: '只能分享你自己的 skill' })
            }
            const toUid = String(body.toUid || '').trim()
            const target = store.get(toUid)
            if (!target || !target.active) {
              return json(res, 400, { ok: false, error: '分享对象不存在或未激活' })
            }
            // v1.58.1 川哥拍板：全员可分享（12 人团队跨部门协作是常态）。
            // 防护在接收方确认 + 隐私门 + 同名拒绝三道门，不靠收窄选人范围。
            const r = await skillsStore.shareCreate({ sourceKey: srcKey, toUid, sharedBy: uid })
            if (r.ok) log('skill share create', uid, '→', toUid, srcKey)
            return json(res, r.ok ? 200 : 400, r.ok ? { ok: true, share: r.share } : r)
          }
          if (body.action === 'share-decide') {
            const r = await skillsStore.shareDecide({
              id: String(body.id || ''),
              toUid: uid,
              accept: Boolean(body.accept),
            })
            if (r.ok) log('skill share decide', uid, String(body.id || ''), body.accept ? 'accept' : 'reject')
            return json(res, r.ok ? 200 : 400, r.ok ? { ok: true, share: r.share } : r)
          }
          if (body.action === 'share-revoke') {
            const r = await skillsStore.shareRevoke({ id: String(body.id || ''), fromUid: uid })
            if (r.ok) log('skill share revoke', uid, String(body.id || ''), r.keptModified ? 'kept-modified' : 'removed')
            return json(res, r.ok ? 200 : 400, r.ok ? { ok: true, share: r.share, keptModified: r.keptModified } : r)
          }
          if (body.action === 'rollback') {
            const key = String(body.key || '')
            const current = skillsStore.get(key)
            if (!current || current.layer !== `user:${uid}`) {
              return json(res, 403, { ok: false, error: '只能回滚自己的 skill' })
            }
            const revision = await skillRevisions.get(key, String(body.revisionId || ''))
            if (!revision || revision.key !== key) {
              return json(res, 404, { ok: false, error: '版本不存在' })
            }
            const result = await skillsStore.upsertContent({
              name: current.name,
              content: revision.content,
              layer: current.layer,
              origin: { type: 'rollback', sourceUrl: revision.id },
              summaryZh: revision.summaryZh,
              createdBy: uid,
              expectedSha: String(body.expectedSha || ''),
              revisionMeta: { reason: 'rollback', proposalId: revision.id },
            })
            if (!result.ok) return json(res, result.code === 'STALE' ? 409 : 400, result)
            return json(res, 200, { ok: true, key, sha256: result.skill.sha256 })
          }
          // H-P3.3：leader 可发布到**本部门**的公司部门层；member 只能个人层。
          // 目标层由前端传（默认个人层），服务端用 canWriteLayer 复核——**永不信前端**。
          const wantLayer = String(body.layer || '').trim() || `user:${uid}`
          if (!canWriteLayer(user, wantLayer)) {
            return json(res, 403, {
              ok: false,
              error:
                wantLayer.startsWith('org:')
                  ? '只有本部门负责人可以发布到公司部门层'
                  : '没有权限写入该层',
            })
          }
          // approve：leader 可批本部门的待批项（member 一律拒）
          if (body.action === 'approve') {
            const k = String(body.key || body.name || '')
            const s = skillsStore.get(k)
            if (!s) return json(res, 404, { ok: false, error: 'unknown skill' })
            if (!canWriteLayer(user, s.layer) || !s.layer.startsWith('org:')) {
              return json(res, 403, { ok: false, error: '只能批准本部门待批项' })
            }
            const r = await skillsStore.approve(k)
            log('leader approve', uid, k)
            return json(res, r.ok ? 200 : 404, r)
          }
          // ⚠️ remove 必须按**目标 key 所属的层**校验，不能按请求里带的 layer——
          // 否则 leader 传 layer=org:自己部门 + key=platform/xxx 就能删平台层（提权）。
          if (body.action === 'remove') {
            const k = String(body.key || body.name || '')
            const s = skillsStore.get(k)
            if (!s) return json(res, 404, { ok: false, error: 'unknown skill' })
            if (!canWriteLayer(user, s.layer)) {
              return json(res, 403, { ok: false, error: '没有权限移除该 skill' })
            }
            const r = await skillsStore.remove(k)
            log('skill remove', uid, k, s.layer)
            return json(res, r.ok ? 200 : 404, r)
          }
          const r = await handleSkillMutation(skillsStore, body, {
            layer: wantLayer,
            // 发部门层时按 admin 语义走（层已由 canWriteLayer 收窄，且 remove
            // 已在上面单独按目标层校验过，不会漏进来）
            actor: wantLayer.startsWith('org:') ? 'admin' : 'user',
            uid,
            log,
          })
          return json(res, r.ok ? 200 : r.code || 400, r)
        }
        if (req.method === 'POST' && p === '/api/engine') {
          const body = await readBody(req)
          // 引擎白名单 = provider 注册表（Phase B 起四值）。与绑定解耦：
          // 允许先切引擎后绑订阅，任务时才提示未绑定——与 grok/kimi 既有语义一致。
          let engine = ENGINES.includes(body.engine) ? body.engine : null
          if (body.engine==='antigravity') {
            const seat=loginSeatFor(user)
            if(req.headers.origin!==new URL(BASE_URL).origin || req.headers['content-type']?.split(';')[0].trim()!=='application/json') return json(res,403,{ok:false,error:'请在本人后台切换'})
            const catalog=await readSeatCatalog(user,seat)
            if(!await executionReady(user,seat) || !catalog) return json(res,409,{ok:false,error:'此助手的原生执行器仍在验收'})
            if(user.antigravityModelPreference && !user.antigravityModelPreference.startsWith('gemini-')) return json(res,409,{ok:false,error:'请先为 H 的官方 ACP 接口选择 Gemini 模型'})
            if(user.antigravityModelPreference && (catalog.stale || !catalog.models.some(m=>m.id===user.antigravityModelPreference))) return json(res,409,{ok:false,error:'请先刷新模型目录并保存可用模型'})
            engine='antigravity'
          }
          if (!engine) return json(res, 400, { ok: false, error: `engine 必须是 ${ENGINES.join('/')}` })
          await store.upsert(uid, { engine })
          log('engine set', `uid=${uid}`, engine)
          return json(res, 200, { ok: true, engine })
        }
        /**
         * Phase B · apikey 型订阅绑定（智谱 / MiniMax 等国产 Coding Plan）。
         * 与 device flow 的分工：device 型走 /api/oauth/start 轮询授权；
         * apikey 型用户直接粘贴 key —— 服务端验活一次（401/403 才拒；网络
         * 异常/厂商 5xx 不能断言 key 坏，入库并告知未验证）→ AES vault。
         * key 永不回显：绑定后任何接口都只下发 bound 状态。
         */
        if (req.method === 'POST' && p === '/api/subscribe-key') {
          const body = await readBody(req)
          const prov = PROVIDERS[body.provider]
          if (!prov || prov.authType !== 'apikey') {
            return json(res, 400, { ok: false, error: '该订阅不支持粘贴 key 绑定' })
          }
          const key = String(body.key || '').trim()
          if (!key || key.length < 8 || key.length > 512) {
            return json(res, 400, { ok: false, error: 'key 为空或长度不合理' })
          }
          // v1.19.0：GET /models 一石二鸟——验活（401=key 坏，零推理配额）+
          // 拿该订阅实际可用的模型列表（动态发现，默认用最新，不再钉死旧模型）
          const d = await discoverModels(prov.id, key)
          if (!d.ok && d.kind === 'unauthorized') {
            return json(res, 400, { ok: false, error: d.error })
          }
          let warn = ''
          if (!d.ok) {
            // models 端点不可用（厂商没实现/网络抖）→ 退回一次推理验活
            const v = await validateProviderKey(prov.id, key)
            if (!v.ok) return json(res, 400, { ok: false, error: v.error })
            warn = v.warn || '模型列表暂不可用，将使用默认模型'
          }
          // Phase C1：凭据落 person 条目（有 personId 时）——绑一次全部助手共用
          await vault.merge(vaultKeyFor(user), { [prov.id]: { api_key: key } })
          await landSubState({ store }, uid, prov.id, {
            bound: true,
            boundAt: new Date().toISOString(),
            needRebind: false,
            ...(d.ok ? { models: d.models, modelsAt: new Date().toISOString() } : {}),
          })
          log('apikey bound', `uid=${uid}`, prov.id, d.ok ? `models=${d.models.length}` : '(no-list)')
          return json(res, 200, { ok: true, warn })
        }
        /**
         * v1.48.0 · grok 引擎的第二种绑定方式：自定义端点（URL + API key）。
         *
         * 与 device 模式（SuperGrok OAuth）互斥、后绑覆盖前绑——同一个引擎只能
         * 有一条出路，两份同时生效只会让「我到底在用谁的额度」说不清。
         * 凭据落 `xaiEndpoint`（与 device 的 `xai` 分开存），所以解绑端点模式
         * 之后原来的 OAuth 绑定还在。
         */
        if (req.method === 'POST' && p === '/api/subscribe-endpoint') {
          if (!endpointBindingAllowed(ENDPOINT_GATE, uid)) {
            return json(res, 403, { ok: false, error: '这个功能还在灰度中，暂未对你开放' })
          }
          const body = await readBody(req)
          const v = await validateEndpointUrl(body.url)
          if (!v.ok) return json(res, 400, { ok: false, error: v.error })
          const key = String(body.key || '').trim()
          if (!key || key.length < 8 || key.length > 512) {
            return json(res, 400, { ok: false, error: 'API key 为空或长度不合理' })
          }
          const cw = normalizeContextWindow(body.contextWindow)
          if (!cw.ok) return json(res, 400, { ok: false, error: cw.error })
          // GET /models 一石二鸟：既验活（401 = key 不对，且不花推理配额），
          // 又拿到这个网关真实可用的模型。拿不到列表就不许绑——自定义端点下
          // 没有「默认模型」这个概念可以兜底（见 resolveEndpointModel 注释）。
          const d = await discoverEndpointModels(v.url, key)
          if (!d.ok) return json(res, 400, { ok: false, error: d.error })
          await vault.merge(vaultKeyFor(user), { xaiEndpoint: { api_key: key, base_url: v.url } })
          await landSubState({ store }, uid, 'xai', {
            bound: true,
            boundAt: new Date().toISOString(),
            needRebind: false,
            mode: 'endpoint',
            baseUrl: v.url,
            contextWindow: cw.value,
            models: d.models,
            modelsAt: new Date().toISOString(),
          })
          // 新绑的端点，之前选的模型多半不在新池子里 —— 清掉，逼用户重选，
          // 而不是留一个「看着还选着、实际根本跑不了」的残值。
          await store.upsert(uid, { grokEndpointModel: '' })
          log('grok endpoint bound', `uid=${uid}`, v.url, `models=${d.models.length}`)
          return json(res, 200, { ok: true, models: d.models.map((m) => m.id) })
        }
        /**
         * v1.64.0 · 刷新模型列表 —— 复用已存的 key，不用重填。
         *
         * 起因（2026-08-13）：CPA 网关上了 grok-4.6，而所有已绑定用户的列表
         * 都还是绑定当天那份快照，4.6 根本不出现在下拉里。原本唯一的拿法是
         * 「重新绑定」，但 key 加密进 vault 后不回显 —— 等于为了一次目录更新
         * 逼所有人回去翻原始凭据。
         *
         * 与「重新绑定」的区别见 diffModelIds 注释：这里**不动已选模型**。
         */
        if (req.method === 'POST' && p === '/api/endpoint-models-refresh') {
          if (!endpointBindingAllowed(ENDPOINT_GATE, uid)) {
            return json(res, 403, { ok: false, error: '这个功能还在灰度中，暂未对你开放' })
          }
          const st = subStateFor(store, user, 'xai')
          if (st?.mode !== 'endpoint') {
            return json(res, 400, { ok: false, error: '还没有绑定自定义接口地址' })
          }
          const creds = await readMergedCreds(vault, user).catch(() => null)
          const ep = creds?.xaiEndpoint
          if (!ep?.api_key || !ep?.base_url) {
            return json(res, 400, { ok: false, error: '找不到已保存的接口凭据，请重新绑定一次' })
          }
          // 重跑 SSRF 校验：绑定那天通过，不代表此刻还安全（域名可以被改指内网）。
          const v = await validateEndpointUrl(ep.base_url)
          if (!v.ok) return json(res, 400, { ok: false, error: v.error })
          const d = await discoverEndpointModels(v.url, ep.api_key)
          // ⚠️ 拿不到新列表就**保持旧列表原样**。清空的后果不只是「看不到模型」：
          // resolveChannelSwitch 会因为 models 为空拒绝切回自定义接口，网关抖一下
          // 就能把用户锁死在订阅线路上。旧列表至少还能跑。
          if (!d.ok) return json(res, 400, { ok: false, error: d.error })
          const diff = diffModelIds(st.models, d.models, user.grokEndpointModel)
          await landSubState({ store }, uid, 'xai', {
            models: d.models,
            modelsAt: new Date().toISOString(),
          })
          // 「不动已选模型」的边界：模型还在才叫不动。它被网关下架了就必须清，
          // 否则留下的是「界面看着还选着、下一条消息直接报错」的残值 ——
          // 与换网关时清空是同一个理由。
          if (diff.dropped) await store.upsert(uid, { grokEndpointModel: '' })
          log(
            'grok endpoint models refreshed',
            `uid=${uid}`,
            `total=${diff.total}`,
            `added=${diff.added.length}`,
            `removed=${diff.removed.length}`,
            diff.dropped ? 'current-dropped' : '',
          )
          return json(res, 200, {
            ok: true,
            models: d.models.map((m) => m.id),
            added: diff.added,
            removed: diff.removed,
            dropped: diff.dropped,
          })
        }
        /**
         * 自定义端点下的模型选择。**没有「自动·最新」**：真机实测不指定时
         * grok 会按网关返回顺序取第一个，抓到过它选中 `gpt-image-2`（图像模型）
         * ——对话助手落到图像模型上，用户看到的是答非所问而不是报错。
         */
        if (req.method === 'POST' && p === '/api/endpoint-model') {
          if (!endpointBindingAllowed(ENDPOINT_GATE, uid)) {
            return json(res, 403, { ok: false, error: '这个功能还在灰度中，暂未对你开放' })
          }
          const st = subStateFor(store, user, 'xai')
          if (st?.mode !== 'endpoint') {
            return json(res, 400, { ok: false, error: '还没有绑定自定义接口地址' })
          }
          const body = await readBody(req)
          const picked = resolveEndpointModel(body.model, st.models)
          if (!picked) {
            return json(res, 400, { ok: false, error: '请从列表里选一个模型（自定义接口没有默认模型可用）' })
          }
          await store.upsert(uid, { grokEndpointModel: picked })
          log('grok endpoint model', `uid=${uid}`, picked)
          return json(res, 200, { ok: true, model: picked })
        }
        /**
         * 上下文窗口单改（绑定后可随时调，不用重填 key）。
         * 空值 = 撤掉覆盖、回到引擎兜底，这是合法选择，不是「没填」。
         */
        if (req.method === 'POST' && p === '/api/endpoint-context') {
          if (!endpointBindingAllowed(ENDPOINT_GATE, uid)) {
            return json(res, 403, { ok: false, error: '这个功能还在灰度中，暂未对你开放' })
          }
          const st = subStateFor(store, user, 'xai')
          if (st?.mode !== 'endpoint') {
            return json(res, 400, { ok: false, error: '还没有绑定自定义接口地址' })
          }
          const body = await readBody(req)
          const cw = normalizeContextWindow(body.contextWindow)
          if (!cw.ok) return json(res, 400, { ok: false, error: cw.error })
          await landSubState({ store }, uid, 'xai', { contextWindow: cw.value })
          log('grok endpoint context window', `uid=${uid}`, String(cw.value || '(引擎默认)'))
          return json(res, 200, { ok: true, contextWindow: cw.value })
        }
        /**
         * v1.62.0 · 订阅 ⇄ 自定义接口 一键切换（对话引擎区的「线路」控件）。
         * 只改 subState.mode 指针，两边凭据与端点配置全保留——与「解绑」
         * （清凭据）是两个动作。凭据在不在以 vault 合并读为准。
         */
        if (req.method === 'POST' && p === '/api/subscribe-endpoint-mode') {
          if (!endpointBindingAllowed(ENDPOINT_GATE, uid)) {
            return json(res, 403, { ok: false, error: '这个功能还在灰度中，暂未对你开放' })
          }
          const body = await readBody(req)
          const target = String(body.target || '').trim()
          const creds = await readMergedCreds(vault, user).catch(() => null)
          const st = subStateFor(store, user, 'xai')
          const v = resolveChannelSwitch({ target, creds, subState: st })
          if (!v.ok) return json(res, 400, { ok: false, error: v.error })
          await landSubState({ store }, uid, 'xai', v.fields)
          log('grok channel switch', `uid=${uid}`, `target=${target}`)
          return json(res, 200, { ok: true, mode: v.fields.mode })
        }
        /** 解绑自定义端点：清凭据 + 回到未绑定态（原有的 OAuth 绑定不受影响）。 */
        if (req.method === 'POST' && p === '/api/subscribe-endpoint-clear') {
          await vault.merge(vaultKeyFor(user), { xaiEndpoint: null })
          await landSubState({ store }, uid, 'xai', {
            bound: false,
            mode: '',
            baseUrl: '',
            models: [],
          })
          await store.upsert(uid, { grokEndpointModel: '' })
          log('grok endpoint cleared', `uid=${uid}`)
          return json(res, 200, { ok: true })
        }
        /**
         * v1.19.0 · 模型选择（apikey 型引擎）。空 model = 恢复"自动·最新"。
         * 只认动态发现列表里的值——防前端塞任意串直通沙箱命令行。
         */
        if (req.method === 'POST' && p === '/api/schedule-save') {
          // F3 · 定时任务 upsert（按 name；toggle 只传 name+enabled 也不丢字段）。
          const body = await readBody(req)
          const name = String(body.name || '').trim()
          if (!/^[\u4e00-\u9fa5A-Za-z0-9_-]{1,20}$/.test(name)) {
            return json(res, 400, { ok: false, error: '任务名 1-20 字（中英文/数字/-_）' })
          }
          const cur = store.listSchedules(uid).find((x) => x.kind !== 'once' && x.name === name)
          const hhmm = body.hhmm !== undefined ? String(body.hhmm) : cur?.hhmm
          if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm || '')) {
            return json(res, 400, { ok: false, error: '时间格式须为 HH:MM（24 小时制）' })
          }
          const prompt = body.prompt !== undefined ? String(body.prompt).trim() : cur?.prompt
          if (!prompt || prompt.length > 2000) {
            return json(res, 400, { ok: false, error: '任务内容 1-2000 字' })
          }
          const enabled = body.enabled !== undefined ? body.enabled !== false : (cur ? cur.enabled !== false : true)
          // expectDelivery：显式传→归一化；没传→保留旧值；新建没传→按名称智能默认
          const expectDelivery = body.expectDelivery !== undefined
            ? normalizeExpectDelivery(body.expectDelivery, name)
            : (cur ? cur.expectDelivery === true : normalizeExpectDelivery(undefined, name))
          // 名额分池（2026-09-20）：用户后台表单只建 daily，按 daily 池计。
          const active = countActiveSchedules(store.listSchedules(uid))
          if (!cur && active.daily >= DAILY_SCHEDULE_CAP) {
            return json(res, 400, { ok: false, error: scheduleCapError('daily', { surface: 'console' }) })
          }
          await store.saveSchedule(uid, { name, hhmm, prompt, enabled, expectDelivery })
          log('schedule saved', `uid=${uid}`, name, hhmm, enabled ? 'on' : 'off', expectDelivery ? 'expect-delivery' : '')
          return json(res, 200, { ok: true })
        }
        if (req.method === 'POST' && p === '/api/schedule-delete') {
          const body = await readBody(req)
          const okDel = await store.deleteSchedule(uid, String(body.name || ''))
          if (okDel) log('schedule deleted', `uid=${uid}`, String(body.name || ''))
          return json(res, 200, { ok: okDel })
        }
        if (req.method === 'POST' && p === '/api/schedule-cancel') {
          const body = await readBody(req)
          const id = String(body.id || '').trim()
          const current = store.listSchedules(uid).find((schedule) => schedule.id === id)
          if (!current) return json(res, 404, { ok: false, error: '提醒不存在' })
          if (current.kind !== 'once') return json(res, 400, { ok: false, error: '该任务不是一次性提醒' })
          if (['delivered', 'failed', 'missed'].includes(current.status)) {
            return json(res, 409, { ok: false, error: `提醒已是终态：${current.status}` })
          }
          const schedule = await store.updateScheduleById(uid, id, {
            status: 'cancelled', enabled: false, cancelledAt: new Date().toISOString(),
          })
          log('once schedule cancelled by dashboard', `uid=${uid}`, id)
          return json(res, 200, { ok: true, schedule: publicSchedule(schedule) })
        }
        if (req.method === 'POST' && p === '/api/engine-model') {
          const body = await readBody(req)
          const prov = PROVIDERS[body.provider]
          if (!prov || prov.authType !== 'apikey') {
            return json(res, 400, { ok: false, error: '该引擎不支持选模型' })
          }
          const model = String(body.model || '')
          if (model) {
            const list = (subStateFor(store, user, prov.id)?.models || []).map((m) => m.id)
            if (!list.includes(model)) return json(res, 400, { ok: false, error: '模型不在可用列表里' })
          }
          await store.upsert(uid, {
            engineModels: { ...(user.engineModels || {}), [prov.id]: model || undefined },
          })
          log('engine model set', `uid=${uid}`, prov.id, model || '(auto)')
          return json(res, 200, { ok: true })
        }
        if (req.method === 'POST' && p === '/api/oauth/start') {
          const body = await readBody(req)
          const prov = PROVIDERS[body.provider]
          const provider = prov?.authType === 'device' ? prov.id : null
          if (!provider) return json(res, 400, { ok: false, error: 'provider 必须是 xai/kimi' })
          try {
            const flow = await flows.start(uid, provider)
            return json(res, 200, {
              ok: true,
              flowId: flow.id,
              userCode: flow.userCode,
              verificationUri: flow.verificationUri,
              verificationUriComplete: flow.verificationUriComplete,
            })
          } catch (err) {
            log('oauth start error', provider, String(err.message || err).slice(0, 200))
            return json(res, 502, { ok: false, error: '发起授权失败，请稍后重试' })
          }
        }
        if (req.method === 'GET' && p === '/api/oauth/status') {
          const flow = flows.get(url.searchParams.get('id') || '')
          if (!flow || flow.uid !== uid) return json(res, 404, { ok: false, error: 'unknown flow' })
          return json(res, 200, { ok: true, status: flow.status, error: flow.error || '' })
        }
        if (req.method === 'POST' && p === '/api/oauth/unbind') {
          const body = await readBody(req)
          // 解绑对 device / apikey 两型一视同仁：vault 清凭据 + store 清状态
          const provider = PROVIDERS[body.provider]?.id || null
          if (!provider) return json(res, 400, { ok: false, error: '未知的订阅' })
          await vault.merge(vaultKeyFor(user), { [provider]: null })
          await landSubState({ store }, uid, provider, { bound: false, needRebind: false, email: '' })
          log('unbound', `uid=${uid}`, provider)
          return json(res, 200, { ok: true })
        }
        return json(res, 404, { ok: false, error: 'not found' })
      }

      html(res, 404, errorPage('页面不存在'))
    } catch (err) {
      log('request error', p, String(err.message || err).slice(0, 200))
      if (!res.headersSent) json(res, 500, { ok: false, error: 'internal error' })
    }
  })

  server.listen(PORT, HOST, () => {
    log(`h-control listening on ${HOST}:${PORT}`, `base=${BASE_URL}`)
  })

  const shutdown = () => {
    log('shutdown')
    clearInterval(architectureWatch)
    clearInterval(architectureHeartbeat)
    for (const client of architectureClients) client.end()
    architectureClients.clear()
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 3000).unref?.()
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

main().catch((err) => {
  console.error('[fatal]', err)
  process.exit(1)
})
