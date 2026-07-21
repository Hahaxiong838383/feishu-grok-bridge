#!/usr/bin/env node
/**
 * feishu-grok-bridge
 * 飞书 PersonalAgent Bot (WS 长连接) ↔ Grok Build headless
 *
 * 流程：收 im.message.receive_v1 → 白名单 → grok -p → 回飞书
 * 凭据：复用 feishu-qr-login-module 的 AES 加密 accounts.json
 *
 * P0/P1: 进程锁 · 持久 dedupe · per-session 队列 · session 冲突 · key · history · @ 校验
 * P2: 发送限速 · debounce · /stop /new · 进度卡片
 * P3: 模块拆分 · health 探针 · 媒体入站（Webhook/多账号延后）
 * L: 身份通道 leader 默认 · 产品/AI 短粘滞 · 自然前缀
 */
import { createHash, createDecipheriv, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as Lark from '@larksuiteoapi/node-sdk'

import { acquireAppLock, defaultLockPath, releaseAppLock } from './lib/app-lock.mjs'
import {
  appendHistory,
  formatHistoryForPrompt,
  loadHistory,
} from './lib/chat-history.mjs'
import { MessageDedupe } from './lib/dedupe.mjs'
import { createGrokRunner } from './lib/grok-runner.mjs'
import {
  classifyMode,
  createArchiveHelpers,
  createLiveSessionTracker,
  parseCwdDirective,
} from './lib/grok-session.mjs'
import {
  buildHealthSnapshot,
  createHealthState,
  startHealthServer,
} from './lib/health-server.mjs'
import {
  createInboundDebounce,
  mergeDebouncedTexts,
} from './lib/inbound-debounce.mjs'
import {
  downloadInboundMedia,
  formatMediaPrompt,
} from './lib/media-inbound.mjs'
import {
  extractText,
  hasTaskPayload,
  mentionsBot,
  parseInboundContent,
} from './lib/message-parse.mjs'
import { createFeishuSender } from './lib/feishu-send.mjs'
import { createSendRateLimiter } from './lib/send-rate.mjs'
import { stickyMapKey } from './lib/session-key.mjs'
import { SessionMapStore } from './lib/session-map.mjs'
import { createSessionQueue } from './lib/session-queue.mjs'
import { createSessionRuntime } from './lib/session-runtime.mjs'
import { appendFriction } from './lib/evolve-log.mjs'
import {
  createRoleStickyStore,
  cwdForRole,
  parseRoleDirectives,
  resolveRole,
  roleBadge,
  roleStickyKey,
  stickyMs,
  ROLE_META,
} from './lib/role-identity.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = __dirname

// ─── env / log ───────────────────────────────────────────────

async function loadEnvFile(filePath) {
  try {
    const text = await fs.readFile(filePath, 'utf8')
    for (const line of text.split('\n')) {
      const t = line.trim()
      if (!t || t.startsWith('#')) continue
      const i = t.indexOf('=')
      if (i <= 0) continue
      const k = t.slice(0, i).trim()
      let v = t.slice(i + 1).trim()
      if (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'"))
      ) {
        v = v.slice(1, -1)
      }
      if (process.env[k] === undefined) process.env[k] = v
    }
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err
  }
}

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.map(String).join(' ')}`
  console.log(line)
  const file = process.env.LOG_FILE
  if (file) fs.appendFile(file, `${line}\n`).catch(() => {})
}

// ─── credentials ─────────────────────────────────────────────

function decryptSecret(secretKey, value) {
  const key = createHash('sha256').update(secretKey, 'utf8').digest()
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(value.iv, 'base64'),
  )
  decipher.setAuthTag(Buffer.from(value.tag, 'base64'))
  return Buffer.concat([
    decipher.update(Buffer.from(value.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8')
}

async function loadCredential() {
  const secret = process.env.FEISHU_CREDENTIAL_SECRET
  const filePath = process.env.FEISHU_ACCOUNTS_FILE
  if (!secret || secret.length < 32) {
    throw new Error('FEISHU_CREDENTIAL_SECRET missing/too short')
  }
  if (!filePath) throw new Error('FEISHU_ACCOUNTS_FILE missing')
  const raw = JSON.parse(await fs.readFile(filePath, 'utf8'))
  const accounts = Object.values(raw.accounts || {})
  if (!accounts.length) throw new Error('no accounts in store — scan QR first')
  accounts.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)))
  const acc = accounts[0]
  return {
    appId: acc.appId,
    appSecret: decryptSecret(secret, acc.appSecret),
    brand: acc.brand || 'feishu',
    openId: acc.openId || '',
    savedAt: acc.savedAt,
  }
}

function parseAllowList(credentialOpenId) {
  const extra = (process.env.ALLOW_OPEN_IDS || '')
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const set = new Set(extra)
  if (credentialOpenId) set.add(credentialOpenId)
  return set
}

function sessionMapPath() {
  return (
    process.env.GROK_SESSION_MAP ||
    path.join(ROOT, 'workspace', '.session-map.json')
  )
}

function dedupePath() {
  return (
    process.env.GROK_MSG_DEDUPE ||
    path.join(ROOT, 'workspace', '.msg-dedupe.json')
  )
}

function historyRoot(cwd) {
  return path.join(cwd, '.chat-history')
}

function groupSessionsPerUser() {
  const v = (process.env.GROUP_SESSIONS_PER_USER || 'true').toLowerCase()
  return v !== '0' && v !== 'false' && v !== 'no'
}

function groupSessionScope() {
  const s = (process.env.GROUP_SESSION_SCOPE || '').trim()
  if (
    s === 'group' ||
    s === 'group_sender' ||
    s === 'group_topic' ||
    s === 'group_topic_sender'
  ) {
    return s
  }
  return groupSessionsPerUser() ? 'group_sender' : 'group'
}

async function ensureWorkspaceScaffold(cwd) {
  await fs.mkdir(cwd, { recursive: true })
  const agents = path.join(cwd, 'AGENTS.md')
  try {
    await fs.access(agents)
  } catch {
    await fs.writeFile(
      agents,
      `# AGENTS.md — 飞书 Grok 执行约定

