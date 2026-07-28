import { spawn } from 'node:child_process'
import { once } from 'node:events'

import { createRunnerWorkerServer } from '../../lib/runner-worker-ipc.mjs'

const socketPath = process.argv[2]
if (!socketPath) throw new Error('socket path required')

const server = await createRunnerWorkerServer({
  socketPath,
  heartbeatMs: 100,
  createAppExecutor: async () => ({
    async execute(method, args = {}) {
      if (method !== 'runText') return { ok: true, method }
      const prompt = String(args.prompt || '')
      args.options?.onProgress?.(`progress:${prompt}`)
      if (prompt === 'action') {
        await args.options?.onUserActionRequired?.({ kind: 'fixture', title: 'fixture action' })
        return 'action-complete'
      }
      const sleepMs = Number(prompt.match(/^sleep:(\d+)$/)?.[1] || 0)
      if (!sleepMs) return `done:${prompt}`
      const child = spawn(process.execPath, ['-e', `setTimeout(() => process.exit(0), ${sleepMs})`], {
        stdio: 'ignore',
      })
      args.options?.onChildSpawn?.(child)
      const [code] = await once(child, 'close')
      if (child.hStopRequested) throw new Error('stopped by user')
      if (code !== 0) throw new Error(`fixture child exit ${code}`)
      return `slept:${sleepMs}`
    },
  }),
})

process.stdout.write('ready\n')
let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  await server.close()
}
process.on('SIGTERM', () => stop().finally(() => process.exit(0)))
process.on('SIGINT', () => stop().finally(() => process.exit(0)))
