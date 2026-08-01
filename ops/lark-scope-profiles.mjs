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

// 禁止域：租户 Bot 不该持有。前四个 owner 自己都是 0，是全选模板夹带进来的。
//
// 为什么单列而不是「不在标准包里就算越权」：租户 App 可能因为别的业务合理地
// 多出一些域，逐个报警会淹没真正的问题。这里只盯**性质上不该给 agent** 的：
// 这些 Bot 会把上下文送进外部引擎（Grok），人事与薪酬数据一旦进入就收不回来。
export const FORBIDDEN_DOMAINS = Object.freeze({
  corehr: '人事核心系统（含薪酬档案读写、调薪记录、离职信息）',
  payroll: '薪酬发放（含发薪明细、发薪活动归档）',
  hire: '招聘（候选人、面试评价）',
  security_and_compliance: '安全合规审计（可读取组织级审计日志）',
  mdm: '设备管理',
})

function loadBaseline() {
  const raw = fs.readFileSync(BASELINE_PATH, 'utf8')
  const doc = JSON.parse(raw)
  if (!Array.isArray(doc.standardScopes) || doc.standardScopes.length === 0) {
    throw new Error(`标准包基线为空或格式不对：${BASELINE_PATH}`)
  }
  return doc
}

export const PROFILES = Object.freeze({
  // 全部标准域给全 —— 新用户开通的默认目标
  'tenant-standard': {
    label: '租户标准包（办公协作全域）',
    describe: () => '公司内部同事之间拉齐的办公能力：im / calendar / contact / mail / vc / 文档 / 表格 / 任务 等',
    resolve: (b) => b.standardScopes,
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
