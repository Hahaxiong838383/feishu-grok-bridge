import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { checkMaintenanceAccess } from '../ops/check-maintenance-access.mjs'

function executor({ failedAlias = '', wrongHostAlias = '', invalidPreferred = false, malformedAlias = '', badBusinessSnapshot = false, failedJumpConfig = false } = {}) {
  const calls = []
  const configurations = {
    dev198: `hostname ${invalidPreferred ? '8.218.26.17' : '10.10.10.13'}\nport 22\nuser chuan\n`,
    'dev198-jump': 'hostname 192.168.61.233\nport 22\nproxyjump mini-mesh\n',
    'mini-mesh': 'hostname 10.10.10.11\nport 22\n',
    'dev198-frp': 'hostname 8.218.26.17\nport 22198\n',
  }
  const execute = async (_command, args, options) => {
    calls.push({ args, options })
    if (args.includes('-G')) {
      const alias = args.at(-1)
      if (alias === 'mini-mesh' && failedJumpConfig) return { code: 255, stderr: 'not available' }
      return { code: 0, stdout: configurations[alias] }
    }
    const alias = args.at(-2)
    if (alias === failedAlias) return { code: 255, stderr: 'Permission denied Authorization: Bearer must-not-leak' }
    if (alias === malformedAlias) return { code: 0, stdout: 'null', stderr: '' }
    return { code: 0, stdout: JSON.stringify({
      hostname: alias === wrongHostAlias ? 'different-machine' : 'chuan-HP',
      authToken: 'private-token-must-not-leak',
      health: badBusinessSnapshot ? { available: true, executionSite: 'dev198' } : { available: true, executionSite: 'dev198', appCount: 18, connectedApps: 18 },
    }) }
  }
  return { execute, calls }
}

