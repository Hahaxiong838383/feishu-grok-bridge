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
      body: '当前 Kimi Code 订阅凭据已失效。请发送「配置」打开后台，重新绑定 Kimi Code 后再试。',
      includePartial: false,
    }
  }

  return { kind: 'generic', body: msg, includePartial: true }
}
