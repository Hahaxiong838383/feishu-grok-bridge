const EVOLVE_CARD_COMMANDS = new Set([
  'evolve_accept',
  'evolve_detail',
  'evolve_ignore',
  'evolve_apply',
])

export function resolveEvolveCardAction({
  kind,
  allow = new Set(),
  operatorOpenId = '',
  value = {},
  pending = null,
  cmd = '',
} = {}) {
  if (!EVOLVE_CARD_COMMANDS.has(cmd)) {
    return { ok: false, type: 'error', content: '未知的进化操作' }
  }
  if (kind !== 'owner' && kind !== 'user') {
    return { ok: false, type: 'error', content: '当前 Bot 不支持自进化操作' }
  }
  if (allow.size && (!operatorOpenId || !allow.has(operatorOpenId))) {
    return { ok: false, type: 'error', content: '没有权限操作这条建议' }
  }
  const decisionId = String(value?.decisionId || '')
  if (!decisionId || String(pending?.id || '') !== decisionId) {
    return { ok: false, type: 'warning', content: '这条建议已经过期，请重新评估进化' }
  }
  if (pending?.inFlight) {
    return { ok: false, type: 'warning', content: '这条建议正在处理中，请稍候' }
  }
  const role = kind === 'user'
    ? 'all'
    : ['leader', 'pm', 'ai', 'all'].includes(value?.role)
    ? value.role
    : ['leader', 'pm', 'ai', 'all'].includes(pending?.role)
      ? pending.role
      : 'all'
  const kindByCommand = {
    evolve_accept: 'agree',
    evolve_apply: 'apply',
    evolve_ignore: 'skip',
    evolve_detail: 'detail',
  }
  return {
    ok: true,
    decisionId,
    role,
    decision: { kind: kindByCommand[cmd], role, decisionId },
  }
}

export { EVOLVE_CARD_COMMANDS }
