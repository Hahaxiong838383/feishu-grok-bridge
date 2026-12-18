/**
 * 引擎判定：显式 context 优先，否则认 runner 打在 message 最前面的前缀。
 * 前缀是 runner 自己拼的（`grok exit N:` / `kimi exit N:` / `omp(zhipu) exit N:`），
 * 且下游两跳都是保头截断，所以前缀一定活着——但**前提是 runner 自己没把头切掉**
 * （见 lib/error-tail.mjs 的那段教训）。
 */
function detectEngine(text, explicit) {
  const e = String(explicit || '').toLowerCase()
  if (e === 'grok' || e === 'kimi' || e === 'omp') return e
  if (/\bgrok (?:exit|resume)\b/i.test(text)) return 'grok'
  if (/\bkimi exit\b/i.test(text)) return 'kimi'
  if (/\bomp\([^)]*\) exit\b/i.test(text)) return 'omp'
  return ''
}

const AUTH_BODY = {
  // 原文保留：Kimi 的 15 分钟 access token 会正常过期，绝大多数 401 重试即好
  kimi: 'Kimi 本次鉴权未通过，系统未确认订阅已失效。请直接重试原任务；只有「配置」页明确显示“需重绑”时，才需要重新绑定 Kimi Code。',
  // grok 有两条线路（订阅授权 / 自定义接口地址），两边的补救动作不同，
  // 而错误文本本身分不出是哪条——两条都说清楚，别替用户猜。
  grok:
    'Grok 线路鉴权未通过（上游返回 401，密钥被拒绝）。如果你绑的是「自定义接口地址」，多半是接口方更换或停用了 API key —— 请到用户后台把新的密钥重新填一次；如果用的是订阅授权，请直接重试原任务，只有「配置」页明确显示“需重绑”时才需要重新授权。',
  '':
    '当前订阅鉴权未通过（上游返回 401），系统未确认订阅已失效。请直接重试原任务；只有「配置」页明确显示“需重绑”时，才需要重新绑定订阅。',
}

/**
 * 订阅池用量窗口打满（402）—— 与下面 QUOTA_BODY（API credits，403）是**两个计费池**。
 * ⚠️ 2026-09-05 实测：01:42 报 402，02:10 同一账号未充值即恢复 —— 它是**周期性窗口**，
 * 不是耗尽。文案绝不能让用户去「续订」。
 *
 * 2026-09-04 实测同一个 bot、同一条提示：走 API key 通道报
 * `403 personal-team-blocked:spending-limit`，走订阅 session 报
 * `402 Grok Build usage balance exhausted`。两条路各撞各的墙，措辞也不同——
 * 此前只认 403 那套关键词，402 会落进 generic 把原始 JSON 甩给用户。
 */
const SUBSCRIPTION_QUOTA_BODY = {
  grok:
    '你的 Grok 订阅额度暂时用满（上游返回 402）。这通常是周期性用量窗口打满，实测约半小时会自动恢复，稍后再发一次即可，平台配置无需变动。如果连续几小时都是这个提示，再去 grok.com 查看订阅状态；绑过「自定义接口地址」的也可以先切到那条线路顶上。',
  '': '当前订阅的额度暂时用满（上游返回 402），通常稍后会自动恢复，请过一会儿再试，平台配置无需变动。',
}

const QUOTA_BODY = {
  grok:
    '你的 Grok API 额度已用完（上游返回 403），需要充值或升级后才能继续，平台配置无需变动。注意这与 SuperGrok 订阅额度是两个独立的池子——如果你在用户后台绑过「自定义接口地址」，也可以先切到那条线路顶上。',
  '': '当前订阅的 API 额度已用完（上游拒绝了本次请求），需要充值后才能继续，平台配置无需变动。',
}

