import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { buildBwrapArgs, buildSandboxEnv } from './sandbox.mjs'

const execute=promisify(execFile)

// Use H's registered tenant sandbox, CLI, user HOME, identity policy and audit wrapper.
// Credential material stays in that sandbox. Callers pass arguments, never a shell command.
export function createTenantLarkCli(sandbox,signal) {
  return async function lark(argv, directory) {
    const args=buildBwrapArgs(sandbox,{env:buildSandboxEnv(sandbox)})
    if(directory)args.push('--bind',directory,'/tmp/h-delivery','--chdir','/tmp/h-delivery')
    const {stdout}=await execute(sandbox.bwrapBin,[...args,'/opt/node/bin/lark-cli',...argv],
      {env:{PATH:'/usr/bin:/bin'},timeout:30000,maxBuffer:4*1024*1024,signal})
    const result=JSON.parse(stdout)
    if(result.ok===false)throw Error('飞书未确认请求')
    if(argv[0]==='api')return result.data?.data??result.data??result
    return result.data??result
  }
}
