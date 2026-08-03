/**
 * 权限对账卡（卡片 JSON 2.0，2026-08-01）。
 *
 * 解决的认知问题：用户在开发者后台勾了权限，就以为 Bot 能用了。**不是**——
 * user token 是授权那一刻的快照，后台之后新开的权限不会自动进去。这个差异
 * 今天在真机上反复解释了三轮（产品专家 512/171、测试 bot 240/148），
 * 用一张表比任何文字都清楚。
 *
 * ⚠️ 卡片 2.0 的三条硬约束（都真机踩过，改这个文件前先看）：
 *   1. 表格不可内嵌在任何组件内，**只能放 body.elements 根层**；表格内也不能嵌组件
 *   2. 列 `width` 取值 `[80px,600px]` 或 `[1%,100%]` 或 auto——**低于 80px 直接报错**
 *   3. `padding` 多值必须**写满四个**（"4px 8px" 会被拒），单值可以
 * 报错里的 `column idx` 会偏一位，别照着索引盲改。
 *
 * 客户端要求 7.20+（公司内实测 7.73.9，全员已过）。
 */

import { domainLabel } from './lark-scope-guidance.mjs'

/** 说明列窄，文案必须短——放不下会被省略成「...」，而手机上没有悬浮查看。 */
const STAGE_NOTES = {
  required: '平台基线，已排人事薪酬',
  app: '后台已勾选',
  token: '← Bot 实际能力',
  reauth: '点授权卡即可拿到',
  missing: '去后台勾选+审批',
}

function summarizeDomains(missingInApp = [], max = 8) {
  const byDomain = new Map()
  for (const s of missingInApp) {
    const d = String(s).split(':')[0]
    byDomain.set(d, (byDomain.get(d) || 0) + 1)
  }
  const sorted = [...byDomain.entries()].sort((a, b) => b[1] - a[1])
  return {
    total: byDomain.size,
    text: sorted.slice(0, max).map(([d, n]) => `${domainLabel(d)}(${n})`).join('、'),
  }
}

/**
 * @param {{
 *   uid?: string, appId?: string, requiredCount: number,
 *   appScopeCount: number, tokenScopeCount: number,
 *   missingInApp?: string[], grantableByReauth?: string[],
 *   forbidden?: Array<{domain:string,count:number,why?:string}>,
 *   consoleUrl?: string|null, title?: string,
 * }} o
 */
