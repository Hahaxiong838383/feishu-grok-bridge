import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const root = path.resolve(new URL('..', import.meta.url).pathname)

test('Lima 环境渲染保留 secret 且切换到 Linux 路径、bwrap 和 Host Xray', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-b2-env-'))
  const input = path.join(temp, 'native.env')
  const output = path.join(temp, 'mini-b2.env')
  const source = '/Users/test/local/h-platform-mini-bot'
  await fs.writeFile(input, [
    'FEISHU_CREDENTIAL_SECRET=do-not-change',
    `H_USERS_FILE=${source}/data/users.json`,
    `H_USERS_ROOT=${source}/data/users`,
    `H_MEMORY_ROOT=${source}/memory`,
    `H_RUNNER_WORKER_SOCKET=${source}/workspace/.runner-worker/worker.sock`,
    'ALL_PROXY=socks5h://127.0.0.1:10808',
    'H_MEMORY_LLM_URL=http://127.0.0.1:11434/v1',
    'H_MEMORY_EMBED_BASE_URL=http://192.168.61.66:11434/v1',
    'H_USER_SANDBOX_MODE=native',
    'H_OWNER_EXECUTION_SITE=dev198',
  ].join('\n'))

  await exec(process.execPath, [
    path.join(root, 'deploy/lima/render-mini-b2-env.mjs'),
    '--input', input,
    '--output', output,
    '--source-root', source,
    '--guest-home', '/home/lima',
  ])
  const rendered = await fs.readFile(output, 'utf8')
  const mode = (await fs.stat(output)).mode & 0o777
  assert.equal(mode, 0o600)
  assert.match(rendered, /^FEISHU_CREDENTIAL_SECRET=do-not-change$/m)
  assert.match(rendered, /^H_USERS_FILE=\/srv\/h-platform\/config\/users\.json$/m)
  assert.match(rendered, /^H_USERS_ROOT=\/srv\/h-platform\/users$/m)
  assert.match(rendered, /^H_MEMORY_ROOT=\/srv\/h-platform\/memory$/m)
  assert.match(rendered, /^H_RUNNER_WORKER_SOCKET=\/srv\/h-platform\/runtime\/runner-worker\.sock$/m)
  assert.match(rendered, /^ALL_PROXY=socks5h:\/\/host\.lima\.internal:10808$/m)
  assert.match(rendered, /^H_MEMORY_LLM_URL=http:\/\/host\.lima\.internal:11434\/v1$/m)
  assert.match(rendered, /^H_MEMORY_EMBED_BASE_URL=http:\/\/host\.lima\.internal:11434\/v1$/m)
  assert.match(rendered, /^H_USER_SANDBOX_MODE=bwrap$/m)
  assert.match(rendered, /^H_OWNER_EXECUTION_SITE=dev198$/m)
  assert.doesNotMatch(rendered, /\/Users\/test/)
})

