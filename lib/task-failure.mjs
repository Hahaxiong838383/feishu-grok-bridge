export function presentTaskFailure(message, partialOutput = '') {
  const msg = String(message || '')
  const partial = String(partialOutput || '')
  const all = `${msg}\n${partial}`

  if (
    /lark-cli|open\.feishu\.cn\/page\/cli/i.test(all) &&
    /user identity|用户身份|logged-in user|resolvable open_id|auth qrcode|device.flow|授权/i.test(all)
  ) {
    return {
      kind: 'feishu_cli_auth',
      body: '通讯录需要单独完成一次用户身份登录。请使用会话中的平台授权卡完成授权；若未看到授权卡，请重新发送原任务获取新链接。后台授予的机器人权限与这一步不是同一套授权。',
      includePartial: false,
    }
  }

  if (/provider\.auth_error|api key appears to be invalid|\b401\b/i.test(all)) {
    return {
      kind: 'provider_auth',
      body: 'Kimi 本次鉴权未通过，系统未确认订阅已失效。请直接重试原任务；只有「配置」页明确显示“需重绑”时，才需要重新绑定 Kimi Code。',
      includePartial: false,
    }
  }

  if (/session id\s+[0-9a-f-]+\s+is already in use|grok exit 143\s*:/i.test(all)) {
    return {
      kind: 'session_conflict',
      body: '会话仍在收尾，平台自动切换新会话时未能完成。本次错误已记录，不需要重新绑定订阅或清理配置。',
      includePartial: false,
    }
  }

  return { kind: 'generic', body: msg, includePartial: true }
}
