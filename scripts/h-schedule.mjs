#!/usr/bin/env node
import fs from 'node:fs/promises'
import http from 'node:http'

function parseArgs(argv) {
  const out = { _: [] }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (!arg.startsWith('--')) out._.push(arg)
    else out[arg.slice(2)] = argv[++index]
  }
  return out
}

function callGateway(socketPath, pathname, body) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body || {}), 'utf8')
    const request = http.request({
      socketPath,
      path: pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': payload.length,
      },
    }, (response) => {
      let raw = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => { raw += chunk })
      response.on('end', () => {
        try {
          const parsed = raw ? JSON.parse(raw) : {}
          if (response.statusCode < 200 || response.statusCode >= 300 || !parsed.ok) {
            const error = new Error(parsed.error || `HTTP ${response.statusCode}`)
            error.status = response.statusCode
            reject(error)
            return
          }
          resolve(parsed)
        } catch (error) {
          reject(error)
        }
      })
    })
    request.on('error', reject)
    request.end(payload)
  })
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const command = args._[0] || ''
  const socketPath = String(process.env.H_SCHEDULE_SOCKET || '').trim()
  if (!socketPath) throw new Error('平台提醒工具当前不可用：缺少 H_SCHEDULE_SOCKET')

  let pathname
  let body = {}
  if (command === 'create') {
    let content = String(args.content || '')
    if (args['content-file']) content = await fs.readFile(args['content-file'], 'utf8')
    pathname = '/v1/schedules/create'
    if (args['daily-at'] && args['run-at']) {
      throw new Error('--run-at（一次性）与 --daily-at（每日）只能选一个')
    }
    body = args['daily-at']
      ? {
          kind: 'daily',
          name: args.name || '每日任务',
          hhmm: args['daily-at'],
          timezone: args.timezone || 'Asia/Shanghai',
          recipient: args.recipient || 'self',
          content,
        }
      : {
          name: args.name || '一次提醒',
          runAt: args['run-at'],
          timezone: args.timezone || 'Asia/Shanghai',
          recipient: args.recipient || 'self',
          content,
        }
  } else if (command === 'list') {
    pathname = '/v1/schedules/list'
  } else if (command === 'cancel') {
    pathname = '/v1/schedules/cancel'
    body = { id: args.id }
  } else {
    throw new Error('用法: h-schedule create --run-at <ISO+时区>|--daily-at <HH:MM> --name <名> --content <内容> ｜ h-schedule list ｜ h-schedule cancel --id <编号>')
  }

  const result = await callGateway(socketPath, pathname, body)
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}

main().catch((error) => {
  process.stderr.write(`h-schedule: ${String(error?.message || error).slice(0, 240)}\n`)
  process.exitCode = 1
})
