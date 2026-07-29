export function presentTaskFailure(message, partialOutput = '') {
  const msg = String(message || '')
  const partial = String(partialOutput || '')
  const all = `${msg}\n${partial}`

  if (
    /lark-cli|open\.feishu\.cn\/page\/cli|accounts\.feishu\.cn\/oauth\/v1\/device\/verify/i.test(all) &&
    /user identity|用户身份|logged-in user|resolvable open_id|auth qrcode|device.flow|授权/i.test(all)
  ) {
    return {
      kind: 'feishu_cli_auth',
      body: '这项飞书操作需要单独完成一次用户身份授权。平台会用当前机器人主动生成专属授权卡，并只申请当前任务所需权限；授权后自动续跑原任务，不需要重新发送。后台授予的机器人应用权限与用户身份授权不是同一套授权。',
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
