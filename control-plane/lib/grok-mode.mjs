import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { atomicWriteJson, withFileMutationQueue } from './file-mutation-queue.mjs'

const modes = ['default', 'accept-edits', 'plan', 'turbo']
const fail = (code,error) => ({code,body:{ok:false,error}})

export function grokModeEnabled(user) {
  return !!(user?.active === true && user.uid && user.appId && user.openId &&
    (user.executionSite || 'dev198') === 'dev198' && ['xai','grok'].includes(user.engine))
}

// A preference belongs to one binding. It never grants CLI installation or
// access to another bot operated by the same person.
export function createGrokMode({dataDir,lookup}) {
  return async (body, sessionUid) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400,'请核对参数')
    const browser = sessionUid !== undefined
    const uid = browser ? sessionUid : body.uid
    const user = typeof uid === 'string' && uid && lookup(uid)
    if (!grokModeEnabled(user) || user.uid !== uid || user.appId !== body.appId ||
        (!browser && user.openId !== body.actor)) return fail(403,'请使用本人绑定的 Grok 助手')
    const fields = ['op','appId']
    if (!browser) fields.push('uid','actor')
    if (body.op === 'mode') {
      if (!modes.includes(body.mode)) return fail(400,'执行模式无效')
      if (body.mode === 'turbo' && body.confirmTurbo !== true) return fail(400,'请先确认 Turbo 的自动执行风险')
      fields.push('mode','confirmTurbo')
    } else if (body.op !== 'get') return fail(400,'操作无效')
    if (Object.keys(body).some(k => !fields.includes(k))) return fail(400,'请核对参数')

    const {appId,openId} = user
    const key = createHash('sha256').update(JSON.stringify([uid,appId,openId])).digest('hex')
    const file = path.join(dataDir,'grok-mode',key+'.json')
    return withFileMutationQueue(file,async () => {
      let mode
      try { mode = JSON.parse(await readFile(file,'utf8')).mode }
      catch (e) {
        if (e.code !== 'ENOENT') throw e
        mode = 'turbo' // Existing Grok Build headless behaviour, no migration.
      }
      const current = lookup(uid)
      if (!grokModeEnabled(current) || current.uid !== uid || current.appId !== appId ||
          current.openId !== openId) return fail(409,'助手绑定已变化，请刷新')
      if (!modes.includes(mode)) return fail(503,'Grok 执行模式记录异常')
      if (body.op === 'mode') {
        mode = body.mode
        await atomicWriteJson(file,{mode})
      }
      return {code:200,body:{ok:true,mode}}
    })
  }
}
