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
import { createBotStore } from './lib/bot-store.mjs'
import { createFlows } from './lib/flows.mjs'
import {
  adminLoginPage,
  adminPage,
  dashboardPage,
  errorPage,
  landingPage,
  registerPage,
} from './lib/html.mjs'
import { fetchBotProfile } from './lib/feishu-register.mjs'
import { createRegisterFlows } from './lib/register-flows.mjs'
import { createSessions } from './lib/session.mjs'
import { createSkillsStore } from './lib/skills-store.mjs'
import { createStore } from './lib/store.mjs'
import { createTokenManager } from './lib/token-manager.mjs'
import { createVault, loadVaultKey } from './lib/vault.mjs'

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

function log(...args) {
  console.log(`[${new Date().toISOString()}]`, ...args.map(String))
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
  if (action === 'add-url') {
    // multica 式：贴任意来源家族 URL → 解析 raw + 建议名 → 安全门入库
    const rs = await skillsStore.resolveImportUrl(String(body.url || ''))
    if (!rs.ok) return { ok: false, error: rs.error }
    const name = String(body.name || '').trim() || rs.suggestedName || ''
    if (!name) return { ok: false, error: '无法从链接推断名称，请在「名称」里手动填一个' }
    const r = await skillsStore.add({ name, url: rs.url, layer, origin: rs.origin })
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
    const r = await skillsStore.add({ name: skillId, url: rawUrl, layer, origin })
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
    })
    if (!r.ok) return { ok: false, error: r.error }
    log(`${actor} skill add-content`, r.key, kind)
    return { ok: true, status: r.skill.status, name: r.skill.name, key: r.key }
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
  const SERVICE_TOKEN = process.env.SERVICE_TOKEN || ''
  const SESSION_SECRET = process.env.SESSION_SECRET || ''
  const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || ''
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
  const sessions = createSessions({ secret: SESSION_SECRET, baseUrl: BASE_URL })
  const flows = createFlows({ vault, store, log })

  // 注册流（公网自助建 Bot）。需 FEISHU_CREDENTIAL_SECRET（与 dev198 同值）加密
  // Bot 凭据，dev198 拉过去直接可解。未配置则注册流禁用（不影响其余功能）。
  const FEISHU_SECRET = process.env.FEISHU_CREDENTIAL_SECRET || ''
  let botStore = null
  let registerFlows = null
  if (FEISHU_SECRET.length >= 32) {
    botStore = createBotStore(path.join(DATA_DIR, 'bot-accounts.json'), FEISHU_SECRET, { log })
    registerFlows = createRegisterFlows({
      botStore,
      log,
      // 扫码成功即自动开通：建号 + 关联 Bot + 激活。dev198 同步器 ≤15s 拉到后
      // 热加载起该用户 App，全程管理员零手工。
      onProvision: async ({ uid, name, engine, org, appId, openId }) => {
        if (!/^[A-Za-z0-9_.-]{1,64}$/.test(uid)) return { ok: false, error: 'uid 不合法' }
        const exist = store.get(uid)
        if (exist?.appId && exist.appId !== appId) {
          return { ok: false, error: `账号 ${uid} 已关联别的 Bot，请管理员处理` }
        }
        await store.upsert(uid, {
          appId,
          name: name || undefined, // 飞书里 Bot 的名字，控制台主显示
          openId: openId || undefined,
          engine,
          org: org || null,
          active: true,
        })
        log('auto-provision', `uid=${uid}`, appId, `engine=${engine}`, org ? `org=${org}` : '')
        return { ok: true }
      },
    })
  } else {
    log('register disabled', 'FEISHU_CREDENTIAL_SECRET 未配置 — 注册流不可用')
  }
  // D2 skills 市场：管理台装/删，执行面同步器拉取（内容已在控制面过安全门）
  const skillsStore = createSkillsStore(path.join(DATA_DIR, 'skills.json'), { log })
  await skillsStore.load()
  /**
   * 显示名补齐：注册当时 Bot 可能尚未就绪导致 app_name 取不到（真机遇到过），
   * 这里对「name 仍等于账号名」的已关联用户补抓一次，最终一致。
   * 管理台每次加载触发（fire-and-forget，不阻塞渲染），每个 uid 至多试 3 次。
   */
  const nameFixTried = new Map()
  async function backfillDisplayNames() {
    if (!botStore) return
    for (const u of store.list()) {
      if (!u.appId || (u.name && u.name !== u.uid)) continue
      const tried = nameFixTried.get(u.uid) || 0
      if (tried >= 3) continue
      nameFixTried.set(u.uid, tried + 1)
      try {
        const cred = await botStore.getDecrypted(u.appId)
        if (!cred) continue
        const prof = await fetchBotProfile(cred.appId, cred.appSecret, cred.brand, { retries: 0 })
        if (prof.ok && prof.name && prof.name !== u.uid) {
          await store.upsert(u.uid, { name: prof.name })
          log('display name backfilled', u.uid, prof.name)
        }
      } catch (err) {
        log('name backfill fail', u.uid, String(err.message || err).slice(0, 80))
      }
    }
  }

  const tokenManager = createTokenManager({ vault, store, log })
  tokenManager.startLoop({
    intervalMs: Number(process.env.TOKEN_SWEEP_INTERVAL_MS || 20 * 60 * 1000),
  })

  const startedAt = new Date().toISOString()

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'local'}`)
    const p = url.pathname
    try {
      // ── public ────────────────────────────────────────────
      if (req.method === 'GET' && p === '/healthz') {
        return json(res, 200, {
          ok: true,
          service: 'h-control',
          startedAt,
          users: store.list().length,
          flows: flows.stats(),
          magicPending: sessions.pendingCount(),
          tokenManager: tokenManager.status,
        })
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
          const flow = await registerFlows.start('feishu', intent)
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
          uid: flow.intent?.uid || '',
          provisioned: Boolean(flow.provisioned),
          provisionError: flow.provisionError || '',
        })
      }

      // ── internal（执行面，Bearer SERVICE_TOKEN）────────────
      if (p.startsWith('/internal/')) {
        if (!bearerOk(req, SERVICE_TOKEN)) return json(res, 401, { ok: false, error: 'unauthorized' })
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
        if (req.method === 'GET' && p === '/internal/users') {
          // dev198 同步器拉取：返回全部 user + active 标志（同步器据此合并，
          // 保留控制面没有的本地独有 user，避免误删）。
          const users = store.list().map((u) => ({
            uid: u.uid,
            appId: u.appId || '',
            openId: u.openId || '',
            engine: u.engine === 'kimi' ? 'kimi' : 'grok',
            active: Boolean(u.active && u.appId),
            org: u.org || null,
          }))
          return json(res, 200, { ok: true, users })
        }
        if (req.method === 'POST' && p === '/internal/usage') {
          const body = await readBody(req)
          const uid = String(body.uid || '')
          if (store.get(uid)) await store.recordUsage(uid, { ok: body.ok !== false })
          return json(res, 200, { ok: true })
        }
        if (req.method === 'GET' && p === '/internal/rebind-pending') {
          // B2：needRebind 且冷却期外的 → bridge 拉去主动推飞书卡片
          const now = Date.now()
          const cooldown = Number(process.env.REBIND_COOLDOWN_MS || 6 * 3600 * 1000)
          const pending = []
          for (const u of store.list()) {
            if (!u.active || !u.appId || !u.openId) continue
            for (const prov of ['xai', 'kimi']) {
              if (u[prov]?.needRebind) {
                const last = u[prov]?.rebindNotifiedAt ? Date.parse(u[prov].rebindNotifiedAt) : 0
                if (now - last > cooldown) {
                  pending.push({ uid: u.uid, appId: u.appId, openId: u.openId, provider: prov })
                }
              }
            }
          }
          return json(res, 200, { ok: true, pending })
        }
        if (req.method === 'POST' && p === '/internal/rebind-notified') {
          const body = await readBody(req)
          const uid = String(body.uid || '')
          const prov = body.provider === 'kimi' ? 'kimi' : 'xai'
          if (store.get(uid)) {
            await store.upsert(uid, { [prov]: { rebindNotifiedAt: new Date().toISOString() } })
          }
          return json(res, 200, { ok: true })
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
            }))
          return json(res, 200, { ok: true, skills })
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
        if (req.method === 'POST' && p === '/internal/skills-installed') {
          const body = await readBody(req)
          await skillsStore.markInstalled(String(body.key || body.name || ''), body.sha256)
          return json(res, 200, { ok: true })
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
        if (req.method === 'GET' && p.startsWith('/internal/creds/')) {
          const uid = p.slice('/internal/creds/'.length)
          const user = store.get(uid)
          if (!user) return json(res, 404, { ok: false, error: 'unknown uid' })
          let cred = null
          try {
            cred = await vault.read(uid)
          } catch (err) {
            log('vault read error', uid, String(err.message || err).slice(0, 120))
            return json(res, 500, { ok: false, error: 'vault error' })
          }
          // 只下发 access —— refresh_token 永不出控制面。needRebind 让执行面
          // 区分「从未绑定」与「绑过但订阅授权失效」，给用户不同提示。
          return json(res, 200, {
            ok: true,
            uid,
            engine: user.engine === 'kimi' ? 'kimi' : 'grok',
            xai: cred?.xai?.access
              ? {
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
            xaiNeedRebind: Boolean(user.xai?.needRebind),
            kimiNeedRebind: Boolean(user.kimi?.needRebind),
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
        const isAdmin = sessions.verifyAdminCookie(req.headers.cookie)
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
            const o = orgMap.get(u.org) || { name: u.org, members: 0, skills: 0 }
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
          return html(res, 200, adminPage({
            users,
            unlinkedBots,
            skills,
            orgs: [...orgMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
          }))
        }
        if (!isAdmin) return json(res, 401, { ok: false, error: 'unauthorized' })
        if (req.method === 'POST' && p === '/admin/api/user') {
          const body = await readBody(req)
          const uid = String(body.uid || '')
          if (!store.get(uid)) return json(res, 404, { ok: false, error: 'unknown uid' })
          if (body.action === 'activate') await store.upsert(uid, { active: true })
          else if (body.action === 'deactivate') await store.upsert(uid, { active: false })
          else if (body.action === 'engine') {
            await store.upsert(uid, { engine: body.engine === 'kimi' ? 'kimi' : 'grok' })
          } else if (body.action === 'org') {
            // 空串=移出组织。org 变更经同步器下发，执行面热加载重启该 App 换挂载。
            const org = String(body.org || '').trim()
            if (org && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(org)) {
              return json(res, 400, { ok: false, error: '部门名只能用小写字母、数字、连字符（如 sales-team）' }) // prettier-ignore
            }
            await store.upsert(uid, { org: org || null })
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
          const body = await readBody(req)
          const uid = String(body.uid || '').trim()
          if (uid && !/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(uid)) {
            return json(res, 400, { ok: false, error: '账号名只能用小写字母、数字、-_.（如 ryan）' })
          }
          if (uid) {
            const exist = store.get(uid)
            if (exist?.appId) {
              return json(res, 400, { ok: false, error: `账号 ${uid} 已开通并关联了 Bot，换个名字` })
            }
          }
          const org = String(body.org || '').trim()
          if (org && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(org)) {
            return json(res, 400, { ok: false, error: '部门名只能用小写字母、数字、连字符（如 sales-team）' })
          }
          const link = sessions.issueRegisterLink({ uid, engine: body.engine, org })
          log('admin register-link', uid ? `uid=${uid}` : '(无预分配)', link.engine, org || '')
          return json(res, 200, { ok: true, url: link.url, uid: link.uid, engine: link.engine })
        }
        if (req.method === 'GET' && p === '/admin/api/skill-search') {
          const r = await marketSearch(url.searchParams.get('q'), log, skillsStore)
          return json(res, r.ok ? 200 : r.code, r)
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
        return json(res, 404, { ok: false, error: 'not found' })
      }

      // ── dashboard（cookie session）─────────────────────────
      const uid = sessions.verifyCookie(req.headers.cookie)
      if (req.method === 'GET' && p === '/dashboard') {
        if (!uid) return html(res, 302, '', { Location: '/' })
        const user = store.get(uid)
        if (!user) return html(res, 400, errorPage('账号不存在，请回飞书重新获取链接'))
        const all = skillsStore.list().filter((s) => s.status === 'active')
        // 我的（L2 个人层，可管理）+ 共享（L0 平台 + 本人 org 的 L1，只读）
        const mySkills = all.filter((s) => s.layer === `user:${uid}`)
        const sharedSkills = all.filter(
          (s) => s.layer === 'platform' || (user.org && s.layer === `org:${user.org}`),
        )
        return html(res, 200, dashboardPage(user, { mySkills, sharedSkills }))
      }
      if (p.startsWith('/api/')) {
        if (!uid) return json(res, 401, { ok: false, error: 'unauthorized' })
        const user = store.get(uid)
        if (!user) return json(res, 401, { ok: false, error: 'unknown user' })

        if (req.method === 'GET' && p === '/api/skill-search') {
          const r = await marketSearch(url.searchParams.get('q'), log, skillsStore)
          return json(res, r.ok ? 200 : r.code, r)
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
          const r = await handleSkillMutation(skillsStore, body, {
            layer: `user:${uid}`,
            actor: 'user',
            uid,
            log,
          })
          return json(res, r.ok ? 200 : r.code || 400, r)
        }
        if (req.method === 'POST' && p === '/api/engine') {
          const body = await readBody(req)
          const engine = body.engine === 'kimi' ? 'kimi' : body.engine === 'grok' ? 'grok' : null
          if (!engine) return json(res, 400, { ok: false, error: 'engine 必须是 grok/kimi' })
          await store.upsert(uid, { engine })
          log('engine set', `uid=${uid}`, engine)
          return json(res, 200, { ok: true, engine })
        }
        if (req.method === 'POST' && p === '/api/oauth/start') {
          const body = await readBody(req)
          const provider = body.provider === 'xai' ? 'xai' : body.provider === 'kimi' ? 'kimi' : null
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
          const provider = body.provider === 'xai' ? 'xai' : body.provider === 'kimi' ? 'kimi' : null
          if (!provider) return json(res, 400, { ok: false, error: 'provider 必须是 xai/kimi' })
          await vault.merge(uid, { [provider]: null })
          await store.upsert(uid, { [provider]: { bound: false, needRebind: false, email: '' } })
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
