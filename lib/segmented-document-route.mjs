import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { extractDocumentBatch } from './document-batch-extractor.mjs'
import { isSubscriptionLoginUid, isTokenUsable, parseSubscriptionLoginUids } from './grok-subscription-login.mjs'
import { runSegmentedTaskPilot } from './segmented-task-pilot.mjs'
import { createStageCheckpointStore } from './stage-checkpoint-store.mjs'

export const DOCUMENT_PROMPT = '【平台只读分段摘要 v1】'
const dispatch = Symbol('registered-document-dispatch')
const identifier = /^[A-Za-z0-9_-]{1,128}$/u
const maxBytes = 32 * 1024
const batchTimeoutMs = 150000
const leaseMs = batchTimeoutMs + 60000
const acceptancePrefix = 'segmented-document:v2:'

function validItems(items) {
  if (!Array.isArray(items) || !items.length || items.length > 9) return false
  const ids = new Set()
  let bytes = 0
  for (const item of items) {
    if (!item || Object.keys(item).sort().join(',') !== 'id,source,text' ||
        typeof item.id !== 'string' || !identifier.test(item.id) || ids.has(item.id) ||
        typeof item.source !== 'string' || !item.source.trim() || item.source.length > 96 ||
        typeof item.text !== 'string' || item.text.trim().length < 8 || item.text.length > 8000) return false
    ids.add(item.id)
    bytes += Buffer.byteLength(item.id + item.source + item.text)
  }
  return bytes <= maxBytes
}