export function presentTaskFailure(message, partialOutput = '', context = {}) {
  const msg = String(message || '')
  const partial = String(partialOutput || '')
  const all = `${msg}\n${partial}`
  const engine = detectEngine(all, context?.engine)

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

  // control_unreachable（2026-09-21）：控制面短断时拿不到租户凭据，grok 空手起来说
  // 「Not signed in… run grok login --device-code」——这句原文甩给用户就是误导（用户
  // 真会去登录）。真机：公司出口封 HK 356s，11:38:05 一条任务就是这个形态。
  // runner 现在起模型前先判凭据（H_CONTROL_UNREACHABLE），这里同时兜住原文形态。
  if (/H_CONTROL_UNREACHABLE|Not signed in\. To authenticate|grok login --device-code/i.test(all)) {
    return {
      kind: 'control_unreachable',
      body: '平台暂时没拿到你的模型凭据（控制面短暂不可达或凭据未同步），这次任务没有发出去、没有消耗。稍后直接重发即可；这不是你的登录问题，不需要执行任何登录命令。若持续超过 30 分钟，请在飞书发「配置」检查绑定或联系平台管理员。',
      includePartial: false,
    }
  }

  // 额度耗尽排在 401 之前：它是 403，两族不重叠，但同一条报错里可能先后出现
  // 两个数字，先判语义更强的那个。2026-08-12 杨平实例真实形态：
  // `403 personal-team-blocked:spending-limit`——当时没有这条分类，用户看到的是
  // 「会话仍在收尾」，既不知道真原因也不知道该干什么。
  // 订阅池耗尽（402）排在 API credits（403）之前：两族措辞不重叠，但先判
  // 语义更具体的那个。**别把 402 落进 generic** —— 那会把一整段原始 JSON
  // 甩给用户（2026-09-04 真机撞到过）。
  if (
    /usage balance exhausted|status 402|payment required/i.test(all)
  ) {
    return {
      kind: 'subscription_quota',
      body: SUBSCRIPTION_QUOTA_BODY[engine] || SUBSCRIPTION_QUOTA_BODY[''],
      includePartial: false,
    }
  }

  if (
    /personal-team-blocked|spending[-_\s]?limit|insufficient[_\s]?quota|quota[_\s]?exceeded|out of credits?|credit balance is too low/i.test(
      all,
    )
  ) {
    return {
      kind: 'provider_quota',
      body: QUOTA_BODY[engine] || QUOTA_BODY[''],
      includePartial: false,
    }
  }

  if (/provider\.auth_error|api key appears to be invalid|invalid api key|unauthorized \(401\)|\b401\b/i.test(all)) {
    return {
      kind: 'provider_auth',
      body: AUTH_BODY[engine] || AUTH_BODY[''],
      includePartial: false,
    }
  }

  if (/H_GROK_MODEL_CATALOG_UNAVAILABLE/.test(msg)) {
    const retries = Number(/\bretries=(\d+)\b/.exec(msg)?.[1] || 0)
    const attempt = retries === 1 ? '已尝试自动恢复一次，' : retries > 1 ? `已尝试自动恢复 ${retries} 次，` : ''
    return {
      kind: 'model_catalog_unavailable',
      body: `模型列表暂时加载失败，${attempt}未能启动你选择的模型。本轮未提交，平台没有切换模型或清空会话。请稍后重试。`,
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

  // egress_down（2026-09-11）：出口探针连续探不通，任务在派发前就被拦下。
  // 与下面的 network 的区别：network 是「跑了一段被掐断」，这里是「根本没发出去」——
  // 事故当天用户的真实体验是等 32 分钟（每轮空等 8 分 × 重试 4 轮）才收到报错，
  // 而那 32 分钟里一个 token 都没产生。拦在派发前就能把它压到秒级。
  if (/H_EGRESS_DOWN/.test(all)) {
    return {
      kind: 'egress_down',
      body: '平台到模型服务的网络线路当前不通，这次任务没有发出去（所以没有任何消耗）。平台已经在自动探测恢复，通常几分钟内自愈；线路一通就可以直接重发这条消息。',
      includePartial: false,
    }
  }

  // network（2026-09-04）：传输层被掐断，不是模型/会话/额度说不。
  // 排在 generic 之前——此前它落进兜底，于是用户收到的是**原始错误原文**：
  //   `grok exit 1: Memory flush started.\nMemory flush skipped: flush model
  //    call failed: request error: error sending r`（还被截在半句话上）
  // 8-30~9-03 三个租户 14 次零回复全长这样。共同特征是 input 32万~48万 token、
  // 单次 API 调用 273~320 秒，即**大上下文长请求断流**，重发通常就好。
  // ⚠️ `Memory flush started.` 是 grok 的噪声前缀不是根因，按子串匹配别锚行首。
  if (
    /reqwest error stream/i.test(all) ||
    /error sending request for url/i.test(all) ||
    /connection (reset|closed) before message completed/i.test(all)
  ) {
    return {
      kind: 'network',
      body: '这次和模型服务之间的连接中途断了，结果没能传回来。这类中断多半是暂时的，直接再发一次通常就好；如果任务很大（要读很多文档或表格），建议拆成两三步分开问。',
      // 断流前产出的中间内容留给用户——它常常已经跑了十几分钟、几十步。
      includePartial: true,
    }
  }

  return { kind: 'generic', body: msg, includePartial: true }
}
