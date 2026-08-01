// 租户飞书权限「标准包」定义。
//
// 为什么需要它（2026-08-01 实测背景）：
// 全量导出 owner 与 10 个租户的应用侧 scope 后，分布是这样的——
//   owner 334；租户 2 / 97 / 146 / 156 / 168 / 170 / 198 / 481 / 588 / 588。
// 不是「租户比 owner 少」，而是**根本没有标准**：有人开通时全勾（两个 588 的
// 超出项完全一致，是同一份全选模板），有人手挑十几个，还有人只剩 2 个。
// 后果是能力随机缺失且不可预期——某租户 Bot 约日程连续失败，根因就是应用侧
// 压根没配 calendar，而用户反复点授权卡永远不会好。
//
// ⚠️ 关键约束：**权限无法通过 API 申请**（lark-cli 全命令树无 apply/grant；
// 它调的 application v6 端点是 GET；飞书官方要求开发者后台勾选 + 管理员审批）。
// 所以这份定义的作用是「让缺口在开通时就被发现」，不是「自动修复」。
//
// 川哥 2026-08-01 拍板：contact / mail / vc 三类都给——公司内部同事，
// 先把权限范围拉齐。因此标准包按**域给全**，不逐个 scope 抠。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BASELINE_PATH = process.env.H_SCOPE_BASELINE || path.join(HERE, 'data', 'lark-scope-baseline.json')

// 禁止域：租户 Bot 不该持有（川哥 2026-08-01 逐条审定，对着飞书全量 62 个域过的）。
//
// 为什么单列而不是「不在基线里就算越权」：租户 App 可能因为别的业务合理地
// 多出一些域，逐个报警会淹没真正的问题。这里只盯**性质上不该给 agent** 的：
// 这些 Bot 会把对话上下文送进外部引擎（Grok），进去就收不回来。
//
// ⚠️ 曾经在这份清单里、后被川哥否决并给出业务理由的（**不要再加回来**）：
//   hire 招聘 / performance 绩效 / okr 目标 —— H 平台要协助招聘与绩效评价、目标制定
//   admin 管理后台 / trust_party 关联组织 —— 保留
// 它们属人事域但**权限给了不等于使用边界也开了**：用于本人的招聘与绩效协作没问题，
// 代人查看他人绩效仍受隐私墙约束，那是行为规则要管的事，不在这里解决。
export const FORBIDDEN_DOMAINS = Object.freeze({
  corehr: '人事核心（薪酬档案读写、调薪记录、离职信息、员工全量档案）',
  payroll: '薪酬发放（发薪明细、成本分摊）',
  security_and_compliance: '安全合规审计（组织级审计日志）',
  mdm: '设备管理（企业设备、法人银行账户）',
  attendance: '考勤（含加班审批写入）',
  attendance_machine: '考勤机（打卡记录写入）',
  acs: '门禁系统（出入记录，且可写）',
  passport: '登录凭据（含 password:full 密码全权限）',
  ehr: '人力资源（员工档案与附件）',
  financial_access_platform: '财务数据（可写）',
  verification: '企业认证信息',
})

function loadBaseline() {
  const raw = fs.readFileSync(BASELINE_PATH, 'utf8')
  const doc = JSON.parse(raw)
  if (!Array.isArray(doc.scopes) || doc.scopes.length === 0) {
    throw new Error(`标准包基线为空或格式不对：${BASELINE_PATH}`)
  }
  return doc
}

export const PROFILES = Object.freeze({
  // 对齐 owner 实测 —— 新用户开通的默认目标
  //
  // 2026-08-01 起口径改为「与 owner 完全一致」，不再自己划标准域/按需域两档：
  // owner 那 512 项本身就是川哥对着飞书全量 62 个域逐条审定过的结果，
  // 平台再切一刀只会引入第二套标准，而目标恰恰是**能力对等**。
  'tenant-standard': {
    label: '租户标准包（对齐 owner 实测 512 项）',
    describe: () => '与 owner Bot 完全一致的能力集：im / calendar / contact / mail / vc / 文档 / 表格 / 任务 / 招聘 / 绩效 等 43 个域',
    resolve: (b) => b.scopes,
  },
  // 只保「约日程」这条链路 —— 排查单一故障时用，输出更聚焦
  'calendar-min': {
    label: '约日程最小集',
    describe: () => '仅建改查日程所需，用于快速定位约日程失败',
    resolve: () => [
      'calendar:calendar.event:create',
      'calendar:calendar.event:update',
      'calendar:calendar.event:read',
    ],
  },
  // 订会议室：在 calendar-min 之上还需要能查会议室与预定
  'meeting-room': {
    label: '订会议室链路',
    describe: () => '在约日程之上增加会议室查询与预定能力',
    resolve: () => [
      'calendar:calendar.event:create',
      'calendar:calendar.event:update',
      'calendar:calendar.event:read',
      'calendar:room:readonly',
      'vc:room:readonly',
      'vc:reserve:readonly',
    ],
  },
})

export function listProfiles() {
  return Object.entries(PROFILES).map(([name, p]) => ({ name, label: p.label }))
}

/** 解析 profile 名为具体 scope 列表。未知名字直接抛错，不静默退默认。 */
export function resolveProfile(name, baseline = loadBaseline()) {
  const p = PROFILES[name]
  if (!p) throw new Error(`未知 profile：${name}（可用：${Object.keys(PROFILES).join(' / ')}）`)
  const scopes = p.resolve(baseline)
  if (!Array.isArray(scopes) || scopes.length === 0) throw new Error(`profile ${name} 解析出空清单`)
  return scopes
}

/**
 * 检出租户持有的禁止域 scope。
 * 纯函数，便于测试；返回按域聚合，避免把几十条 scope 名平铺到告警里。
 */
export function detectForbidden(scopes = []) {
  const hits = new Map()
  for (const s of scopes) {
    const dom = String(s).split(':')[0]
    if (!(dom in FORBIDDEN_DOMAINS)) continue
    if (!hits.has(dom)) hits.set(dom, [])
    hits.get(dom).push(s)
  }
  return [...hits.entries()]
    .map(([domain, list]) => ({
      domain,
      why: FORBIDDEN_DOMAINS[domain],
      count: list.length,
      samples: list.slice().sort().slice(0, 3),
    }))
    .sort((a, b) => b.count - a.count)
}

/** 按域汇总缺口：巡检输出「缺 calendar 域 14 个」比平铺 14 行 scope 名可读得多。 */
export function summarizeByDomain(scopes = []) {
  const c = new Map()
  for (const s of scopes) {
    const dom = String(s).split(':')[0]
    c.set(dom, (c.get(dom) || 0) + 1)
  }
  return [...c.entries()].map(([domain, count]) => ({ domain, count })).sort((a, b) => b.count - a.count)
}

export { loadBaseline, BASELINE_PATH }
