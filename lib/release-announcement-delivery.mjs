import crypto from 'node:crypto'

function safe(value, max = 120) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

export function releaseAnnouncementDeliveryId(item = {}) {
  const seed = `${safe(item.announcementId, 64)}|${safe(item.recipientKey, 64)}`
  return `release-${crypto.createHash('sha256').update(seed).digest('hex').slice(0, 32)}`
}

export function createReleaseAnnouncementDelivery({
  controlClient,
  handles,
  sender,
  deliveryOutbox,
  log = () => {},
} = {}) {
  if (!controlClient || typeof controlClient.fetchReleaseAnnouncements !== 'function') {
    throw new Error('release announcement delivery requires control client')
  }
  if (!Array.isArray(handles) || !sender?.sendActionCard || !deliveryOutbox) {
    throw new Error('release announcement delivery dependencies incomplete')
  }
  let running = false
  let last = { fetched: 0, delivered: 0, pending: 0, skipped: 0 }

  async function runOnce() {
    if (running) return { skipped: 'busy', ...last }
    running = true
    const summary = { fetched: 0, delivered: 0, pending: 0, skipped: 0 }
    try {
      const response = await controlClient.fetchReleaseAnnouncements()
      const items = Array.isArray(response?.pending) ? response.pending : []
      summary.fetched = items.length
      for (const item of items) {
        const handle = handles.find((candidate) => candidate.appId === item.appId)
        if (!handle?.client || handle.health?.connected === false) {
          summary.skipped += 1
          continue
        }
        const deliveryId = releaseAnnouncementDeliveryId(item)
        const scope = `release:${item.appId}`
        const outboxRecord = await deliveryOutbox.enqueue(scope, {
          deliveryId,
          taskId: `release:${safe(item.announcementId, 64)}`,
          runId: safe(item.announcementId, 64),
          engine: 'platform',
          receiveId: item.openId,
          receiveIdType: 'open_id',
          payload: {
            kind: 'card',
            title: `✨ 新功能上线｜${safe(item.title, 40)}`,
            body: safe(item.body, 400),
            template: 'blue',
          },
        })
        const attempt = await deliveryOutbox.attempt(scope, deliveryId, async (delivery) => {
          const buttons = item.actionUrl
            ? [{ text: safe(item.actionText || '立即查看', 16), url: item.actionUrl }]
            : []
          return sender.sendActionCard(
            handle.client,
            item.openId,
            {
              title: `✨ 新功能上线｜${safe(item.title, 40)}`,
              body: safe(item.body, 400),
              template: 'blue',
              buttons,
            },
            'open_id',
            delivery.requestUuid,
          )
        })
        if (!attempt.ok) {
          if (!attempt.skipped || attempt.skipped === 'backoff') summary.pending += 1
          continue
        }
        const messageId = attempt.messageId || attempt.delivery?.messageId || outboxRecord?.messageId || ''
        if (!messageId) {
          summary.pending += 1
          continue
        }
        try {
          await controlClient.ackReleaseAnnouncement({
            announcementId: item.announcementId,
            recipientKey: item.recipientKey,
            uid: item.uid,
            appId: item.appId,
            messageId,
          })
          summary.delivered += 1
        } catch (error) {
          summary.pending += 1
          log('release announcement ack fail', safe(item.announcementId, 64), safe(error?.message || error, 120))
        }
      }
      last = summary
      return summary
    } finally {
      running = false
    }
  }

  function snapshot() {
    return { enabled: true, ...last, running }
  }

  return { runOnce, snapshot }
}
