import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { atomicWriteJson, withFileMutationQueue } from './file-mutation-queue.mjs'

const modes = ['default', 'accept-edits', 'plan', 'turbo']
const statuses = ['idle', 'checking', 'updating', 'success', 'error']
const version = v => typeof v === 'string' && /^(?:0|[1-9]\d{0,6})(?:\.(?:0|[1-9]\d{0,6})){2}$/.test(v)
const only = (body, keys) => Object.keys(body).every(k => keys.includes(k))
const fail = (code, error) => ({ code, body: {ok:false,error} })
const ok = body => ({ code:200, body:{ok:true,...body} })

function newer(latest, current) {
  if (!version(latest) || !version(current)) return false
  const parts = current.split('.')
  return latest.split('.').map((n,i) => n - parts[i]).find(delta => delta !== 0) > 0
}

function summary(state, now) {
  const report = state.report
  const stale = !report || now - Date.parse(report.checkedAt) > 15 * 60_000
  const eligible = !state.request && !stale && ['idle','success'].includes(report.status)
    && newer(report.latest,report.current)
  return {mode:state.mode, report, pending:state.request?.version || null, stale, canUpdate:eligible}
}

// Commands are stored, never executed, by the control plane. The update worker
// can only receive an exact version previously advertised by that same seat.
function reportUpdate(state, body, now) {
  const {current, latest, checkedAt, status, requestId, message=''} = body
  const stamp = Date.parse(checkedAt)
  if (!only(body,['uid','appId','current','latest','checkedAt','status','requestId','message']) ||
      !statuses.includes(status) || typeof message !== 'string' || message.length > 500 ||
      !(version(current) || (current==='' && status==='error')) ||
      !(version(latest) || (latest==='' && ['checking','error'].includes(status))) ||
      typeof checkedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(checkedAt) ||
      !Number.isFinite(stamp) || stamp > now + 60_000) return fail(400,'版本上报格式错误')

  if (requestId != null) {
    // A lost HTTP response must not turn a second acknowledgement into a new job.
    if (requestId && requestId === state.completedId) return ok({request:state.request})
    if (!state.request || requestId !== state.request.id) return fail(409,'更新任务不匹配')
    if (status === 'success' && current !== state.request.version) return fail(409,'实机版本与更新目标不一致')
    if (status === 'success' || status === 'error') {
      state.completedId = requestId
      state.request = null
    }
  }
  if (!state.report || stamp >= Date.parse(state.report.checkedAt)) {
    state.report = {current,latest,checkedAt,status,message:message.trim().slice(0,180)}
  }
  return ok({request:state.request})
}

export function createAntigravityEngine({dataDir, lookup, ready, now=Date.now}) {
  return async (channel, body, sessionUid) => {
    const browser = channel === 'web'
    const updater = channel === 'updates'
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400,'参数无效')
    const uid = browser ? sessionUid : body.uid
    const user = typeof uid === 'string' && uid && lookup(uid)
    if (!user || user.uid !== uid || user.active !== true || !user.openId ||
        (user.executionSite || 'dev198') !== 'dev198' || !user.appId || user.appId !== body.appId ||
        (!browser && !updater && (channel !== 'engine' || body.actor !== user.openId || user.engine !== 'antigravity'))) {
      return fail(403,'仅限本人的已验证助手')
    }
    const key = createHash('sha256').update(JSON.stringify([uid,user.appId,user.openId])).digest('hex')
    const file = path.join(dataDir,'antigravity-engine',key+'.json')
    return withFileMutationQueue(file,async () => {
      if (!await ready(user)) return fail(403,'当前助手还未通过 Antigravity 执行验证')
      const current = lookup(uid)
      if (!current?.active || user.appId !== current.appId || user.openId !== current.openId ||
          user.engine !== current.engine) return fail(409,'助手已变化，请刷新')
      let state
      try { state = JSON.parse(await readFile(file,'utf8')) }
      catch (err) {
        if (err.code !== 'ENOENT') throw err
        state = {mode:'accept-edits',report:null,request:null}
      }
      if (!modes.includes(state.mode)) return fail(503,'执行模式记录异常，请先核查')
      const response = () => ok(browser ? summary(state,now()) : {mode:state.mode})
      if (updater) {
        const result = reportUpdate(state,body,now())
        if (result.body.ok) await atomicWriteJson(file,state)
        return result
      }

      const fields = browser ? ['op','appId'] : ['op','uid','appId','actor']
      if (body.op === 'get' && only(body,fields)) return response()
      if (body.op === 'mode' && only(body,[...fields,'mode','confirmTurbo'])) {
        if (!modes.includes(body.mode)) return fail(400,'不支持该执行模式')
        if (body.mode === 'turbo' && body.confirmTurbo !== true) return fail(400,'请先确认 Turbo 的自动执行风险')
        state.mode = body.mode
      } else if (browser && body.op === 'update' && only(body,[...fields,'version']) && version(body.version)) {
        if (state.request?.version === body.version) return response()
        if (!summary(state,now()).canUpdate || state.report.latest !== body.version) {
          return fail(409,'可更新版本已变化或正在更新，请重新核对')
        }
        state.request = {id:randomUUID(),version:body.version}
      } else return fail(400,'请核对操作和参数')
      await atomicWriteJson(file,state)
      return response()
    })
  }
}
