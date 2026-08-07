// 带参数的公告文案模板（P1 第二步，2026-08-07）。
//
// H-0029 立的规矩是「文案随代码提交，机器绝不自己生成文案」。事故通报要写清
// 「断了多久」，新手引导要写清「第几步」——都需要参数。难点不在渲染，在于
// **不能因为要参数就退回自由文本**：一旦允许调用方塞任意字符串，一条异常消息、
// 一段用户输入就可能被拼进推给全平台的卡片里，而这条路径是「平台主动推送」，
// 用户没有任何办法拒收。
//
// 所以本模块的核心约束只有一条：**参数是受限类型，不是字符串。**
// 只支持 enum / timestamp / duration / integer 四种，全部由本模块自己格式化，
// 调用方给的是「哪个枚举值、哪个时刻、多少毫秒、第几个」，不是「显示什么字」。
// 想加自由文本参数——先想清楚它的值可能来自哪里，多半不该加。
//
// 另外三道：
//   ①模板文件名与 templateId 必须一致（同清单的防「复制改名忘改内容」）
//   ②slot 与 params 双向匹配，缺一即抛（防「加了变量忘声明」渲染出字面量）
//   ③渲染后再验一次不含 {{（防占位符推给用户）
//
// 模板只管文案。announcementId（幂等身份）与 audience（受众）由触发器给——
// 前者必须由事件身份推出才能保证重跑不重发，后者是「发给谁」的判断，
// 两者都不该固化在文案文件里。

import { ID_RE, FORBIDDEN_URL_SHAPES } from './release-manifest.mjs'

const SLOT_RE = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g
const PARAM_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/
const TEXT_FIELDS = ['title', 'purpose', 'expectedEffect', 'actionText']
const PARAM_TYPES = new Set(['enum', 'timestamp', 'duration', 'integer'])
const TZ = 'Asia/Shanghai'
const TZ_LABEL = '北京时间'

function text(value) {
  return String(value ?? '').trim()
}

function slotsIn(value) {
  const found = new Set()
  for (const m of String(value ?? '').matchAll(SLOT_RE)) found.add(m[1])
  return found
}

export function validateTemplate(raw, expectedTemplateId) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('template must be a JSON object')
  }
  const templateId = text(raw.templateId)
  if (!ID_RE.test(templateId)) throw new Error(`template.templateId is invalid: ${templateId.slice(0, 40)}`)
  if (expectedTemplateId !== undefined && templateId !== String(expectedTemplateId)) {
    throw new Error(`template.templateId ${templateId} does not match file name ${expectedTemplateId}`)
  }

  // 身份与受众是触发器的事。允许模板自带，就等于把「发给谁」冻进文案文件，
  // 而事故通报的受众必须由中断当时的实际情况算出来。
  for (const forbidden of ['audience', 'announcementId']) {
    if (forbidden in raw) {
      throw new Error(`template must not declare ${forbidden} — it belongs to the trigger, not the copy`)
    }
  }

  for (const key of ['title', 'purpose', 'expectedEffect']) {
    if (!text(raw[key])) throw new Error(`template.${key} is required`)
  }

  const url = text(raw.actionUrl)
  if (url) {
    for (const shape of FORBIDDEN_URL_SHAPES) {
      if (url.includes(shape)) {
        throw new Error(`template.actionUrl contains "${shape}" — this shape must never be committed`)
      }
    }
    // URL 里带 slot = 让运行时数据决定用户点到哪去，不给这条路
    if (slotsIn(url).size) throw new Error('template.actionUrl must not contain slots')
  }

  const params = raw.params
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error('template.params must be an object (use {} when the copy has no slots)')
  }

  const declared = new Set()
  for (const [name, spec] of Object.entries(params)) {
    if (!PARAM_NAME_RE.test(name)) throw new Error(`template.params has invalid name: ${name.slice(0, 40)}`)
    const type = text(spec?.type)
    if (!PARAM_TYPES.has(type)) {
      throw new Error(
        `template.params.${name}.type must be one of ${[...PARAM_TYPES].join('/')} — ` +
        'free-form text parameters are not allowed (runtime data must never become pushed copy)',
      )
    }
    if (type === 'enum') {
      const values = Array.isArray(spec.values) ? spec.values.map(text).filter(Boolean) : []
      if (!values.length) throw new Error(`template.params.${name}.values is required for enum`)
    }
    if (type === 'integer') {
      for (const bound of ['min', 'max']) {
        if (spec[bound] !== undefined && !Number.isInteger(spec[bound])) {
          throw new Error(`template.params.${name}.${bound} must be an integer`)
        }
      }
    }
    declared.add(name)
  }

  const used = new Set()
  for (const field of TEXT_FIELDS) {
    for (const name of slotsIn(raw[field])) used.add(name)
  }
  for (const name of used) {
    if (!declared.has(name)) throw new Error(`template uses {{${name}}} but params.${name} is not declared`)
  }
  for (const name of declared) {
    if (!used.has(name)) throw new Error(`template declares params.${name} but no field uses {{${name}}}`)
  }

  return Object.freeze({
    templateId,
    title: text(raw.title),
    purpose: text(raw.purpose),
    expectedEffect: text(raw.expectedEffect),
    actionText: text(raw.actionText),
    actionUrl: url,
    params: Object.freeze({ ...params }),
  })
}

