import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import { atomicWriteJson, withFileMutationQueue } from './file-mutation-queue.mjs'
import { isTrustedButtonUrl } from './trusted-button-url.mjs'

const VERSION = 1
const ENGINES = new Set(['grok', 'kimi', 'zhipu', 'minimax', 'omp'])

function text(value, max) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function stringList(value, { max = 100, itemMax = 80, allowed = null } = {}) {
  const seen = new Set()
  const result = []
  for (const item of Array.isArray(value) ? value : []) {
    const normalized = text(item, itemMax)
    if (!normalized || seen.has(normalized) || (allowed && !allowed.has(normalized))) continue
    seen.add(normalized)
    result.push(normalized)
    if (result.length >= max) break
  }
  return result
}

function normalizeAudience(value = {}) {
  return {
    uids: stringList(value.uids),
    engines: stringList(value.engines, { max: 8, itemMax: 24, allowed: ENGINES }),
    sites: stringList(value.sites, { max: 8, itemMax: 32 }),
    perBot: Boolean(value.perBot),
  }
}

function normalizeAnnouncement(input, now) {
  const id = text(input?.announcementId || input?.id, 64)
  if (!/^[a-z0-9][a-z0-9_.-]{3,63}$/i.test(id)) throw new Error('invalid announcement id')
  const title = text(input?.title, 40)
  const purpose = text(input?.purpose, 100)
  const expectedEffect = text(input?.expectedEffect, 120)
  if (!title || !purpose || !expectedEffect) throw new Error('announcement content incomplete')
  const actionText = text(input?.actionText, 16)
  const actionUrl = text(input?.actionUrl, 500)
  if (actionUrl && !isTrustedButtonUrl(actionUrl)) throw new Error('announcement action url is not trusted')
  return {
    version: VERSION,
    announcementId: id,
    title,
    purpose,
    expectedEffect,
    actionText: actionUrl ? actionText || '立即查看' : '',
    actionUrl: actionUrl || '',
    audience: normalizeAudience(input?.audience),
    behaviorContractVersion: text(input?.behaviorContractVersion, 40),
    publishedAt: new Date(now).toISOString(),
    status: 'published',
  }
}

function targetKey(user, perBot) {
  const identity = perBot ? `app:${user.appId}` : `person:${user.personId || user.uid}`
  return crypto.createHash('sha256').update(identity).digest('hex').slice(0, 24)
}

function newerUser(a, b) {
  const at = Date.parse(a?.lastActiveAt || a?.updatedAt || a?.createdAt || '') || 0
  const bt = Date.parse(b?.lastActiveAt || b?.updatedAt || b?.createdAt || '') || 0
  if (at !== bt) return at > bt ? a : b
  return String(a?.appId || '').localeCompare(String(b?.appId || '')) <= 0 ? a : b
}

function matchesAudience(user, audience) {
  if (!user?.active || !user.appId || !user.openId) return false
  if (audience.uids.length && !audience.uids.includes(String(user.uid || ''))) return false
  if (audience.engines.length && !audience.engines.includes(String(user.engine || 'grok'))) return false
  if (audience.sites.length && !audience.sites.includes(String(user.executionSite || 'dev198'))) return false
  return true
}

export function formatReleaseAnnouncementBody(announcement) {
  return [
    `**功能**：${text(announcement?.purpose, 100)}`,
    `**预期效果**：${text(announcement?.expectedEffect, 120)}`,
  ].join('\n')
}

export function createReleaseAnnouncementStore(file, { now = () => Date.now(), log = () => {} } = {}) {
  let state = { version: VERSION, announcements: {}, deliveries: {} }
  let loaded = false

  async function readState() {
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
      state = {
        version: VERSION,
        announcements: parsed?.announcements && typeof parsed.announcements === 'object' ? parsed.announcements : {},
        deliveries: parsed?.deliveries && typeof parsed.deliveries === 'object' ? parsed.deliveries : {},
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    loaded = true
    return state
  }

  async function load() {
    return readState()
  }

  function assertLoaded() {
    if (!loaded) throw new Error('release announcement store used before load')
  }

  async function mutate(fn) {
    return withFileMutationQueue(file, async () => {
      await readState()
      const result = await fn()
      await atomicWriteJson(file, state, { mode: 0o600 })
      return result
    })
  }

  async function publish(input) {
    return mutate(async () => {
      const announcement = normalizeAnnouncement(input, now())
      const existing = state.announcements[announcement.announcementId]
      if (existing) {
        const comparable = { ...announcement, publishedAt: existing.publishedAt }
        if (JSON.stringify(existing) !== JSON.stringify(comparable)) throw new Error('announcement id already published with different content')
        return { announcement: existing, created: false }
      }
      state.announcements[announcement.announcementId] = announcement
      return { announcement, created: true }
    })
  }

  function pending(users, { site = '', limit = 50 } = {}) {
    assertLoaded()
    const items = []
    const announcements = Object.values(state.announcements)
      .filter((announcement) => announcement.status === 'published')
      .sort((a, b) => String(a.publishedAt).localeCompare(String(b.publishedAt)))
    for (const announcement of announcements) {
      const candidates = (Array.isArray(users) ? users : [])
        .filter((user) => matchesAudience(user, announcement.audience))
      const targets = announcement.audience.perBot
        ? candidates
        : [...candidates.reduce((groups, user) => {
            const key = String(user.personId || user.uid || '')
            if (!key) return groups
            groups.set(key, groups.has(key) ? newerUser(groups.get(key), user) : user)
            return groups
          }, new Map()).values()]
      for (const user of targets.filter((candidate) => String(candidate.executionSite || 'dev198') === site)) {
        const recipientKey = targetKey(user, announcement.audience.perBot)
        const deliveryKey = `${announcement.announcementId}:${recipientKey}`
        if (state.deliveries[deliveryKey]?.status === 'acked') continue
        items.push({
          announcementId: announcement.announcementId,
          recipientKey,
          uid: String(user.uid || ''),
          appId: String(user.appId || ''),
          openId: String(user.openId || ''),
          title: announcement.title,
          body: formatReleaseAnnouncementBody(announcement),
          actionText: announcement.actionText,
          actionUrl: announcement.actionUrl,
          behaviorContractVersion: announcement.behaviorContractVersion,
        })
        if (items.length >= Math.max(1, Math.min(200, Number(limit) || 50))) return items
      }
    }
    return items
  }

  async function ack({ announcementId, recipientKey, uid = '', appId = '', messageId = '' } = {}) {
    return mutate(async () => {
      const id = text(announcementId, 64)
      const recipient = text(recipientKey, 64)
      if (!state.announcements[id]) throw new Error('unknown announcement')
      if (!/^[a-f0-9]{24}$/.test(recipient)) throw new Error('invalid announcement recipient')
      const deliveryKey = `${id}:${recipient}`
      const existing = state.deliveries[deliveryKey]
      if (existing?.status === 'acked') return existing
      const delivery = {
        status: 'acked',
        announcementId: id,
        recipientKey: recipient,
        uid: text(uid, 80),
        appId: text(appId, 80),
        messageId: text(messageId, 160),
        ackedAt: new Date(now()).toISOString(),
      }
      state.deliveries[deliveryKey] = delivery
      return delivery
    })
  }

  function snapshot() {
    assertLoaded()
    return {
      announcements: Object.keys(state.announcements).length,
      delivered: Object.values(state.deliveries).filter((item) => item.status === 'acked').length,
    }
  }

  return { load, publish, pending, ack, snapshot }
}
