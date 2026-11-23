import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const version = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/
const finished = ['done', 'failed', 'unchanged']
const phases = [...finished, 'queued', 'checking', 'downloading', 'waiting', 'verifying', 'switching']

export function grokCliJobs(dir) {
  const file = path.join(dir, 'grok-cli-dev198.json')
  function read() {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (err) {
      if (err.code !== 'ENOENT') throw err
      return { site: 'dev198', seen: 0, report: {}, job: null }
    }
  }
  function save(state) {
    fs.writeFileSync(file + '.tmp', JSON.stringify(state), { mode: 0o600 })
    fs.renameSync(file + '.tmp', file)
    return state
  }
  return {
    read,
    submit(body) {
      const state = read()
      const { action, target } = body
      if (!['check', 'install', 'rollback'].includes(action)) throw Error('未知操作')
      if (Date.now() - state.seen > 120000) throw Error('执行站点未上报，请等待上线')
      if (state.job && !finished.includes(state.job.phase)) throw Error('已有操作进行中')
      const selected = action === 'rollback' ? state.report.previous : target
      if (action !== 'check' && (typeof selected !== 'string' || !version.test(selected) || !version.test(state.report.current || ''))) throw Error('版本无效')
      state.job = { id: randomUUID(), action, target: action === 'check' ? null : selected,
        expected: state.report.current, phase: 'queued', created: Date.now() }
      return save(state)
    },
    report(body) {
      const state = read()
      if (body.id && body.id !== state.job?.id) throw Error('任务编号已变更')
      const report = {}
      for (const key of ['current', 'sandbox', 'latest', 'previous']) {
        if (body[key] != null && (typeof body[key] !== 'string' || !version.test(body[key]))) throw Error('版本格式错误')
        report[key] = body[key] || null
      }
      if (body.id) {
        if (!phases.includes(body.phase)) throw Error('未知阶段')
        if (!finished.includes(state.job.phase)) {
          state.job.phase = body.phase
          state.job.reason = String(body.reason || '').slice(0, 160)
        }
      }
      report.checkedAt = Number.isSafeInteger(body.checkedAt) ? body.checkedAt : null
      report.nightly = phases.includes(body.nightly) ? body.nightly : null
      state.seen = Date.now()
      state.report = report
      return save(state)
    },
  }
}
