import { tenantLarkPermission } from './tenant-lark-permission.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { buildBwrapArgs, buildSandboxEnv } from './sandbox.mjs'

const execute=promisify(execFile)

// Use H's registered tenant sandbox, CLI, user HOME, identity policy and audit wrapper.
// Credential material stays in that sandbox. Callers pass arguments, never a shell command.
export function createTenantLarkCli(sandbox,signal,{onPermission, executeCli=execute}={}) {
  return async function lark(argv, directory) {
    const args=buildBwrapArgs(sandbox,{env:buildSandboxEnv(sandbox)})
    if(directory)args.push('--bind',directory,'/tmp/h-delivery','--chdir','/tmp/h-delivery')
    const checkDenial=doc=>{
      const denied=tenantLarkPermission(doc,argv)
      if(denied) {onPermission?.(denied);throw denied}
      if(doc?.ok!==false || doc.error?.type!=='api' || argv[0]!=='api' || argv[1]!=='PATCH')return
      const providerCode=Number(doc.error.code)
      if(providerCode===91011 && /^\/open-apis\/drive\/v1\/permissions\/[^/]+\/public$/.test(argv[2]) ||
         providerCode===1063013 && /^\/open-apis\/drive\/v2\/files\/[^/]+\/secure_label$/.test(argv[2]))
        throw Object.assign(Error('飞书文档密级限制'),{providerCode})
    }
    let result
    try {
      const {stdout}=await executeCli(sandbox.bwrapBin,[...args,'/opt/node/bin/lark-cli',...argv],
        {env:{PATH:'/usr/bin:/bin'},timeout:30000,maxBuffer:4*1024*1024,signal})
      result=JSON.parse(stdout)
    } catch (cause) {
      // A timeout or lost response can follow a committed write. Only explicit provider denials are retryable.
      if (!cause.killed && !cause.signal && Number.isInteger(cause.code)) {
        for (const raw of [cause.stdout,cause.stderr]) {
          let doc
          try {doc=JSON.parse(raw)} catch {continue}
          checkDenial(doc)
        }
      }
      throw new Error('飞书 CLI 调用未确认')
    }
    checkDenial(result)
    if(result.ok===false)throw Error('飞书未确认请求')
    if(argv[0]==='api')return result.data?.data??result.data??result
    return result.data??result
  }
}
