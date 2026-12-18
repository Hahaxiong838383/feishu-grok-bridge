// Mounted read-only inside the same user sandbox as Grok. No service tokens,
// host socket, or cross-user receipt store. Use the installed audited CLI.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runLarkBusiness } from './tenant-lark-business.mjs'

export function grokDriveMount(origin,mode) {
  if (mode !== 'turbo' || !/^[a-f0-9]{64}$/.test(origin || '')) return []
  return [
    '--ro-bind', fileURLToPath(import.meta.url), '/opt/h-drive/grok-drive.mjs',
    '--ro-bind', fileURLToPath(new URL('./tenant-lark-business.mjs',import.meta.url)), '/opt/h-drive/tenant-lark-business.mjs',
    '--setenv', 'H_GROK_DRIVE_TASK', origin,
  ]
}

const exec = promisify(execFile)
async function invoke(argv) {
  try {
    const {stdout} = await exec('/opt/node/bin/lark-cli',argv,{timeout:30000,maxBuffer:4*1024*1024})
    return stdout
  } catch (e) {
    if (!e.killed && !e.signal && Number.isInteger(e.code)) {
      for (const text of [e.stdout,e.stderr]) {
        let doc
        try { doc=JSON.parse(text) } catch { continue }
        if (doc?.ok===false && doc.error?.type==='api') return text
      }
    }
    throw Error('飞书 CLI 未确认')
  }
}

export async function driveOperation({origin,request,directory,run=invoke}) {
  if (!/^[\da-f]{64}$/.test(origin || '') || !['preview','run'].includes(request?.mode) ||
      !Array.isArray(request.command) || !['drive permission.public patch','drive +secure-label-update','drive +member-add']
        .includes(request.command.join(' '))) throw Error('请核对任务与文档操作')
  const cli = async args => {
    const doc=JSON.parse(await run(args))
    if (doc?.ok !== true || doc.identity === 'bot') {
      const code=doc?.error?.type==='api' && doc?.ok===false ? Number(doc.error.code) : null
      throw Object.assign(Error('文档设置未确认'),{providerCode:code})
    }
    return args[0]==='api' ? doc.data?.data??doc.data : doc.data
  }
  return runLarkBusiness({request,origin,directory,plan:run,cli,
    check:async()=>{},confirm:async()=>true}) // Only mounted for a verified Turbo turn.
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result=await driveOperation({origin:process.env.H_GROK_DRIVE_TASK,request:JSON.parse(process.argv[2]),
      directory:path.join(homedir(),'.local/state/h-drive-receipts')})
    console.log(JSON.stringify(result))
    if (!result.verified) process.exitCode=1
  } catch {
    console.error('文档操作未确认，请核对命令和本人权限，先回读再继续。')
    process.exitCode=1
  }
}