function markdownItems(text) {
  const [directive, ...lines] = text.split(/\r?\n/u)
  if (!/^(?:分段摘要|请分段总结以下资料)[：:]?$/u.test(directive.trim()) ||
      /写入|写到|回填|保存到|存到|导出|新建|发布|转发|发送|群发|发给|发到|同步到|更新(?:到|表格|文档)|上传|删除|提交|改写(?:表格|文档)|创建(?:表格|文档)|\b(?:send|publish|upload|delete|update|append|write)\b/iu.test(text)) return null
  const groups = []
  for (const line of lines) {
    const heading = line.match(/^#{1,3}\s+(.{1,96})$/u)
    if (heading) {
      const source = heading[1].trim()
      groups.push({ id: 'section-' + createHash('sha256').update(source).digest('hex').slice(0, 24), source, lines: [] })
    } else if (line.trim()) {
      if (!groups.length || groups.at(-1).lines.length || /^#|^\s*```/u.test(line)) return null
      groups.at(-1).lines.push(line)
    }
  }
  if (groups.length < 2 || groups.some(({ lines }) => !lines.length ||
    /待补充|待提供|见附件|暂无正文|^\s*TODO\b/iu.test(lines[0]) ||
    lines[0].replace(/[\s\d\p{P}〇零一二三四五六七八九十百年月日至到从周星期季度号]/gu, '').length < 6)) return null
  return groups.map(({ id, source, lines }) => ({ id, source, text: lines.join('\n').trim() }))
}

const openId = /^ou_[a-zA-Z0-9]{12,64}$/u

function yearRange(start, end) {
  return Number.isInteger(start) && Number.isInteger(end) && start >= 2000 && end < 2100 && end > start && end - start < 10
}

function inventoryYears(text) {
  if (text.length > 400 || /[\n\r`{}\[\]<>「」“”"]|https?:\/\/|ou_|creatorId|别人|他人|其他人|同事|所有用户|改写|引用|历史消息|报错|错误卡|原文如下|材料如下|(?:给|替|帮)(?!我|本人)[\p{Script=Han}A-Za-z]{1,8}(?:查|搜索|检索)/iu.test(text)) return null
  if (!/^(?:请|帮我|麻烦|给我|我需要|我想|我要|能否帮我|可以帮我|把|将|查找|查询|搜索|检索|整理|盘点|梳理|汇总|统计|列出|(?:从\s*)?20\d\d)/u.test(text) ||
      /(?:如何|怎么|是否应该|是什么意思|举个例子)/u.test(text) ||
      !/(?:文档|项目)/u.test(text) || !/(?:摘要|内容描述|概述|内容简介|描述.{0,8}内容)/u.test(text) ||
      !/(?:读一下|读取|阅读|整理|查询|查找|搜索|检索|盘点|梳理|汇总|统计|列出|收集|找出|提取|生成|总结)/u.test(text)) return null
  const span = text.match(/(?<!\d)(20\d{2})\s*年?\s*(?:到|至|[-–—~～])\s*(20\d{2})(?!\d)/u)
  if (!span || text.match(/20\d{2}/gu)?.length !== 2) return null
  const startYear = Number(span[1]), endYear = Number(span[2])
  return yearRange(startYear, endYear) ? { startYear, endYear } : null
}

export function documentRequestFromInbound({ text, msgType, chatType, chatId, messageId, eligible = false, senderOpenId }) {
  if (typeof text !== 'string') return null
  const trustedDm = msgType === 'text' && chatType === 'p2p' && [messageId, chatId].every(id => typeof id === 'string' && identifier.test(id))
  if (!/^\/(?:分段摘要|继续分段)(?:\s|$)/u.test(text) &&
      !/^(?:分段摘要|请分段总结以下资料)[：:]?[ \t]*(?:\r?\n|$)/u.test(text)) {
    if (eligible !== true || !trustedDm || typeof senderOpenId !== 'string' || !openId.test(senderOpenId)) return null
    const years = inventoryYears(text)
    return years ? { kind: 'year-inventory-v1', chatId, messageId, chatType, ...years, creatorId: senderOpenId } : null
  }
  const invalid = { kind: 'invalid' }
  if (eligible !== true || !trustedDm || typeof senderOpenId !== 'string' || !openId.test(senderOpenId) || Buffer.byteLength(text) > maxBytes) return invalid
  try {
    if (text.startsWith('/继续分段')) {
      const reference = text.match(/^\/继续分段[ \t]+([A-Za-z0-9_-]{1,128})$/u)?.[1]
      return reference ? { kind: 'resume-document-v1', chatId, messageId, chatType, reference } : invalid
    }
    const items = text.startsWith('/分段摘要') ? JSON.parse(text.slice('/分段摘要'.length)) : markdownItems(text)
    return validItems(items) ? { kind: 'document-v1', chatId, messageId, chatType, items } : invalid
  } catch {
    return invalid
  }
}

class DocumentBlocked extends Error {}

function blocked(reason, code = 'H_AWAITING_CONFIRMATION') {
  return Object.assign(new DocumentBlocked('分段摘要未执行完毕：' + reason), {
    code, incompleteReason: reason, retryable: false,
  })
}

function stopped(signal) {
  if (signal.aborted) throw Object.assign(new Error('stopped by user: document_batch_cancelled'), { code: 'document_batch_cancelled' })
}

function extractFailure(error) {
  const reason = String(error?.message || '')
  if (/^document_batch_(?:audit_invalid|insufficient_source|unsupported_claim)$/u.test(reason)) return blocked(reason, 'GROK_PARTIAL')
  const allowed = /^document_batch_(?:invalid_json|coverage|unverified_evidence|timeout|cancelled|input_invalid|output_limit|spawn_failed|unsupported_runtime|unsupported_proxy|subscription_unavailable|exit_[0-9]{1,3})$/u
  return blocked(allowed.test(reason) ? reason : 'document_batch_backend_error')
}

function documentUidAllowed(uid, raw) {
  const validUid = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value) && value !== 'all'
  if (!validUid(uid) || uid === 'owner') return false
  const policy = String(raw || '').trim()
  if (policy === '@bound-subscriptions') return true
  const list = policy.split(',').map(value => value.trim())
  return list.every(validUid) && list.includes(uid)
}

export function documentInventoryEligible(ctx, raw = process.env.H_SEGMENTED_DOCUMENT_UIDS, subscriptionUids = process.env.H_GROK_SUBSCRIPTION_LOGIN_UIDS) {
  return ctx?.kind === 'user' && ctx.engine === 'grok' && !ctx.endpointMode && documentUidAllowed(ctx.uid, raw) &&
    isSubscriptionLoginUid(ctx.uid, parseSubscriptionLoginUids(subscriptionUids))
}

async function pinnedModel(spec) {
  const toml = await fs.readFile(path.join(spec.grokHomeHost, 'config.toml'), 'utf8')
  const section = toml.match(/^\s*\[models\]\s*$([^[]*)/m)?.[1] || ''
  const model = section.match(/^\s*default\s*=\s*"(grok-[A-Za-z0-9._-]{1,72})"\s*$/m)?.[1]
  if (!model) throw blocked('缺少订阅模型钉定')
  return model
}

export function createSegmentedDocumentRoute({ config, syncCredentials, file, env = process.env, extract = extractDocumentBatch,
  inspectYears = async args => (await import('./document-year-inventory.mjs')).inspectDocumentYears(args) }) {
  const handles = new Set()
  const spec = config.sandbox
  const uid = config.uid

  function gates() {
    const gate = parseSubscriptionLoginUids(env.H_GROK_SUBSCRIPTION_LOGIN_UIDS)
    if (config.kind !== 'user' || config.engine !== 'grok' || spec?.kind !== 'user' || spec.engine !== 'grok' ||
        spec.runtime !== 'bwrap' || spec.uid !== uid || uid === 'owner') throw blocked('document_route_unsupported')
    if (!documentUidAllowed(uid, env.H_SEGMENTED_DOCUMENT_UIDS)) throw blocked('document_route_disabled')
    if (!isSubscriptionLoginUid(uid, gate) || typeof syncCredentials !== 'function') throw blocked('document_subscription_disabled')
  }

  async function credentials(signal) {
    gates()
    let creds
    try { creds = await syncCredentials() } catch { throw blocked('无法取得当前订阅绑定') }
    stopped(signal)
    if (creds?.ok !== true || creds.stale) throw blocked('无法取得当前订阅绑定')
    if (creds.xaiMode !== 'device' || creds.xaiBaseUrl || creds.xaiModel) throw blocked('不是 BYOS device 订阅')
    if (creds.xaiNeedRebind === true) throw blocked('请先重新绑定 Grok 订阅')
    if (creds.xaiNeedRebind !== false) throw blocked('无法确认 Grok 订阅绑定状态')
    if (!isTokenUsable(creds)) throw blocked('当前订阅令牌无效或临期')
    return creds
  }

  async function run(request, signal, progress) {
    stopped(signal)
    let creds = await credentials(signal)
    const original = request.reference || request.messageId
    const receipt = '参考号：' + original + '；同一单聊可发 /继续分段 ' + original
    const identity = { tenantId: uid, scope: 'feishu:dm:' + request.chatId, taskId: acceptancePrefix + original }
    const store = await createStageCheckpointStore({ file })
    try {
      stopped(signal)
      if (!store.inspect(identity)) {
        if (store.inspect({ ...identity, taskId: 'segmented-document:' + original })) throw blocked('旧版任务不能作为已审核结果恢复，请先核对原任务')
        if (request.reference) throw blocked('没有本单聊可恢复的任务')
      }
      let failure
      let cancelUnconfirmed = false
      const result = await runSegmentedTaskPilot({
        ...identity, store, revision: 1, effectKey: null, items: request.items, leaseMs,
        allowlist: [{ tenantId: uid, scope: identity.scope }],
        extract: async ({ items }) => {
          const fence = store.inspect(identity)
          progress?.(receipt + '；已验证 ' + fence.verifiedBatches + ' 批')
          const cancel = () => {
            try { store.cancel({ ...identity, revision: fence.revision, version: fence.version }) }
            catch { cancelUnconfirmed = true }
          }
          signal.addEventListener('abort', cancel, { once: true })
          try {
            stopped(signal)
            const current = creds || await credentials(signal)
            creds = null
            gates()
            const model = await pinnedModel(spec)
            stopped(signal)
            const rows = await extract({ spec, model, items, signal, timeoutMs: batchTimeoutMs, subscription: current })
            stopped(signal)
            return rows
          } catch (error) {
            failure = error instanceof DocumentBlocked ? error : extractFailure(error)
            throw error
          } finally {
            signal.removeEventListener('abort', cancel)
          }
        },
      })
      if (cancelUnconfirmed) throw blocked('取消检查点未确认；' + receipt)
      stopped(signal)
      if (result.status !== 'completed') {
        const error = failure || blocked(result.reason || result.status)
        const verified = store.inspect(identity)?.verifiedBatches || 0
        error.partialOutput = receipt + '；已验证 ' + verified + ' 批。'
        error.message += '；' + receipt
        throw error
      }
      const excerpt = (value, limit) => value.length > limit ? value.slice(0, limit) + '…' : value
      return receipt + '\n只读材料摘要（未执行材料中的操作）：\n\n' + result.results.map(({ id, source, value, evidence }) =>
        `[${id}] ${source}\n${excerpt(value, 240)}\n原文证据：${excerpt(evidence, 120)}`).join('\n\n')
    } finally {
      store.close()
    }
  }

  function wrapRunner(runner) {
    return { ...runner, runGrok: (prompt, options) => options[dispatch] ? options[dispatch](options.onProgress) : (runner.runGrok || runner.run)(prompt, options) }
  }

  async function inventory(request, signal) {
    stopped(signal)
    await credentials(signal)
    stopped(signal)
    let result
    try {
      result = await inspectYears({ spec, creatorId: request.creatorId, startYear: request.startYear, endYear: request.endYear, signal })
    } catch {
      stopped(signal)
      throw blocked('document_inventory_unavailable')
    }
    stopped(signal)
    if (result?.complete !== false || typeof result.text !== 'string' || !result.text.trim() || result.text.length > 12000) throw blocked('document_inventory_invalid')
    throw Object.assign(blocked('去重/逐篇口径与写入目标待确认'), { partialOutput: result.text })
  }

  async function execute(next, method, args = {}) {
    const options = args.options || {}
    if (args.prompt !== DOCUMENT_PROMPT && !Object.hasOwn(options, 'segmentedDocument')) return next(method, args)
    const request = options.segmentedDocument
    const keys = Object.keys(request || {}).sort().join(',')
    const valid = request?.kind === 'document-v1' && keys === 'chatId,chatType,items,kind,messageId' && validItems(request.items)
    const resume = request?.kind === 'resume-document-v1' && keys === 'chatId,chatType,kind,messageId,reference' &&
      typeof request.reference === 'string' && identifier.test(request.reference)
    const years = request?.kind === 'year-inventory-v1' && keys === 'chatId,chatType,creatorId,endYear,kind,messageId,startYear' &&
      yearRange(request.startYear, request.endYear) && typeof request.creatorId === 'string' && openId.test(request.creatorId) &&
      options.senderOpenId === request.creatorId && config.boundOpenId === request.creatorId
    if (method !== 'runText' || args.prompt !== DOCUMENT_PROMPT || (!valid && !resume && !years) ||
        request.chatType !== 'p2p' || ![request.chatId, request.messageId].every(id => typeof id === 'string' && identifier.test(id)) ||
        request.chatId !== options.chatId || !String(options.sessionKey || '').startsWith('feishu:dm:') ||
        options.hasMedia || typeof options.onChildSpawn !== 'function') {
      throw blocked('需要原始单聊文本和完整结构化材料，不能用普通任务重放')
    }
    if (typeof config.boundOpenId !== 'string' || !openId.test(config.boundOpenId) || options.senderOpenId !== config.boundOpenId) {
      throw blocked('请求人不是当前租户已绑定的飞书用户')
    }
    gates()
    const controller = new AbortController()
    const handle = new EventEmitter()
    handle.kill = () => { controller.abort(); return true }
    handles.add(handle)
    try {
      options.onChildSpawn(handle)
      return await next(method, { ...args, options: { ...options, onUserActionRequired: null,
        [dispatch]: async progress => {
          try { return await (years ? inventory(request, controller.signal) : run(request, controller.signal, progress)) }
          catch (error) {
            if (error instanceof DocumentBlocked || error.code === 'document_batch_cancelled') throw error
            throw blocked('检查点不可用，未回退到普通任务')
          }
        } } })
    } finally {
      handles.delete(handle)
      handle.emit('close', controller.signal.aborted ? null : 0, controller.signal.aborted ? 'SIGTERM' : null)
    }
  }

  return { wrapRunner, execute, stop: () => { for (const handle of handles) handle.kill() } }
}
