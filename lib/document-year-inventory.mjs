import { spawn } from 'node:child_process'
import { buildBwrapArgs, buildSandboxEnv } from './sandbox.mjs'

function fetchYear(spec, year, creatorId, signal, timeoutMs) {
  const filter = { creator_ids: [creatorId], create_time: {
    start: year + '-01-01T00:00:00+08:00', end: year + '-12-31T23:59:59+08:00',
  } }
  const args = buildBwrapArgs(spec, { env: { ...buildSandboxEnv(spec), LARK_CLI_NO_PROXY: '1' } })
  args.push('lark-cli', 'docs', '+search', '--query', '', '--as', 'user', '--page-size', '1',
    '--format', 'json', '--filter', JSON.stringify(filter))
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('stopped by user')); return }
    const child = spawn(spec.bwrapBin, args, { env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'ignore'] })
    let bytes = 0, reason
    const chunks = []
    const stop = error => { reason ||= error; child.kill('SIGKILL') }
    const cancel = () => stop('cancelled')
    const timer = setTimeout(() => stop('timeout'), timeoutMs)
    signal?.addEventListener('abort', cancel, { once: true })
    child.stdout.on('data', data => {
      bytes += data.length
      if (bytes > 256 * 1024) stop('response_limit')
      else chunks.push(data)
    })
    child.once('error', () => { reason ||= 'spawn_failed' })
    child.once('close', code => {
      signal?.removeEventListener('abort', cancel)
      clearTimeout(timer)
      if (reason === 'cancelled') { reject(new Error('stopped by user')); return }
      if (reason || code !== 0) { resolve({ year, reason: reason || 'search_unavailable' }); return }
      let result
      try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {}
      const data = result?.data
      if (result?.ok !== true || !Array.isArray(data?.results) || data.results.length > 1 ||
          !Number.isSafeInteger(data.total) || data.total < data.results.length ||
          (data.total > 0 && !data.results.length) || (data.total === 0 && data.has_more === true)) {
        resolve({ year, reason: 'invalid_snapshot' }); return
      }
      resolve({ year, reportedTotal: data.total })
    })
  })
}

export async function inspectDocumentYears({ spec, creatorId, startYear, endYear, signal }) {
  if (spec?.kind !== 'user' || !spec.uid || spec.runtime !== 'bwrap' || spec.engine !== 'grok' ||
      !/^ou_[a-zA-Z0-9]{12,64}$/.test(creatorId ?? '') ||
      !Number.isInteger(startYear) || !Number.isInteger(endYear) || startYear < 2000 ||
      endYear > 2099 || endYear < startYear || endYear - startYear >= 10) {
    throw new Error('document_inventory_invalid_scope')
  }
  const years = []
  const deadline = performance.now() + 45000
  for (let year = startYear; year <= endYear; year++) {
    if (signal?.aborted) throw new Error('stopped by user')
    const remaining = Math.floor(deadline - performance.now())
    const row = remaining <= 0 ? { year, reason: 'deadline' }
      : await fetchYear(spec, year, creatorId, signal, Math.min(10000, remaining))
    years.push(row)
    if (row.reason) {
      for (let rest = year + 1; rest <= endYear; rest++) years.push({ year: rest, reason: 'not_sampled' })
      break
    }
  }
  const text = [
    '先查了你本人创建的飞书资料。下列数字仅是按年搜索的返回值，可能截断或漏计，不能相加当作资料总数；不是已读篇数或去重后的项目数。',
    ...years.map(row => row.reason ? row.year + '：' + (row.reason === 'not_sampled' ? '未查' : '取数失败') : row.year + '：搜索报告 ' + row.reportedTotal + ' 条'),
    '此时未逐篇读正文、未改原文。请确认按项目选代表材料，还是逐篇整理；如需回写，也请明确目标文档。',
  ].join('\n')
  return { complete: false, years, text }
}