test('Lima 服务由显式标记门控，影子安装不会抢生产长连接', async () => {
  const bootstrap = await fs.readFile(path.join(root, 'deploy/lima/bootstrap-mini-b2-guest.sh'), 'utf8')
  const install = await fs.readFile(path.join(root, 'deploy/lima/install-mini-b2-shadow.sh'), 'utf8')
  assert.match(bootstrap, /ConditionPathExists=\$STATE_ROOT\/config\/mini-b2-enabled/)
  assert.match(bootstrap, /rm -f "\$STATE_ROOT\/config\/mini-b2-enabled"/)
  assert.match(bootstrap, /systemctl --user stop h-mini-b2-bridge\.service h-mini-b2-runner\.service/)
  assert.match(bootstrap, /install -d -o "\$USER" -g "\$USER" -m 0755 "\$STATE_ROOT"/)
  assert.match(bootstrap, /runtime audit audit\/lark-cli rollback/)
  assert.match(install, /native Mini must stay healthy during shadow install/)
  assert.match(install, /NATIVE_ROOT=\$\{H_B2_NATIVE_ROOT/)
  assert.match(install, /--source-root '\$NATIVE_ROOT'/)
  assert.match(install, /rsync -a --delete/)
  assert.match(install, /rsync -a --delete --exclude '\/\.deploy-meta\.json'/)
  assert.match(install, /set H_DEPLOY_COMMIT to the verified source commit/)
  assert.match(install, /node scripts\/write-deploy-meta\.mjs/)
  assert.match(install, /--commit '\$DEPLOY_COMMIT'/)
  assert.match(install, /--exclude '\/data\/'/)
  assert.doesNotMatch(install, /tar .*--exclude=.*data/)
  assert.doesNotMatch(install, /launchctl (bootout|disable)/)
  assert.doesNotMatch(install, /systemctl --user start h-mini-b2/)
})

test('Linux ai-memory 下载只经过 Mini GitHub Xray 包装器', async () => {
  const install = await fs.readFile(path.join(root, 'deploy/lima/install-ai-memory-linux.sh'), 'utf8')
  assert.match(install, /mini-github-fetch\.sh/)
  assert.match(install, /shasum -a 256 -c/)
  assert.doesNotMatch(install, /curl .*github\.com/)
})

test('Lima 健康入口只转发本机 loopback', async () => {
  const forward = await fs.readFile(path.join(root, 'deploy/lima/mini-b2-health-forward.sh'), 'utf8')
  assert.match(forward, /127\.0\.0\.1:\$LOCAL_PORT:127\.0\.0\.1:\$LOCAL_PORT/)
  assert.match(forward, /ExitOnForwardFailure=yes/)
})

test('正式割接先停原生再静止同步，回滚先停 VM 再恢复原生', async () => {
  const cutover = await fs.readFile(path.join(root, 'deploy/lima/cutover-mini-b2.sh'), 'utf8')
  const rollback = await fs.readFile(path.join(root, 'deploy/lima/rollback-mini-b2.sh'), 'utf8')
  const stopNative = cutover.indexOf('launchctl bootout "gui/$UID_VALUE/$label"')
  const waitNative = cutover.indexOf('wait_launchd_unloaded "$label"')
  const syncState = cutover.indexOf('sync-mini-b2-state.sh" quiesced')
  const startGuest = cutover.indexOf('systemctl --user start h-mini-b2-runner.service')
  assert.ok(stopNative >= 0 && waitNative > stopNative && syncState > waitNative && startGuest > syncState)
  assert.match(cutover, /--confirm-cutover/)
  assert.match(cutover, /H_B2_ROLLBACK_DIR is required/)
  assert.match(cutover, /SOURCE_ROOT=\$\{PROJECT_ROOT:-\}/)
  assert.match(cutover, /PROJECT_ROOT is required/)
  assert.doesNotMatch(cutover, /SOURCE_ROOT=\$\{PROJECT_ROOT:-"\$HOME\/local\/h-platform-mini-bot"\}/)
  const stopGuest = rollback.indexOf('systemctl --user stop h-mini-b2-bridge.service')
  const restoreNative = rollback.indexOf('PROJECT_ROOT="$NATIVE_ROOT" "$SOURCE_ROOT/deploy/launchd/install-mini-bot.sh"')
  assert.ok(stopGuest >= 0 && restoreNative > stopGuest)
  assert.match(rollback, /--confirm-rollback/)
  assert.match(rollback, /SOURCE_ROOT=\$\{PROJECT_ROOT:-\}/)
  assert.match(rollback, /PROJECT_ROOT is required/)
  assert.doesNotMatch(rollback, /SOURCE_ROOT=\$\{PROJECT_ROOT:-"\$HOME\/local\/h-platform-mini-bot"\}/)
  assert.match(rollback, /PROJECT_ROOT="\$NATIVE_ROOT" "\$SOURCE_ROOT\/deploy\/launchd\/install-mini-bot\.sh"/)
  assert.match(rollback, /"\$SOURCE_ROOT\/scripts\/ai-memory-provision-macos\.sh"/)
})

test('静止态同步拒绝原生服务仍在线并重写 memory 上游到 Lima Host', async () => {
  const sync = await fs.readFile(path.join(root, 'deploy/lima/sync-mini-b2-state.sh'), 'utf8')
  assert.match(sync, /must be stopped before quiesced sync/)
  assert.match(sync, /native health port must be down before quiesced sync/)
  assert.match(sync, /host\.lima\.internal:11434/)
  assert.match(sync, /config\.mini\.toml/)
  assert.match(sync, /--touch --no-same-owner --no-same-permissions/)
})

test('正式 Lima 模板使用 4C8G、VM 内盘且不挂载 Host HOME', async () => {
  const config = await fs.readFile(path.join(root, 'deploy/lima/h-b2.yaml'), 'utf8')
  assert.match(config, /^cpus: 4$/m)
  assert.match(config, /^memory: 8GiB$/m)
  assert.match(config, /^disk: 100GiB$/m)
  assert.match(config, /^mounts: \[\]$/m)
  assert.doesNotMatch(config, /location: "?~\/?"?$/m)
  assert.match(config, /user: false/)
  assert.match(config, /system: false/)
})

test('真实 Grok 影子探针复用正式 Runner 且不输出回复正文或 token', async () => {
  const probe = await fs.readFile(path.join(root, 'deploy/lima/verify-mini-b2-grok.mjs'), 'utf8')
  assert.match(probe, /createGrokRunner/)
  assert.match(probe, /makeCredentialSync/)
  assert.match(probe, /resolveSandboxSpec/)
  assert.match(probe, /replyChars/)
  assert.doesNotMatch(probe, /console\.(?:log|error)\(\s*reply\b/)
  assert.doesNotMatch(probe, /xaiApiKey/)
})
