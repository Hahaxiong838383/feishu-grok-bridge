import fs from 'node:fs/promises'

// 收件人名允许带 @（飞书 @ 出来的显示名会原样进 prompt，Bot 常照抄）。
function normalized(value) {
  return String(value || '').trim().replace(/^@+/, '').trim().toLowerCase()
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

  // senderUid 为 '*' 表示全平台租户都可用这条授权（2026-09-20 川哥拍板：
  // 「给川哥发提醒」不只开给张雨琦，全平台都开）。收件人仍必须是名单里显式列出的人。
  const grant = grants.find((entry) => {
    if (!entry || entry.active === false) return false
    if (entry.senderUid !== '*' && entry.senderUid !== sender.uid) return false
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