test('维护入口检查真调用被测对象，三个路径认证和身份校验分别计算', async () => {
  const stub = executor()
  const result = await checkMaintenanceAccess({ expectedHostname: 'chuan-HP', execute: stub.execute, includeLegacyFrp: true })
  assert.equal(result.ready, true)
  assert.equal(result.allRoutesAvailable, true)
  assert.equal(result.summary.available, 3)
  assert.equal(result.summary.loginAttempts, 3)
  assert.equal(result.summary.requiredAvailable, 2)
  assert.equal(stub.calls.filter((call) => call.args.at(-1) === 'python3 -').length, 3)
  assert.ok(stub.calls.every((call) => !call.args.includes('StrictHostKeyChecking=no')))
  assert.ok(stub.calls.filter((call) => call.args.at(-1) === 'python3 -').every((call) => call.args.includes('StrictHostKeyChecking=yes')))
  assert.ok(stub.calls.filter((call) => call.args.at(-1) === 'python3 -').every((call) => !/restart|bootout|rsync|write\(/.test(call.options.input)))
  assert.doesNotMatch(JSON.stringify(result), /private-token-must-not-leak/)
})

test('公网旧入口失效不挡独立运维；必须明确非全部路径可用且不泄漏 stderr', async () => {
  const stub = executor({ failedAlias: 'dev198-frp' })
  const result = await checkMaintenanceAccess({ expectedHostname: 'chuan-HP', execute: stub.execute, includeLegacyFrp: true })
  assert.equal(result.ready, true)
  assert.equal(result.allRoutesAvailable, false)
  assert.equal(result.summary.snapshotUnavailable, 1)
  assert.equal(result.summary.criterionMismatch, 0)
  assert.equal(result.routes.find((route) => route.alias === 'dev198-frp').reason, 'SSH_AUTHENTICATION_FAILED')
  assert.doesNotMatch(JSON.stringify(result), /Bearer|must-not-leak/)
})

test('目标身份不对与连接取不到分别计数，不以任意机器 SSH 成功当通过', async () => {
  const stub = executor({ wrongHostAlias: 'dev198', failedAlias: 'dev198-frp' })
  const result = await checkMaintenanceAccess({ expectedHostname: 'chuan-HP', execute: stub.execute, includeLegacyFrp: true })
  assert.equal(result.ready, false)
  assert.equal(result.summary.criterionMismatch, 1)
  assert.equal(result.summary.snapshotUnavailable, 1)
  assert.equal(result.routes.find((route) => route.alias === 'dev198').reason, 'SSH_TARGET_IDENTITY_MISMATCH')
})

test('非首位备用路径身份错误也会拦截，不能只校验第一个对象', async () => {
  const stub = executor({ wrongHostAlias: 'dev198-jump' })
  const result = await checkMaintenanceAccess({ expectedHostname: 'chuan-HP', execute: stub.execute })
  assert.equal(result.ready, false)
  assert.equal(result.summary.requiredAvailable, 1)
  assert.equal(result.routes.find((route) => route.alias === 'dev198-jump').reason, 'SSH_TARGET_IDENTITY_MISMATCH')
})

test('主入口配置仍依赖公网时前置拒绝，不发起该路径登录', async () => {
  const stub = executor({ invalidPreferred: true })
  const result = await checkMaintenanceAccess({ expectedHostname: 'chuan-HP', execute: stub.execute })
  const primary = result.routes.find((route) => route.alias === 'dev198')
  assert.equal(result.ready, false)
  assert.equal(primary.reason, 'UNEXPECTED_MAINTENANCE_ROUTE')
  assert.equal(primary.loginAttempted, false)
  assert.equal(stub.calls.filter((call) => call.args.at(-2) === 'dev198' && call.args.at(-1) === 'python3 -').length, 0)
})

test('跳板配置取不到不误报为值不对，闸门后不发起跳板登录', async () => {
  const stub = executor({ failedJumpConfig: true })
  const result = await checkMaintenanceAccess({ expectedHostname: 'chuan-HP', execute: stub.execute })
  const secondary = result.routes.find((route) => route.alias === 'dev198-jump')
  assert.equal(secondary.reason, 'JUMP_CONFIGURATION_UNAVAILABLE')
  assert.equal(secondary.failureKind, 'snapshot_unavailable')
  assert.equal(secondary.loginAttempted, false)
  assert.equal(stub.calls.filter((call) => call.args.at(-2) === 'dev198-jump' && call.args.at(-1) === 'python3 -').length, 0)
})

test('SSH 返回缺字段时不会崩溃，也不会把来源未核实当身份通过', async () => {
  const stub = executor({ malformedAlias: 'dev198' })
  const result = await checkMaintenanceAccess({ expectedHostname: 'chuan-HP', execute: stub.execute })
  assert.equal(result.ready, false)
  assert.equal(result.routes.find((route) => route.alias === 'dev198').reason, 'SSH_RESULT_HOSTNAME_MISSING')
})

test('业务健康缺字段不默认归零；SSH 可用与业务未核实两种结果明确分开', async () => {
  const stub = executor({ badBusinessSnapshot: true })
  const result = await checkMaintenanceAccess({ expectedHostname: 'chuan-HP', execute: stub.execute })
  assert.equal(result.ready, true)
  assert.ok(result.routes.every((route) => route.health.available === false))
  assert.ok(result.routes.every((route) => route.health.reason === 'HEALTH_SNAPSHOT_SCHEMA_INVALID'))
  assert.ok(result.routes.every((route) => !Object.hasOwn(route.health, 'connectedApps')))
})

test('未明确提供预期机器身份时拒绝执行，无任何 SSH 调用', async () => {
  const stub = executor()
  await assert.rejects(checkMaintenanceAccess({ execute: stub.execute }), /expected hostname is required/)
  assert.equal(stub.calls.length, 0)
})

test('真实 CLI 与完整远端 Python 真执行，副作用审计保护模拟服务状态', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'h-maintenance-cli-'))
  context.after(() => fs.rm(directory, { recursive: true, force: true }))
  const sentinel = path.join(directory, 'service-state.txt')
  await fs.writeFile(sentinel, 'active\n')
  const ssh = path.join(directory, 'ssh')
  const launcher = `#!${process.execPath}
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const args=process.argv.slice(2);
const configs={dev198:'hostname 10.10.10.13\\nport 22\\n', 'dev198-jump':'hostname 192.168.61.233\\nport 22\\nproxyjump mini-mesh\\n', 'mini-mesh':'hostname 10.10.10.11\\nport 22\\n', 'dev198-frp':'hostname 8.218.26.17\\nport 22198\\n'};
if(args.includes('-G')) {process.stdout.write(configs[args.at(-1)]||'');}
else {
const input=fs.readFileSync(0,'utf8');
const wrapper=\`import sys,io,json,urllib.request
source=sys.stdin.read()
urllib.request.urlopen=lambda *args,**kwargs: io.StringIO(json.dumps({'executionSite':'dev198','apps':{'only':{'connected':True}}}))
def guard(event,args):
 if event in ('os.system','subprocess.Popen','os.remove','os.rename','os.mkdir'): raise RuntimeError('remote side effect blocked')
 if event=='open' and len(args)>2 and isinstance(args[2],int) and args[2]&3: raise RuntimeError('remote write blocked')
sys.addaudithook(guard)
exec(compile(source,'remote-maintenance-probe','exec'))
\`;
const result=spawnSync('python3',['-c',wrapper],{input,encoding:'utf8'});
process.stdout.write(result.stdout||''); process.stderr.write(result.stderr||''); process.exitCode=result.status??1;
}
`
  await fs.writeFile(ssh, launcher, { mode: 0o700 })
  const child = spawn(process.execPath, [new URL('../ops/check-maintenance-access.mjs', import.meta.url).pathname, '--expected-host', os.hostname()], {
    env: { ...process.env, PATH: directory + path.delimiter + process.env.PATH },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => { stdout += chunk })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const code = await new Promise((resolve) => child.once('close', resolve))
  assert.equal(code, 0, stderr)
  const result = JSON.parse(stdout)
  assert.equal(result.ready, true)
  assert.equal(result.summary.loginAttempts, 2)
  assert.equal(result.summary.available, 2)
  assert.equal(result.legacyFrpIncluded, false)
  assert.ok(result.routes.every((route) => route.health.connectedApps === 1))
  assert.equal(await fs.readFile(sentinel, 'utf8'), 'active\n')
})

test('默认运维检查只认证两条私网入口，不读取或连接香港旧 FRP', async () => {
  const stub = executor({ failedAlias: 'dev198-frp' })
  const result = await checkMaintenanceAccess({ expectedHostname: 'chuan-HP', execute: stub.execute })
  assert.equal(result.summary.routes, 2)
  assert.equal(result.summary.loginAttempts, 2)
  assert.equal(result.allRoutesAvailable, true)
  assert.equal(result.maintenanceTransport, 'mesh')
  assert.equal(result.legacyFrpIncluded, false)
  assert.equal(stub.calls.filter(call => call.args.includes('dev198-frp')).length, 0)
  const legacy = executor()
  const diagnostic = await checkMaintenanceAccess({ expectedHostname: 'chuan-HP', execute: legacy.execute, includeLegacyFrp: true })
  assert.equal(diagnostic.summary.routes, 3)
  assert.ok(legacy.calls.some(call => call.args.includes('dev198-frp')))
})