- 你是执行型 agent：用户从飞书下达任务，你必须自己跑命令、改文件、验证。
- 默认中文简短汇报。
- 不要泄露密钥。
- 高危破坏性操作拒绝。
- 任务完成后在 FEISHU_TASKLOG.md 追加一行摘要（时间 + 做了什么）。
`,
      'utf8',
    )
  }
}

async function fetchBotOpenId(client) {
  try {
    const res = await client.request({
      method: 'GET',
      url: '/open-apis/bot/v3/info',
      data: {},
    })
    const data = res?.data || res
    const bot = data?.bot || data?.data?.bot || data?.data || data
    const openId =
      bot?.open_id || bot?.bot?.open_id || data?.open_id || ''
    if (openId) return String(openId)
  } catch (err) {
    log('bot info fail', String(err.message || err).slice(0, 120))
  }
  return ''
}

// ─── main ────────────────────────────────────────────────────

async function main() {
  await loadEnvFile(path.join(ROOT, '.env'))
  const checkOnly = process.argv.includes('--check')

  const defaultCwd = path.resolve(
    (process.env.GROK_CWD || path.join(ROOT, 'workspace')).replace(
      /^~(?=$|\/)/,
      process.env.HOME || '',
    ),
  )

  const cred = await loadCredential()
  const allow = parseAllowList(cred.openId)
  log(
    'credential loaded',
    `appId=${cred.appId}`,
    `openId=${cred.openId || '(none)'}`,
    `allow=${allow.size}`,
    `defaultCwd=${defaultCwd}`,
  )

  let lockRelease = null
  const lockPath = defaultLockPath(ROOT, cred.appId)
  if (!checkOnly) {
    const lock = acquireAppLock(lockPath, {
      appId: cred.appId,
      brand: cred.brand,
    })
    if (!lock.ok) {
      console.error(`[fatal] ${lock.message}`)
      process.exit(2)
    }
    lockRelease = lock.release
    log('app lock acquired', lockPath)
  }

  const domain = cred.brand === 'lark' ? Lark.Domain.Lark : Lark.Domain.Feishu
  const client = new Lark.Client({
    appId: cred.appId,
    appSecret: cred.appSecret,
    appType: Lark.AppType.SelfBuild,
    domain,
    loggerLevel: Lark.LoggerLevel.info,
  })

  try {
    const tokenRes = await client.auth.tenantAccessToken.internal({
      data: { app_id: cred.appId, app_secret: cred.appSecret },
    })
    log(
      'tenant_token',
      tokenRes?.code === 0 ? 'ok' : `code=${tokenRes?.code} msg=${tokenRes?.msg}`,
    )
  } catch (e) {
    log('tenant_token error', String(e.message || e).slice(0, 200))
  }

  if (checkOnly) {
    log('check ok')
    process.exit(0)
  }

  await ensureWorkspaceScaffold(defaultCwd)

  const health = createHealthState({
    appId: cred.appId,
    mode: 'ws',
  })

  const botOpenId = await fetchBotOpenId(client)
  health.botOpenId = botOpenId
  log('bot open_id', botOpenId || '(unknown — group @ falls back to any mention)')

  const mapStore = new SessionMapStore(sessionMapPath(), { log })
  const dedupe = new MessageDedupe(dedupePath(), { log })
  const roleStickyPath =
    process.env.ROLE_STICKY_FILE ||
    path.join(ROOT, 'workspace', '.role-sticky.json')
  const roleSticky = createRoleStickyStore(roleStickyPath, { log })
  log(
    'role L',
    `default=leader stickyMs=${stickyMs()}`,
    `leader=${cwdForRole('leader', { root: ROOT, defaultCwd })}`,
    `pm=${cwdForRole('pm', { root: ROOT, defaultCwd })}`,
    `ai=${cwdForRole('ai', { root: ROOT, defaultCwd })}`,
  )

  function helpBody() {
    const mins = Math.round(stickyMs() / 60000)
    return [
      '可改文件 / 跑命令，直接下任务即可。支持图片/文件附件。',
      '',
      '**身份（方案 L）**',
      '- 默认 **管理**（直接说事即可）',
      '- 进产品：`产品：任务…` 或「换产品」；进 AI：`AI：任务…` 或「换 AI」',
      `- 产品/AI 粘滞 **${mins} 分钟**；「换管理 / 回到管理」立刻回默认`,
      '- 卡片标题带【管理】/【产品】/【AI】徽章',
      '- 自迭代：AI：跑一次自迭代（prompt-skill-evolve）',
      '',
      '**口语控制**',
      '- `停` — 中止当前任务',
      '- `新话题` — 同身份新 session',
      '- `帮助` — 本说明',
      '',
      '**兼容命令** `/stop` `/new` `/help` `/cwd`',
      '',
      `默认管理 cwd：\`${cwdForRole('leader', { root: ROOT, defaultCwd })}\``,
      `产品 cwd：\`${cwdForRole('pm', { root: ROOT, defaultCwd })}\``,
      `AI cwd：\`${cwdForRole('ai', { root: ROOT, defaultCwd })}\``,
      `max_turns=${process.env.GROK_MAX_TURNS || 40}（短问 ${process.env.GROK_SHORT_MAX_TURNS || 8}）`,
      `timeout=${process.env.GROK_TIMEOUT_MS || 600000}ms · debounce=${debounceMs}ms`,
      `parallel=${maxParallel} · health=:${healthPort || 'off'}`,
    ].join('\n')
  }

  const maxParallel = Number(process.env.GROK_MAX_PARALLEL || 3)
  const queueTimeoutMs = Number(process.env.GROK_QUEUE_TIMEOUT_MS || 0)
  const debounceMs = Number(process.env.INBOUND_DEBOUNCE_MS ?? 600)
  const sendMinInterval = Number(process.env.SEND_MIN_INTERVAL_MS ?? 120)

  const sendLimiter = createSendRateLimiter({
    minIntervalMs: sendMinInterval,
    maxTries: Number(process.env.SEND_MAX_TRIES || 4),
    log,
  })
  const sender = createFeishuSender({ limiter: sendLimiter, log })
  const { sendText, sendCard, sendReply } = sender

  const sessionRuntime = createSessionRuntime()
  const inboundDebounce = createInboundDebounce({
    delayMs: debounceMs,
    maxBatch: Number(process.env.INBOUND_DEBOUNCE_MAX_BATCH || 8),
    log,
  })
  const sessionQueue = createSessionQueue({
    maxParallel,
    taskTimeoutMs: queueTimeoutMs,
    log,
    onTaskTimeout: (key, ms) => {
      log('queue eviction', key.slice(0, 48), ms)
    },
  })

  const liveTracker = createLiveSessionTracker()
  const { archiveSessionDir } = createArchiveHelpers({ root: ROOT, log })
  const { runGrok } = createGrokRunner({
    log,
    liveTracker,
    archiveSessionDir,
  })

  let wsClient = null
  let healthHandle = null

  const healthPort = Number(process.env.HEALTH_PORT ?? 18765)
  try {
    healthHandle = await startHealthServer({
      port: healthPort,
      host: process.env.HEALTH_HOST || '127.0.0.1',
      log,
      getSnapshot: () =>
        buildHealthSnapshot({
          health,
          sessionQueue,
          sessionRuntime,
          liveGrokSessions: liveTracker.liveGrokSessions,
          maxParallel,
          extra: {
            debounceMs,
            groupScope: groupSessionScope(),
            queueStats: sessionQueue.stats(),
            runtime: sessionRuntime.snapshot(),
          },
        }),
      isOk: (s) => Boolean(s.connected),
    })
  } catch (err) {
    log('health server start fail', String(err.message || err).slice(0, 160))
  }

  const shutdown = async (signal) => {
    log('shutdown', signal || 'exit')
    health.connected = false
    try {
      if (wsClient && typeof wsClient.close === 'function') {
        wsClient.close({ force: true })
      }
    } catch (err) {
      log('ws close err', String(err.message || err).slice(0, 100))
    }
    try {
      if (healthHandle?.close) await healthHandle.close()
    } catch {
      /* ignore */
    }
    if (lockRelease) {
      try {
        lockRelease()
      } catch {
        /* ignore */
      }
    } else {
      releaseAppLock(lockPath, process.pid)
    }
    await dedupe.flush().catch(() => {})
  }

  process.on('SIGINT', () => {
    shutdown('SIGINT').finally(() => process.exit(0))
  })
  process.on('SIGTERM', () => {
    shutdown('SIGTERM').finally(() => process.exit(0))
  })
  process.on('exit', () => {
    try {
      releaseAppLock(lockPath, process.pid)
    } catch {
      /* ignore */
    }
  })

  const dispatcher = new Lark.EventDispatcher({
    encryptKey: process.env.FEISHU_ENCRYPT_KEY || '',
    verificationToken: process.env.FEISHU_VERIFICATION_TOKEN || '',
    loggerLevel: Lark.LoggerLevel.info,
  }).register({
    'im.message.receive_v1': async (data) => {
      try {
        const message = data?.message || data
        const senderInfo = data?.sender || {}
        const messageId = message?.message_id
        const chatId = message?.chat_id
        const chatType = message?.chat_type
        const senderOpenId =
          senderInfo?.sender_id?.open_id ||
          senderInfo?.id?.open_id ||
          senderInfo?.open_id ||
          ''
        const senderType = senderInfo?.sender_type
        const threadId =
          message?.thread_id ||
          message?.root_id ||
          message?.parent_id ||
          ''

        health.lastInboundAt = Date.now()

        const claim = await dedupe.claim(messageId)
        if (claim === 'duplicate' || claim === 'inflight') {
          log('dedupe', claim, messageId)
          return 'ok'
        }

        if (senderType === 'app') {
          await dedupe.commit(messageId)
          return 'ok'
        }

        if (allow.size && senderOpenId && !allow.has(senderOpenId)) {
          log('deny openId', senderOpenId)
          if (chatId) {
            await sendText(
              client,
              chatId,
              '未授权：此 Bot 仅对扫码授权用户开放。',
            ).catch(() => {})
          }
          await dedupe.commit(messageId)
          return 'ok'
        }

        const parsed = parseInboundContent(message)
        let text = parsed.text
        const resources = parsed.resources

        if (!hasTaskPayload(message)) {
          if (chatId) {
            await sendText(
              client,
              chatId,
              '暂只支持文本 / 图片 / 文件消息。',
            ).catch(() => {})
          }
          await dedupe.commit(messageId)
          return 'ok'
        }

        // download media early so path can be part of body
        let mediaResult = { files: [], errors: [] }
        if (resources.length > 0 && messageId) {
          mediaResult = await downloadInboundMedia({
            client,
            messageId,
            resources,
            cwd: defaultCwd,
            log,
          })
          if (!mediaResult.files.length && !text) {
            await sendText(
              client,
              chatId,
              `附件下载失败：${(mediaResult.errors || []).join('; ') || 'unknown'}`,
            ).catch(() => {})
            await dedupe.commit(messageId)
            return 'ok'
          }
        }

        // if media-only, synthesize a short task text
        if (!text && mediaResult.files.length) {
          text = '请查看我发送的附件并处理。'
        }

        const bodyWithMedia = formatMediaPrompt(mediaResult, text)

        if (chatType === 'group') {
          const forced = /^(?:\/grok|@grok|grok[:：]\s*|\/cwd\b)/i.test(text)
          const mentioned = mentionsBot(message, botOpenId)
          // media in group still needs mention unless forced
          if (!mentioned && !forced && resources.length === 0) {
            log('group skip (no bot mention)', chatId)
            await dedupe.commit(messageId)
            return 'ok'
          }
          if (!mentioned && !forced && resources.length > 0) {
            log('group skip media without mention', chatId)
            await dedupe.commit(messageId)
            return 'ok'
          }
        }

        const cleaned = bodyWithMedia
          .replace(/@_user_\d+/g, '')
          .replace(/^(?:\/grok|@grok|grok[:：]\s*)/i, '')
          .trim()

        // ─── 身份 L：解析前缀/口语 → 默认管理 + 产品/AI 粘滞 ───
        const rKey = roleStickyKey({
          chatType: chatType || 'p2p',
          chatId,
          openId: senderOpenId,
        })
        const stickyEntry = await roleSticky.get(rKey)
        // 角色解析用纯文本（去掉媒体块），避免附件说明干扰
        const textOnlyRaw = extractText(message)
          .replace(/@_user_\d+/g, '')
          .replace(/^(?:\/grok|@grok|grok[:：]\s*)/i, '')
          .trim()
        const roleSource = textOnlyRaw || cleaned
        const resolved = resolveRole({ text: roleSource, stickyEntry })

        if (resolved.isHelp) {
          await sendCard(client, chatId, {
            title: '🛠 执行型 Grok · 方案 L',
            template: 'blue',
            body: helpBody(),
          })
          await dedupe.commit(messageId)
          return 'ok'
        }

        // 更新粘滞
        if (resolved.explicitRole === 'leader' || resolved.clearSticky) {
          await roleSticky.clear(rKey)
        } else if (resolved.explicitRole === 'pm' || resolved.explicitRole === 'ai') {
          await roleSticky.set(rKey, resolved.explicitRole)
        }

        // 重新读粘滞（set 后）用于徽章剩余时间
        const stickyAfter = await roleSticky.get(rKey)
        const role = resolved.role
        const fromSticky = Boolean(
          !resolved.explicitRole &&
            stickyAfter &&
            (stickyAfter.role === 'pm' || stickyAfter.role === 'ai'),
        )
        const stickyRemainingMs = stickyAfter?.expiresAt
          ? Math.max(0, stickyAfter.expiresAt - Date.now())
          : resolved.stickyRemainingMs || 0
        const badge = roleBadge(role, { fromSticky, stickyRemainingMs })

        // 仅切换身份、无任务正文
        if (resolved.switchOnly && !mediaResult.files?.length) {
          const label = ROLE_META[role]?.label || role
          await sendCard(client, chatId, {
            title: `${badge} 已切换`,
            template: role === 'leader' ? 'grey' : 'purple',
            body: [
              role === 'leader'
                ? '已回到默认 **管理**。直接说事即可。'
                : `已进入 **${label}**（粘滞约 ${Math.round(stickyMs() / 60000)} 分钟）。直接说任务，或再说「换管理」回默认。`,
              '',
              `cwd: \`${cwdForRole(role, { root: ROOT, defaultCwd })}\``,
            ].join('\n'),
          })
          await dedupe.commit(messageId)
          return 'ok'
        }

        // 任务正文：去掉身份前缀后的 body；媒体消息保留 cleaned 结构
        let taskText = resolved.body
        if (mediaResult.files?.length && textOnlyRaw) {
          // 从纯文本去前缀，再拼媒体
          const stripped = resolveRole({ text: textOnlyRaw, stickyEntry: null })
          // 若有显式前缀已剥；粘滞场景 text 无前缀
          const pure = stripped.explicitRole ? stripped.body : (
            parseRoleDirectives(textOnlyRaw).explicitRole
              ? parseRoleDirectives(textOnlyRaw).body
              : resolved.body || textOnlyRaw
          )
          taskText = formatMediaPrompt(mediaResult, pure || '请查看附件。')
        } else if (mediaResult.files?.length && !textOnlyRaw) {
          taskText = cleaned
        }

        let cwd = cwdForRole(role, { root: ROOT, defaultCwd })
        let body = taskText
        try {
          const forCwd = (resolved.body || textOnlyRaw || taskText).trim()
          const parsedCwd = parseCwdDirective(forCwd, cwd)
          cwd = parsedCwd.cwd
          if (forCwd && forCwd !== parsedCwd.body && !mediaResult.files?.length) {
            body = parsedCwd.body
          } else if (mediaResult.files?.length && forCwd && forCwd !== parsedCwd.body) {
            body = formatMediaPrompt(mediaResult, parsedCwd.body || '请查看附件。')
          } else if (!mediaResult.files?.length) {
            body = parsedCwd.body
          }
        } catch (e) {
          await sendCard(client, chatId, {
            title: `${badge} ⚠️ 参数错误`,
            template: 'orange',
            body: String(e.message || e),
          }).catch(() => sendText(client, chatId, `⚠️ ${e.message}`))
          await dedupe.commit(messageId)
          return 'ok'
        }

        if (!String(body || '').trim() && !mediaResult.files?.length) {
          await sendCard(client, chatId, {
            title: `${badge} 空消息`,
            template: 'grey',
            body: '没有任务正文。直接说事，或发「帮助」。',
          })
          await dedupe.commit(messageId)
          return 'ok'
        }

        const sessionKey = stickyMapKey({
          chatType: chatType || 'p2p',
          chatId,
          openId: senderOpenId,
          cwd,
          threadId,
          role,
          groupSessionsPerUser: groupSessionsPerUser(),
          groupSessionScope: groupSessionScope(),
        })

        if (resolved.isStop) {
          const killed = sessionRuntime.stop(sessionKey)
          await sendCard(client, chatId, {
            title: killed ? `${badge} ⏹ 已请求停止` : `${badge} ⏹ 无运行中任务`,
            template: killed ? 'orange' : 'grey',
            body: killed
              ? `已向当前会话发送 SIGTERM。\n\`${sessionKey.slice(0, 48)}…\``
              : '当前会话没有可停止的 grok 进程。',
          }).catch(() =>
            sendText(
              client,
              chatId,
              killed ? '⏹ 已请求停止' : '⏹ 无运行中任务',
            ),
          )
          await dedupe.commit(messageId)
          return 'ok'
        }

        if (resolved.isNewTopic) {
          sessionRuntime.stop(sessionKey)
          sessionRuntime.bumpGeneration(sessionKey)
          const nextId = randomUUID()
          await mapStore.setEntry(sessionKey, {
            sessionId: nextId,
            rotatedAt: new Date().toISOString(),
            reason: 'user_new',
          })
          await appendHistory(
            historyRoot(cwd),
            sessionKey,
            {
              role: 'assistant',
              text: '(session reset by /new)',
            },
            { limit: 40 },
          )
          // 若新话题后还带了任务正文，继续往下执行；否则只确认
          if (!String(body || '').trim()) {
            await sendCard(client, chatId, {
              title: `${badge} 🆕 新话题`,
              template: 'purple',
              body: [
                '已切换新 Grok session，后续消息不再 resume 旧上下文。',
                `session: \`${nextId.slice(0, 8)}…\``,
                `key: \`${sessionKey.slice(0, 42)}…\``,
              ].join('\n'),
            }).catch(() => sendText(client, chatId, '🆕 已开启新会话'))
            await dedupe.commit(messageId)
            return 'ok'
          }
        }

        const modeHint = classifyMode(body)
        log(
          'inbound',
          chatType || '?',
          chatId?.slice(0, 12),
          'from=',
          senderOpenId?.slice(0, 12),
          `role=${role}`,
          fromSticky ? 'sticky' : resolved.explicitRole ? 'explicit' : 'default',
          'cwd=',
          cwd,
          'len=',
          body.length,
          `mode=${modeHint.mode}`,
          `turns=${modeHint.maxTurns}`,
          `skey=${sessionKey.slice(0, 48)}`,
          resources.length ? `media=${resources.length}` : '',
        )

        void inboundDebounce
          .push(
            sessionKey,
            {
              text: body,
              messageId,
              meta: {
                chatId,
                cwd,
                senderOpenId,
                chatType,
                modeHint,
                mediaFiles: mediaResult.files || [],
                role,
                badge,
                fromSticky,
                stickyRemainingMs,
              },
            },
            async (batch) => {
              const mergedBody = mergeDebouncedTexts(batch.texts)
              const ids = batch.messageIds
              const meta = batch.meta || {}
              const taskCwd = meta.cwd || cwd
              const taskChatId = meta.chatId || chatId
              const taskOpenId = meta.senderOpenId || senderOpenId
              const taskRole = meta.role || role || 'leader'
              const taskBadge =
                meta.badge ||
                roleBadge(taskRole, {
                  fromSticky: meta.fromSticky,
                  stickyRemainingMs: meta.stickyRemainingMs || 0,
                })
              const taskMode = classifyMode(mergedBody)

              const busy = sessionRuntime.isBusy(sessionKey)
              const qDepth = sessionQueue.depth(sessionKey)
              if (busy || qDepth > 0) {
                const pos = qDepth + 1
                await sendCard(client, taskChatId, {
                  title: `${taskBadge} 📥 已入队`,
                  template: 'turquoise',
                  body: [
                    `当前会话忙碌，任务已排队 **#${pos}**。`,
                    batch.texts.length > 1
                      ? `（已合并 ${batch.texts.length} 条连发消息）`
                      : '',
                    '',
                    `预览：${mergedBody.slice(0, 200)}${mergedBody.length > 200 ? '…' : ''}`,
                  ]
                    .filter(Boolean)
                    .join('\n'),
                }).catch(() =>
                  sendText(
                    client,
                    taskChatId,
                    `📥 已入队 #${pos}${batch.texts.length > 1 ? `（合并${batch.texts.length}条）` : ''}`,
                  ),
                )
              }

              sessionRuntime.markQueued(sessionKey)
              const job = sessionQueue.enqueue(sessionKey, async () => {
                sessionRuntime.unmarkQueued(sessionKey)
                sessionRuntime.clearStop(sessionKey)
                const started = Date.now()
                let beat = 0
                const heartbeat = setInterval(() => {
                  beat += 1
                  const min = Math.round((Date.now() - started) / 60000)
                  const d = sessionRuntime.depth(sessionKey)
                  sendCard(client, taskChatId, {
                    title: `${taskBadge} ⏳ 执行中 · ${min} 分钟`,
                    template: 'wathet',
                    body: [
                      `心跳 **#${beat}** · 仍在跑 grok`,
                      `身份 ${taskBadge} · session: \`${sessionKey.slice(0, 36)}…\``,
                      d.children ? `子进程: ${d.children}` : '',
                      '',
                      '说「停」或 `/stop` 可中止。',
                    ]
                      .filter(Boolean)
                      .join('\n'),
                  }).catch(() =>
                    sendText(
                      client,
                      taskChatId,
                      `⏳ 仍在执行… ${min} 分钟（#${beat}）`,
                    ),
                  )
                }, 60_000)

                try {
                  await ensureWorkspaceScaffold(taskCwd)

                  const histLimit = Number(process.env.CHAT_HISTORY_LIMIT || 12)
                  await appendHistory(
                    historyRoot(taskCwd),
                    sessionKey,
                    {
                      role: 'user',
                      text: mergedBody,
                      openId: taskOpenId,
                    },
                    { limit: Math.max(histLimit * 2, 40) },
                  )
                  const hist = await loadHistory(
                    historyRoot(taskCwd),
                    sessionKey,
                    histLimit,
                  )
                  const prior = hist.slice(0, -1)
                  const historyText = formatHistoryForPrompt(prior)

                  const taskPreview =
                    mergedBody.slice(0, 280) +
                    (mergedBody.length > 280 ? '…' : '')
                  await sendCard(client, taskChatId, {
                    title: `${taskBadge} 🚀 开始执行`,
                    template: 'wathet',
                    body: [
                      `**身份** ${taskBadge}`,
                      `**cwd** \`${taskCwd}\``,
                      `**模式** ${taskMode.mode} · max_turns=${taskMode.maxTurns}`,
                      `**session** \`${sessionKey.slice(0, 42)}…\``,
                      batch.texts.length > 1
                        ? `**合并** ${batch.texts.length} 条消息`
                        : '',
                      meta.mediaFiles?.length
                        ? `**附件** ${meta.mediaFiles.length} 个`
                        : '',
                      '',
                      '**任务**',
                      taskPreview,
                    ]
                      .filter(Boolean)
                      .join('\n'),
                  }).catch(() =>
                    sendText(
                      client,
                      taskChatId,
                      `🚀 开始执行\ncwd: ${taskCwd}\nmode: ${taskMode.mode}/${taskMode.maxTurns}\n任务: ${taskPreview}`,
                    ),
                  )

                  const reply = await runGrok(mergedBody, {
                    sessionKey,
                    chatId: taskChatId,
                    cwd: taskCwd,
                    mapStore,
                    historyText,
                    sessionRuntime,
                    role: taskRole,
                  })
                  const sec = Math.round((Date.now() - started) / 1000)
                  await sendReply(client, taskChatId, reply, {
                    title: `${taskBadge} ✅ 完成 · ${sec}s`,
                    template: 'green',
                    forceCard: true,
                  })
                  health.lastOutboundOkAt = Date.now()
                  void appendFriction(ROOT, {
                    role: taskRole,
                    kind: 'task_ok',
                    summary: String(mergedBody).slice(0, 200),
                    detail: String(reply).slice(0, 400),
                    sessionKey,
                    cwd: taskCwd,
                    ok: true,
                    sec,
                    tags: ['bridge'],
                  }).catch(() => {})
                  await appendHistory(
                    historyRoot(taskCwd),
                    sessionKey,
                    {
                      role: 'assistant',
                      text: String(reply).slice(0, 2000),
                    },
                    { limit: Math.max(histLimit * 2, 40) },
                  )
                  for (const id of ids) await dedupe.commit(id)
                  log(
                    'outbound ok',
                    'chars=',
                    reply.length,
                    'sec=',
                    sec,
                    batch.texts.length > 1
                      ? `merged=${batch.texts.length}`
                      : '',
                  )
                } catch (err) {
                  const msg = String(err.message || err).slice(0, 800)
                  health.lastError = msg
                  log('handle error', msg)
                  void appendFriction(ROOT, {
                    role: taskRole,
                    kind: /max\s*turns/i.test(msg)
                      ? 'max_turns'
                      : /timeout/i.test(msg)
                        ? 'timeout'
                        : /stopped by user/i.test(msg)
                          ? 'stopped'
                          : 'task_error',
                    summary: msg.slice(0, 240),
                    detail: String(mergedBody).slice(0, 400),
                    sessionKey,
                    cwd: taskCwd,
                    ok: false,
                    tags: ['bridge'],
                  }).catch(() => {})
                  const stopped = /stopped by user/i.test(msg)
                  await sendCard(client, taskChatId, {
                    title: stopped
                      ? `${taskBadge} ⏹ 已停止`
                      : `${taskBadge} ⚠️ 执行失败`,
                    template: stopped ? 'orange' : 'red',
                    body: stopped ? '任务已被「停」/ `/stop` 中止。' : msg,
                  }).catch(() =>
                    sendText(
                      client,
                      taskChatId,
                      stopped ? '⏹ 已停止' : `⚠️ 执行失败：${msg}`,
                    ),
                  )
                  for (const id of ids) await dedupe.forget(id)
                } finally {
                  clearInterval(heartbeat)
                  sessionRuntime.clearStop(sessionKey)
                }
              })
              return job
            },
          )
          .catch((err) => {
            log('debounce/queue error', String(err.message || err).slice(0, 200))
          })
      } catch (err) {
        log('handler crash', String(err.message || err).slice(0, 300))
        health.lastError = String(err.message || err).slice(0, 300)
      }
      return 'ok'
    },
  })

  wsClient = new Lark.WSClient({
    appId: cred.appId,
    appSecret: cred.appSecret,
    domain,
    loggerLevel: Lark.LoggerLevel.info,
  })

  log('starting WS long connection…')
  health.startedAt = Date.now()
  await wsClient.start({ eventDispatcher: dispatcher })
  health.connected = true
  log(
    'WS started — agent mode ready',
    `parallel=${maxParallel}`,
    `group_scope=${groupSessionScope()}`,
    `debounce=${debounceMs}ms`,
    healthHandle?.port ? `health=:${healthHandle.port}` : 'health=off',
  )
}

main().catch((err) => {
  console.error('[fatal]', err)
  process.exit(1)
})
