const ACCEPTANCE_CODE_RE = /\bH-ACCEPT-[A-Z0-9][A-Z0-9_-]{2,63}\b/gi
const PRIVATE_ID_PATTERNS = [
  { re: /\bcli_[A-Za-z0-9_-]{6,}\b/g, label: '飞书 App ID' },
  { re: /\bou_[A-Za-z0-9_-]{6,}\b/g, label: '飞书 open_id' },
  { re: /\bu-[a-z0-9][a-z0-9._-]{3,}\b/gi, label: '平台用户 ID' },
  {
    re: /\b(?:(?:10|127)(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})(?::\d+)?\b/g,
    label: '内部网络地址',
  },
  { re: /(^|[\s`"'(（])\/(?:home|srv|Users|root|private|var|etc|opt|tmp)(?:\/[^\s`"'，。；;）)]*)?/gm, label: '绝对文件路径' },
  { re: /\b(?:bearer|authorization|token|secret)\s*[:=]\s*\S+/gi, label: '凭据或令牌' },
]

function textOf(record) {
  return [record?.编号, record?.标题, record?.['需求 & 问题描述'], record?.预期结果]
    .map((value) => String(value || ''))
    .join('\n')
}

export function extractAcceptanceCodes(record) {
  return [...new Set(textOf(record).match(ACCEPTANCE_CODE_RE) || [])]
}

export function buildBaseIntakePolicy(record) {
  const text = textOf(record)
  const readOnly = /只读|仅查询|只查询|不要写|不得写|禁止写|不写入|不修改|不要修改|其他不动|不改动/i.test(text)
  const allowsLarkCli = /多维表格|电子表格|云文档|知识库|飞书日历|通讯录|飞书任务|飞书消息|飞书邮箱|飞书会议|妙记/i.test(text)
  const requiresRuntimeStatus = /平台.{0,8}(运行|状态)|系统.{0,8}(运行|状态)|Bot.{0,8}(在线|数量|总数)|机器人.{0,8}(在线|数量|总数)|队列/i.test(text)
  return {
    readOnly,
    allowsLarkCli,
    requiresRuntimeStatus,
    acceptanceCodes: extractAcceptanceCodes(record),
    requiredFacts: {
      version: /版本/i.test(text),
      bots: /Bot|机器人/i.test(text) && /在线|数量|总数/i.test(text),
      queue: /队列/i.test(text),
    },
  }
}

export function formatTrustedRuntimeStatus(status) {
  if (!status || typeof status !== 'object' || status.error) {
    return '平台可信运行状态：当前不可用。禁止自行猜测；结果必须明确标记为无法验收。'
  }
  const summary = status.summary || {}
  const sites = (Array.isArray(status.sites) ? status.sites : []).map((site) =>
    `  - ${site.executionSite || '未知站点'}：Bot ${Number(site.botsConnected || 0)}/${Number(site.botsTotal || 0)}；运行 ${Number(site.activeTasks || 0)}；等待 ${Number(site.waitingTasks || 0)}；队列 ${Number(site.queueDepth || 0)}${site.stale ? '；数据已过期' : ''}`,
  )
  return [
    '平台可信运行状态（由 H 控制面生成，仅可据此作答）：',
    `- 控制面版本：${status.controlVersion || '未知'}`,
    `- Bot 在线：${Number(summary.botsConnected || 0)}/${Number(summary.botsTotal || 0)}`,
    `- 当前任务：运行 ${Number(summary.activeTasks || 0)}；等待 ${Number(summary.waitingTasks || 0)}；队列 ${Number(summary.queueDepth || 0)}；待送达 ${Number(summary.outboxPending || 0)}`,
    `- 采样时间：${status.generatedAt || '未知'}${status.fresh === false ? '（存在过期站点数据）' : ''}`,
    ...sites,
  ].join('\n')
}

function sensitiveViolations(reply) {
  const violations = []
  for (const { re, label } of PRIVATE_ID_PATTERNS) {
    re.lastIndex = 0
    if (re.test(reply)) violations.push(`结果包含${label}`)
  }
  return violations
}

function includesQueueFact(reply, value) {
  return new RegExp(`队列(?:深度)?[^\\d]{0,12}${Number(value || 0)}(?:\\D|$)`).test(reply)
}

export function validateBaseIntakeResult({ policy, reply, larkAudit, trustedContext } = {}) {
  const answer = String(reply || '').trim()
  const violations = []
  if (!answer) violations.push('真实 Runner 未返回可验收结果')
  for (const code of policy?.acceptanceCodes || []) {
    if (!answer.includes(code)) violations.push(`缺少验收码 ${code}`)
  }
  violations.push(...sensitiveViolations(answer))

  const auditRequired = policy?.readOnly || !policy?.allowsLarkCli
  if (auditRequired && !larkAudit) violations.push('缺少 lark-cli 调用审计，无法确认外部读写边界')
  if (larkAudit?.tampered) violations.push('lark-cli 调用审计出现截断或篡改')
  if (policy?.readOnly && larkAudit?.writes?.length) violations.push('只读任务发生了飞书写入')
  if (!policy?.allowsLarkCli && larkAudit?.calls?.length) violations.push('非飞书业务任务调用了 lark-cli')
  if (larkAudit?.failed?.length) violations.push('存在失败的飞书调用，不能据此宣称任务完成')
  if (larkAudit?.unfinishedListRead) violations.push('飞书列表读取未翻页到末尾')

  if (policy?.requiresRuntimeStatus) {
    const status = trustedContext && !trustedContext.error ? trustedContext : null
    if (!status) {
      violations.push('缺少控制面可信运行状态')
    } else {
      const summary = status.summary || {}
      if (policy.requiredFacts?.version && status.controlVersion && !answer.includes(String(status.controlVersion))) {
        violations.push('结果未包含控制面真实版本')
      }
      if (policy.requiredFacts?.bots) {
        const bots = `${Number(summary.botsConnected || 0)}/${Number(summary.botsTotal || 0)}`
        if (!answer.replace(/\s+/g, '').includes(bots)) violations.push('结果未包含 Bot 在线真实数量')
      }
      if (policy.requiredFacts?.queue && !includesQueueFact(answer, summary.queueDepth)) {
        violations.push('结果未包含真实队列深度')
      }
    }
  }
  return { ok: violations.length === 0, violations }
}

export function assertBaseIntakeResult(input) {
  const validation = validateBaseIntakeResult(input)
  if (validation.ok) return validation
  const error = new Error(`Base Intake 验收未通过：${validation.violations.join('；')}`)
  error.code = 'BASE_INTAKE_VALIDATION_FAILED'
  error.validation = validation
  throw error
}