function renderTimestamp(name, value) {
  const ms = typeof value === 'number' ? value : Date.parse(String(value))
  if (!Number.isFinite(ms)) throw new Error(`param ${name}: not a valid timestamp`)
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(ms))
  // Intl 给的是 2026/08/07 09:45；统一成横杠，并显式标时区——
  // 跨机跨时区读同一张卡时，不标时区的时刻是会被读错的
  return `${parts.replace(/\//g, '-')}（${TZ_LABEL}）`
}

function renderDuration(name, value) {
  const ms = typeof value === 'number' ? value : NaN
  if (!Number.isFinite(ms) || ms < 0) throw new Error(`param ${name}: duration must be a non-negative number of ms`)
  const total = Math.round(ms / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const out = []
  if (h) out.push(`${h} 小时`)
  if (m) out.push(`${m} 分`)
  if (s) out.push(`${s} 秒`)
  return out.length ? out.join(' ') : '0 秒'
}

function renderParam(name, spec, value) {
  if (value === undefined || value === null) throw new Error(`param ${name} is required`)
  switch (spec.type) {
    case 'enum': {
      const values = spec.values.map(text)
      const picked = text(value)
      if (!values.includes(picked)) {
        throw new Error(`param ${name}: ${picked.slice(0, 40)} is not one of the declared values`)
      }
      return picked
    }
    case 'timestamp':
      return renderTimestamp(name, value)
    case 'duration':
      return renderDuration(name, value)
    case 'integer': {
      if (!Number.isInteger(value)) throw new Error(`param ${name}: must be an integer`)
      if (spec.min !== undefined && value < spec.min) throw new Error(`param ${name}: below min ${spec.min}`)
      if (spec.max !== undefined && value > spec.max) throw new Error(`param ${name}: above max ${spec.max}`)
      return String(value)
    }
    default:
      throw new Error(`param ${name}: unsupported type`)
  }
}

export function renderTemplate(template, params = {}, { announcementId, audience } = {}) {
  const given = Object.keys(params || {})
  const declared = Object.keys(template.params)
  for (const name of given) {
    if (!declared.includes(name)) {
      throw new Error(`param ${name} is not declared by template ${template.templateId}`)
    }
  }

  const rendered = {}
  for (const name of declared) rendered[name] = renderParam(name, template.params[name], params?.[name])

  const fill = (value) => String(value ?? '').replace(SLOT_RE, (_m, name) => rendered[name])
  const payload = {
    title: fill(template.title),
    purpose: fill(template.purpose),
    expectedEffect: fill(template.expectedEffect),
  }
  if (template.actionUrl) {
    payload.actionUrl = template.actionUrl
    if (template.actionText) payload.actionText = fill(template.actionText)
  }

  // 渲染后再验一次：上面每一步都可能因为将来改动而漏掉某个 slot，
  // 而漏掉的后果是把 {{foo}} 原样推给用户——宁可这里红，也不要那样发出去。
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value === 'string' && value.includes('{{')) {
      throw new Error(`rendered ${key} still contains an unfilled slot`)
    }
  }

  if (announcementId !== undefined) {
    const id = text(announcementId)
    if (!ID_RE.test(id)) throw new Error(`announcementId is invalid: ${id.slice(0, 40)}`)
    payload.announcementId = id
  }
  if (audience !== undefined) payload.audience = audience
  return payload
}
