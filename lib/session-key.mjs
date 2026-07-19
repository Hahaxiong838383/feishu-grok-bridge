/**
 * Deterministic Feishu session keys (Hermes-style).
 *
 * DM:    feishu:dm:{open_id|chat_id}:{cwdHash}
 * Group: feishu:group:{chat_id}:{open_id}:{cwdHash}  (per-user default)
 *        feishu:group:{chat_id}:{cwdHash}            (shared group)
 * Topic: feishu:group:{chat_id}:topic:{threadId}[:{open_id}]:{cwdHash}
 */
import { createHash } from 'node:crypto'
import path from 'node:path'

export function cwdHash(cwd) {
  const resolved = path.resolve(String(cwd || ''))
  return createHash('sha256').update(resolved).digest('hex').slice(0, 10)
}

/**
 * @param {{
 *   chatType?: string,
 *   chatId?: string,
 *   openId?: string,
 *   cwd?: string,
 *   threadId?: string,
 *   groupSessionsPerUser?: boolean,
 *   groupSessionScope?: 'group'|'group_sender'|'group_topic'|'group_topic_sender',
 * }} p
 */
export function buildSessionKey(p) {
  const chatType = String(p.chatType || 'p2p').toLowerCase()
  const chatId = String(p.chatId || '').trim()
  const openId = String(p.openId || '').trim()
  const threadId = String(p.threadId || '').trim()
  const ch = cwdHash(p.cwd)
  const groupPerUser = p.groupSessionsPerUser !== false
  const scope = p.groupSessionScope || (groupPerUser ? 'group_sender' : 'group')

  const isDm =
    chatType === 'p2p' ||
    chatType === 'private' ||
    chatType === 'dm' ||
    chatType === 'direct'

  if (isDm) {
    const id = openId || chatId || 'unknown'
    return `feishu:dm:${id}:${ch}`
  }

  const gid = chatId || 'unknown'
  if (scope === 'group_topic' || scope === 'group_topic_sender') {
    const tid = threadId || 'main'
    if (scope === 'group_topic_sender' && openId) {
      return `feishu:group:${gid}:topic:${tid}:${openId}:${ch}`
    }
    return `feishu:group:${gid}:topic:${tid}:${ch}`
  }

  if (scope === 'group_sender' || groupPerUser) {
    const uid = openId || 'unknown'
    return `feishu:group:${gid}:${uid}:${ch}`
  }

  return `feishu:group:${gid}:${ch}`
}

/** Legacy map key used before P1: `${chatId}:${cwd}` */
export function legacyMapKey(chatId, cwd) {
  return `${chatId}:${cwd}`
}

/**
 * Build sticky map key (same as session logical key).
 */
export function stickyMapKey(params) {
  return buildSessionKey(params)
}
