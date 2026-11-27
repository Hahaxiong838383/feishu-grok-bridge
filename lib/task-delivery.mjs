/**
 * Task final-delivery policy shared by success/failure paths.
 *
 * A streamed card may be far above the current viewport after a task yields to
 * background. Updating that old card is not delivery: it creates no new chat
 * message and no notification. Background results therefore seal the old card
 * and always send a fresh message at the bottom of the conversation.
 */
export async function deliverFinalResult({
  streaming,
  streamCard,
  backgroundHandle,
  sealPayload,
  inlinePayload,
  sendFresh,
}) {
  let activeStreaming = Boolean(streaming)
  let deliveredInline = false

  if (activeStreaming && backgroundHandle) {
    await streamCard.finish(sealPayload)
    activeStreaming = false
  }

  if (activeStreaming) {
    deliveredInline = await streamCard.finish(inlinePayload)
    activeStreaming = false
  }

  const messageId = deliveredInline ? streamCard.messageId : await sendFresh()
  return { streaming: activeStreaming, deliveredInline, messageId }
}

export function deliverIncompleteCard(record, { streaming, streamCard, backgroundHandle, sendStored }) {
  const { title: heading, body, template } = record.payload
  return deliverFinalResult({
    streamCard, streaming, backgroundHandle,
    inlinePayload: { heading, body, template },
    sealPayload: { heading, body: '详情见下方新消息 ⬇️', template },
    sendFresh: () => sendStored(record),
  })
}
