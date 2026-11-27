export function incompleteStatus(error) {
  if (error?.code === 'GROK_PARTIAL') return 'partial'
  if (error?.code === 'H_AWAITING_CONFIRMATION') return 'awaiting_confirmation'
  return null
}

export function incompleteFields(error) {
  const status = incompleteStatus(error)
  if (!status) return {}
  return {
    status,
    ...(error.uncertainOutcome === true ? { uncertainOutcome: true } : {}),
    ...(error.terminationState === 'unknown' ? { terminationState: 'unknown' } : {}),
    partialOutput: String(error.partialOutput || '').slice(0, 12000),
    incompleteReason: String(error.incompleteReason || '').slice(0, 512),
    retryable: false,
  }
}

export function incompleteLabel(status) {
  if (status === 'partial') return '任务未完成'
  if (status === 'awaiting_confirmation') return '结果待确认'
  return ''
}

export function incompleteDelivery(error, metadata = {}) {
  const status = incompleteStatus(error)
  if (!status) return null
  const { partialOutput, incompleteReason } = incompleteFields(error)
  const title = '⚠️ ' + incompleteLabel(status)
  const reasonLabel = incompleteReason === 'continue_exhausted' ? '自动续跑已用尽，本轮没有收尾。'
    : incompleteReason === 'termination_unknown' ? '尚未确认执行进程已经停止。' : incompleteReason
  const content = [
    status === 'partial' ? '本轮任务未完成，不会自动重跑。' : '本轮结果尚未确认，请先核对实际执行情况，避免重复操作。',
    reasonLabel && '原因：' + reasonLabel,
    partialOutput && '**已产出的部分**\n\n' + partialOutput,
  ].filter(Boolean).join('\n\n')
  const body = content.length > 12000 ? content.slice(0, 11980) + '\n（部分输出过长，已截断）' : content
  return {
    status,
    card: { kind: 'card', title, body, template: 'orange' },
    terminalEvent: {
      type: 'task_' + status,
      payload: { ...metadata, incompleteReason, partialChars: partialOutput.length, retryable: false },
    },
  }
}