export function buildScopeTableCard({
  requiredCount,
  appScopeCount,
  tokenScopeCount,
  missingInApp = [],
  grantableByReauth = [],
  forbidden = [],
  consoleUrl = null,
  title = '🔐 权限对账',
} = {}) {
  const missingCount = missingInApp.length
  const reauthCount = grantableByReauth.length
  const dom = summarizeDomains(missingInApp)

  const elements = [
    {
      tag: 'markdown',
      content:
        '**后台开了 ≠ Bot 能用。** token 才是实际能力——它是授权那一刻的快照，你之后在后台新开的权限不会自动进去。',
    },
    {
      tag: 'table',
      page_size: 10,
      row_height: 'low',
      header_style: {
        text_align: 'left',
        text_size: 'normal',
        background_style: 'grey',
        text_color: 'grey',
        bold: true,
        lines: 1,
      },
      columns: [
        { name: 'stage', display_name: '档位', data_type: 'text', width: 'auto', horizontal_align: 'left' },
        // 80px 是文档下限，再窄会被拒
        { name: 'count', display_name: '数量', data_type: 'number', width: '80px' },
        { name: 'note', display_name: '说明', data_type: 'text', width: 'auto', horizontal_align: 'left' },
      ],
      rows: [
        { stage: '标准包要求', count: requiredCount, note: STAGE_NOTES.required },
        { stage: '应用侧已开', count: appScopeCount, note: STAGE_NOTES.app },
        { stage: 'token 已拿到', count: tokenScopeCount, note: STAGE_NOTES.token },
        { stage: '待重新授权', count: reauthCount, note: STAGE_NOTES.reauth },
        { stage: '仍需后台开通', count: missingCount, note: STAGE_NOTES.missing },
      ],
    },
  ]

  // 越权域是隐私红线（corehr 人事 / payroll 薪酬 / acs 门禁 …），
  // 必须排在缺口明细**前面**且不折叠——缺权限只是不好用，多权限是风险。
  if (forbidden.length) {
    const detail = forbidden.map((f) => `${domainLabel(f.domain)}(${f.count})`).join('、')
    elements.push({
      tag: 'markdown',
      content:
        `⚠️ **持有 ${forbidden.length} 个不该有的权限域**：${detail}。\n` +
        '这些是人事、薪酬、考勤、门禁类权限，标准包特意排除了它们。' +
        '多半是当初在后台用了「全选」——请去权限页取消勾选。',
    })
  }

  if (missingCount) {
    elements.push({
      tag: 'collapsible_panel',
      expanded: false,
      background_color: 'grey-50',
      header: {
        title: { tag: 'markdown', content: `**展开看还缺哪些域（${dom.total} 个）**` },
        vertical_align: 'center',
        // 多值必须四个
        padding: '4px 8px 4px 8px',
        icon: { tag: 'standard_icon', token: 'down-small-ccm_outlined', size: '16px 16px' },
        icon_position: 'right',
        icon_expanded_angle: -180,
      },
      border: { color: 'grey', corner_radius: '5px' },
      padding: '8px',
      elements: [
        {
          tag: 'markdown',
          content:
            `${dom.text} 等 ${dom.total} 个域，共 ${missingCount} 项。\n\n` +
            '需要哪个域的能力，就开哪个域——**不用一次全开**，我每次会按你当下的任务算出精确清单。',
        },
      ],
    })
  }

  elements.push({ tag: 'hr' })

  const next = []
  if (reauthCount) next.push(`**点下方按钮重新授权**可拿到 ${reauthCount} 项（应用侧已经有了，token 还没更新）`)
  if (missingCount) next.push(consoleUrl ? `缺的去[权限页](${consoleUrl})开通` : '缺的要去开发者后台开通')
  if (forbidden.length) next.push('**去权限页取消**上面那些不该有的域')
  elements.push({
    tag: 'markdown',
    content: next.length
      ? `下一步：${next.join('；')}。`
      : '✅ 权限齐备，没有多余的域。',
  })

  // P2b 自助重授权入口（契约 2026-08-03.5）：待重新授权 >0 才出现。
  // 飞书设备流有 scope 数量上限（2026-08-03 实测 250 过 / 350 拒），
  // 超过单批上限时 bridge 会把授权拆成多张卡链式发（见 lark_reauth 分发分支），
  // 按钮文案先把"可能要点多张"说清，免得用户点完第一张以为完事。
  // ⚠️ 2.0 硬约束第 4 条（2026-08-03 真机 400 踩实）：`tag:'action'` 交互模块
  // 已在 2.0 废弃且属性校验从"忽略"改"报错"——按钮**直接放 body.elements**，
  // 官方文档 card-json-v2-breaking-changes 明文「2.0 结构不再支持交互模块」。
  const chunks = Math.max(1, Math.ceil(reauthCount / 200))
  if (reauthCount) {
    elements.push({
      tag: 'button',
      text: {
        tag: 'plain_text',
        content: chunks > 1 ? `🔁 重新授权（分 ${chunks} 批补齐）` : `🔁 重新授权 · 补齐 ${reauthCount} 项`,
      },
      type: 'primary',
      behaviors: [{ type: 'callback', value: { cmd: 'lark_reauth' } }],
    })
  }

  return {
    schema: '2.0',
    // 带回调按钮的卡片必须禁转发：转发后按钮会被别人点到（授权是本人动作）
    config: { update_multi: true, wide_screen_mode: true, ...(reauthCount ? { enable_forward: false } : {}) },
    header: {
      title: { tag: 'plain_text', content: title },
      template: forbidden.length ? 'orange' : 'blue',
    },
    body: { elements },
  }
}
