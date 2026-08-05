import fs from 'node:fs/promises'

function normalized(value) {
  return String(value || '').trim().toLowerCase()
}

export async function loadReminderGrants(filePath) {
  try {
    const raw = JSON.parse(await fs.readFile(filePath, 'utf8'))
    return Array.isArray(raw?.grants) ? raw.grants : []
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
}

export function resolveReminderRecipient({ sender, requested, users, grants = [] } = {}) {
  if (!sender?.uid || !sender?.openId) throw new Error('提醒创建者缺少飞书私聊身份')
  const key = normalized(requested || 'self')
  if (!key || key === 'self' || key === '本人' || key === '我') {
    return {
      recipient: 'self',
      recipientUid: sender.uid,
      recipientName: sender.name || sender.uid,
      receiveId: sender.openId,
      receiveIdType: 'open_id',
    }
  }

  const grant = grants.find((entry) => {
    if (!entry || entry.active === false || entry.senderUid !== sender.uid) return false
    const aliases = [entry.recipientUid, `user:${entry.recipientUid}`, ...(entry.aliases || [])]
    return aliases.some((alias) => normalized(alias) === key)
  })
  if (!grant) throw new Error('该收件人尚未授权接收此 Bot 的提醒')

  const target = (users || []).find((user) => user?.uid === grant.recipientUid)
  if (!target?.active || !target?.unionId) throw new Error('授权收件人缺少可用的飞书 union_id')
  return {
    recipient: `user:${target.uid}`,
    recipientUid: target.uid,
    recipientName: target.name || target.uid,
    receiveId: target.unionId,
    receiveIdType: 'union_id',
  }
}
