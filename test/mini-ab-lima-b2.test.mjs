import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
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
  assert.match(rendered, /^GROK_SESSION_MAP=\/srv\/h-platform\/workspace\/\.session-map\.json$/m)
  assert.match(rendered, /^GROK_MSG_DEDUPE=\/srv\/h-platform\/workspace\/\.msg-dedupe\.json$/m)
  assert.match(rendered, /^H_GREETING_STATE=\/srv\/h-platform\/workspace\/\.greeting-state\.json$/m)
  assert.match(rendered, /^ROLE_STICKY_FILE=\/srv\/h-platform\/workspace\/\.role-sticky\.json$/m)
  assert.match(rendered, /^EVOLVE_ROOT=\/srv\/h-platform\/workspace\/evolve$/m)
  assert.match(rendered, /^H_SQLITE_STATE_FILE=\/srv\/h-platform\/workspace\/\.state\/h-state\.v1\.sqlite$/m)
  assert.match(rendered, /^H_SQLITE_BACKUP_DIR=\/srv\/h-platform\/workspace\/\.state\/backups$/m)
  assert.match(rendered, /^H_SQLITE_MAINT_STATUS_FILE=\/srv\/h-platform\/workspace\/\.state\/maintenance-status\.v1\.json$/m)
  assert.match(rendered, /^H_DELIVERY_OUTBOX_ROOT=\/srv\/h-platform\/workspace\/\.delivery-outbox$/m)
  assert.match(rendered, /^H_FOLLOW_UP_ROOT=\/srv\/h-platform\/workspace\/\.follow-ups$/m)
  assert.match(rendered, /^H_RUNNER_RPC_ROOT=\/srv\/h-platform\/workspace\/\.runner-rpc$/m)
  assert.match(rendered, /^H_BASE_INTAKE_STATE_FILE=\/srv\/h-platform\/workspace\/\.state\/base-intake-state\.v1\.json$/m)
  assert.match(rendered, /^H_PROACTIVE_ACCEPTANCE_REQUEST_FILE=\/srv\/h-platform\/workspace\/\.state\/proactive-acceptance-request\.v1\.json$/m)
  assert.match(rendered, /^H_PROACTIVE_ACCEPTANCE_RESULT_FILE=\/srv\/h-platform\/workspace\/\.state\/proactive-acceptance-result\.v1\.json$/m)
  assert.match(rendered, /^H_EVOLVE_CARD_ACCEPTANCE_REQUEST_FILE=\/srv\/h-platform\/workspace\/\.state\/evolve-card-acceptance-request\.v1\.json$/m)
  assert.match(rendered, /^H_EVOLVE_CARD_ACCEPTANCE_RESULT_FILE=\/srv\/h-platform\/workspace\/\.state\/evolve-card-acceptance-result\.v1\.json$/m)
  assert.match(rendered, /^ALL_PROXY=socks5h:\/\/host\.lima\.internal:10808$/m)
  assert.match(rendered, /^H_MEMORY_LLM_URL=http:\/\/host\.lima\.internal:11434\/v1$/m)
  assert.match(rendered, /^H_MEMORY_EMBED_BASE_URL=http:\/\/host\.lima\.internal:11434\/v1$/m)
  assert.match(rendered, /^H_USER_SANDBOX_MODE=bwrap$/m)
  assert.match(rendered, /^H_OWNER_EXECUTION_SITE=dev198$/m)
  assert.doesNotMatch(rendered, /\/Users\/test/)
  assert.doesNotMatch(rendered, /^H_(?:SQLITE_STATE_FILE|DELIVERY_OUTBOX_ROOT|FOLLOW_UP_ROOT|RUNNER_RPC_ROOT|PROACTIVE_ACCEPTANCE_REQUEST_FILE)=\/opt\/h-platform\/app\/workspace/m)
})

test('持久状态路径必须无条件钉住，输入为空值也不得回退到 app root', async () => {
  // .env.example 出厂即为空值（GROK_CWD=）。只在「原生 .env 恰好给了 sourceRoot 路径」时
  // 靠 mapSourcePath 兜住是不够的——全新部署会让状态落在 /srv 同步范围之外。
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-b2-empty-'))
  const input = path.join(temp, 'native.env')
  const output = path.join(temp, 'mini-b2.env')
  const durableKeys = [
    'GROK_CWD', 'GROK_SESSION_MAP', 'GROK_MSG_DEDUPE', 'H_GREETING_STATE', 'ROLE_STICKY_FILE',
    'EVOLVE_ROOT', 'H_SQLITE_STATE_FILE', 'H_SQLITE_BACKUP_DIR', 'H_SQLITE_MAINT_STATUS_FILE',
    'H_DELIVERY_OUTBOX_ROOT', 'H_FOLLOW_UP_ROOT', 'H_RUNNER_RPC_ROOT', 'H_BASE_INTAKE_STATE_FILE',
    'H_PROACTIVE_ACCEPTANCE_REQUEST_FILE', 'H_PROACTIVE_ACCEPTANCE_RESULT_FILE',
    'H_EVOLVE_CARD_ACCEPTANCE_REQUEST_FILE', 'H_EVOLVE_CARD_ACCEPTANCE_RESULT_FILE',
  ]
  await fs.writeFile(input, durableKeys.map((key) => `${key}=`).join('\n'))

  await exec(process.execPath, [
    path.join(root, 'deploy/lima/render-mini-b2-env.mjs'),
    '--input', input,
    '--output', output,
    '--source-root', '/Users/test/local/h-platform-mini-bot',
    '--guest-home', '/home/lima',
  ])
  const rendered = await fs.readFile(output, 'utf8')

  for (const key of durableKeys) {
    const line = rendered.split('\n').find((row) => row.startsWith(`${key}=`))
    assert.ok(line, `${key} 未被渲染出来`)
    const value = line.slice(key.length + 1)
    assert.notEqual(value, '', `${key} 仍为空值，运行时会回退到 app root/workspace`)
    assert.ok(
      value.startsWith('/srv/h-platform/workspace'),
      `${key} 未钉到同步范围内，实得 ${value}`,
    )
  }
  // 锚：非持久状态的键在空值输入下本就应保持空，证明上面的断言不是"渲染器给所有键都填了值"
  await fs.writeFile(input, 'SOME_UNMANAGED_PATH=\n')
  await exec(process.execPath, [
    path.join(root, 'deploy/lima/render-mini-b2-env.mjs'),
    '--input', input, '--output', output,
    '--source-root', '/Users/test/local/h-platform-mini-bot', '--guest-home', '/home/lima',
  ])
  assert.match(await fs.readFile(output, 'utf8'), /^SOME_UNMANAGED_PATH=$/m)
})

test('Lima 服务由显式标记门控，影子安装不会抢生产长连接', async () => {
  const bootstrap = await fs.readFile(path.join(root, 'deploy/lima/bootstrap-mini-b2-guest.sh'), 'utf8')
  const install = await fs.readFile(path.join(root, 'deploy/lima/install-mini-b2-shadow.sh'), 'utf8')
  const guestInstall = await fs.readFile(path.join(root, 'deploy/lima/install-mini-b2-shadow-guest.sh'), 'utf8')
  assert.match(bootstrap, /ConditionPathExists=\$STATE_ROOT\/config\/mini-b2-enabled/)
  assert.match(bootstrap, /rm -f "\$STATE_ROOT\/config\/mini-b2-enabled"/)
  assert.match(bootstrap, /systemctl --user stop h-mini-b2-bridge\.service h-mini-b2-runner\.service/)
  assert.match(bootstrap, /install -d -o "\$USER" -g "\$USER" -m 0755 "\$STATE_ROOT"/)
  assert.match(bootstrap, /runtime audit audit\/lark-cli rollback/)
  assert.match(install, /native Mini must stay healthy during shadow install/)
  assert.match(install, /NATIVE_ROOT=\$\{H_B2_NATIVE_ROOT/)
  assert.match(guestInstall, /--source-root "\$NATIVE_ROOT"/)
  assert.match(install, /rsync -a --delete/)
  assert.match(install, /install-mini-b2-shadow-guest\.sh/)
  assert.match(install, /set H_DEPLOY_COMMIT to the verified source commit/)
  assert.match(guestInstall, /node scripts\/write-deploy-meta\.mjs/)
  assert.match(guestInstall, /--commit "\$DEPLOY_COMMIT"/)
  assert.ok(guestInstall.indexOf('npm ci --omit=dev') < guestInstall.indexOf('mv "$APP_ROOT" "$BACKUP_ROOT"'))
  assert.ok(guestInstall.indexOf('node --check bridge.mjs') < guestInstall.indexOf('mv "$APP_ROOT" "$BACKUP_ROOT"'))
  assert.match(install, /--exclude '\/data\/'/)
  assert.doesNotMatch(install, /tar .*--exclude=.*data/)
  assert.doesNotMatch(install, /launchctl (bootout|disable)/)
  assert.doesNotMatch(install, /systemctl --user start h-mini-b2/)
})

test('影子态闸门真跑：服务或 marker 在线时阻断，全部静止时放行', async () => {
  const guard = path.join(root, 'deploy/lima/assert-mini-b2-shadow-state.sh')
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-b2-shadow-guard-'))
  const bin = path.join(temp, 'bin')
  const stateRoot = path.join(temp, 'state')
  const nativeRoot = '/Users/test/local/h-platform-mini-bot'
  const activeFile = path.join(temp, 'active-unit')
  const sentinel = path.join(temp, 'side-effect')
  await fs.mkdir(bin, { recursive: true })
  await fs.mkdir(path.join(stateRoot, 'config'), { recursive: true })
  await fs.writeFile(path.join(bin, 'systemctl'), [
    '#!/bin/sh',
    'active=$(cat "$H_TEST_ACTIVE_UNIT" 2>/dev/null || true)',
    'last=""',
    'for arg in "$@"; do last=$arg; done',
    'case "$*" in',
    '  *is-active*) [ -n "$active" ] && [ "$last" = "$active" ] && exit 0; exit 3 ;;',
    'esac',
    'exit 0',
  ].join('\n'), { mode: 0o755 })

  const run = async ({ mode = 'preflight', activeUnit = '', marker = false, leak = false } = {}) => {
    await fs.writeFile(activeFile, activeUnit)
    await fs.rm(sentinel, { force: true })
    const markerFile = path.join(stateRoot, 'config/mini-b2-enabled')
    if (marker) await fs.writeFile(markerFile, 'enabled')
    else await fs.rm(markerFile, { force: true })
    await fs.writeFile(
      path.join(stateRoot, 'config/mini-b2.env'),
      leak ? `GROK_CWD=${nativeRoot}/workspace\n` : 'GROK_CWD=/srv/h-platform/workspace\n',
    )
    try {
      await exec('bash', [
        '-c',
        'set -e; bash "$1" "$2" "$3" "$4"; printf reached > "$5"',
        'shadow-guard-test', guard, mode, stateRoot, nativeRoot, sentinel,
      ], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, H_TEST_ACTIVE_UNIT: activeFile } })
      return { code: 0, stderr: '', sideEffect: true }
    } catch (error) {
      let sideEffect = true
      try { await fs.access(sentinel) } catch { sideEffect = false }
      return { code: error.code, stderr: String(error.stderr || ''), sideEffect }
    }
  }

  for (const unit of ['h-mini-b2-runner.service', 'h-mini-b2-bridge.service']) {
    const blocked = await run({ activeUnit: unit })
    assert.notEqual(blocked.code, 0, `${unit} active 时影子安装闸门仍放行`)
    assert.ok(blocked.stderr.includes(`${unit} must be stopped`), blocked.stderr)
    assert.equal(blocked.sideEffect, false, `${unit} active 时已触达闸门后的副作用`)
  }

  const marked = await run({ marker: true })
  assert.notEqual(marked.code, 0, 'marker 存在时影子安装闸门仍放行')
  assert.match(marked.stderr, /mini-b2-enabled marker must be absent/)
  assert.equal(marked.sideEffect, false)

  const leaked = await run({ mode: 'ready', leak: true })
  assert.notEqual(leaked.code, 0, 'mini-b2.env 含原生根时影子验证仍放行')
  assert.match(leaked.stderr, /native deploy root leaked into mini-b2\.env/)
  assert.equal(leaked.sideEffect, false)

  const preflightPassed = await run()
  assert.equal(preflightPassed.code, 0, `服务静止时 preflight 被误拦：${preflightPassed.stderr}`)
  assert.equal(preflightPassed.sideEffect, true)
  const readyPassed = await run({ mode: 'ready' })
  assert.equal(readyPassed.code, 0, `合法影子态被误拦：${readyPassed.stderr}`)
  assert.equal(readyPassed.sideEffect, true)
})

test('影子安装必须在任何覆盖动作前执行真闸门，verify 复用同一实现', async () => {
  const install = await fs.readFile(path.join(root, 'deploy/lima/install-mini-b2-shadow.sh'), 'utf8')
  const guestInstall = await fs.readFile(path.join(root, 'deploy/lima/install-mini-b2-shadow-guest.sh'), 'utf8')
  const verify = await fs.readFile(path.join(root, 'deploy/lima/verify-mini-b2-shadow.sh'), 'utf8')
  const guard = install.indexOf('assert-mini-b2-shadow-state.sh')
  const bootstrap = install.indexOf('bootstrap-mini-b2-guest.sh')
  const memoryInstall = install.indexOf('install-ai-memory-linux.sh')
  const archive = install.indexOf('mkdir -p "$TMP/app"')
  const destructiveGuest = install.indexOf("rm -rf '$APP_ROOT.stage'")
  assert.ok(guard >= 0, 'install 缺少影子态前置闸门')
  assert.ok(guard < bootstrap && guard < memoryInstall && guard < archive && guard < destructiveGuest)
  assert.ok(
    guestInstall.indexOf('assert-mini-b2-shadow-state.sh" preflight')
      < guestInstall.indexOf('mv "$APP_ROOT" "$BACKUP_ROOT"'),
  )
  assert.match(guestInstall, /assert-mini-b2-shadow-state\.sh" ready/)
  assert.match(verify, /assert-mini-b2-shadow-state\.sh' ready/)
})

test('影子 Guest 安装先完成 npm、语法和环境准备，失败时活动 App 与 env 保持原样', async () => {
  const installer = path.join(root, 'deploy/lima/install-mini-b2-shadow-guest.sh')
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-b2-shadow-guest-'))
  const bin = path.join(temp, 'bin')
  const appRoot = path.join(temp, 'app')
  const stageRoot = `${appRoot}.stage`
  const stateRoot = path.join(temp, 'state')
  const nativeRoot = path.join(temp, 'native')
  const nativeEnv = path.join(temp, 'native.env')
  const commit = '2eb827dd8aaabee6f5f9e3223d47abe85f6f45a0'
  await fs.mkdir(bin, { recursive: true })
  await fs.mkdir(path.join(stateRoot, 'config'), { recursive: true })
  await fs.writeFile(path.join(bin, 'systemctl'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *is-enabled*) exit 0 ;;',
    '  *is-active*) exit 3 ;;',
    'esac',
    'exit 0',
  ].join('\n'), { mode: 0o755 })
  await fs.writeFile(path.join(bin, 'npm'), [
    '#!/bin/sh',
    '[ "${H_TEST_NPM_FAIL:-0}" = 1 ] && { echo injected npm failure >&2; exit 9; }',
    'mkdir -p node_modules',
    'exit 0',
  ].join('\n'), { mode: 0o755 })
  await fs.writeFile(path.join(bin, 'node'), [
    '#!/bin/sh',
    'case "$1" in',
    '  scripts/write-deploy-meta.mjs)',
    '    shift; while [ "$#" -gt 0 ]; do [ "$1" = --root ] && { printf "{\\"dirty\\":false}\\n" > "$2/.deploy-meta.json"; exit 0; }; shift; done ;;',
    '  deploy/lima/render-mini-b2-env.mjs)',
    '    shift; while [ "$#" -gt 0 ]; do [ "$1" = --output ] && output=$2; shift; done',
    '    cat > "$output" <<EOF',
    'H_USER_SANDBOX_MODE=bwrap',
    'H_OWNER_EXECUTION_SITE=dev198',
    'H_EXECUTION_SITE=mini',
    'EOF',
    '    exit 0 ;;',
    '  --check) exit 0 ;;',
    'esac',
    'exit 0',
  ].join('\n'), { mode: 0o755 })

  const prepare = async () => {
    await fs.rm(appRoot, { recursive: true, force: true })
    await fs.rm(stageRoot, { recursive: true, force: true })
    await fs.mkdir(appRoot, { recursive: true })
    await fs.mkdir(path.join(stageRoot, 'deploy/lima'), { recursive: true })
    await fs.mkdir(path.join(stageRoot, 'scripts'), { recursive: true })
    await fs.writeFile(path.join(appRoot, 'current.txt'), 'current\n')
    await fs.writeFile(path.join(stageRoot, 'candidate.txt'), 'candidate\n')
    await fs.writeFile(path.join(stageRoot, 'bridge.mjs'), '')
    await fs.writeFile(path.join(stageRoot, 'runner-worker.mjs'), '')
    await fs.writeFile(path.join(stageRoot, 'scripts/write-deploy-meta.mjs'), '')
    await fs.writeFile(path.join(stageRoot, 'deploy/lima/render-mini-b2-env.mjs'), '')
    await fs.copyFile(
      path.join(root, 'deploy/lima/assert-mini-b2-shadow-state.sh'),
      path.join(stageRoot, 'deploy/lima/assert-mini-b2-shadow-state.sh'),
    )
    await fs.writeFile(path.join(stateRoot, 'config/mini-b2.env'), 'OLD_ENV=1\n', { mode: 0o600 })
    await fs.writeFile(nativeEnv, 'H_EXECUTION_SITE=mini\n', { mode: 0o600 })
  }
  const run = async ({ npmFail = false, npmBin = path.join(bin, 'npm') } = {}) => {
    try {
      const result = await exec('bash', [
        installer, appRoot, stateRoot, nativeRoot, nativeEnv, commit, 'codex/h-mini-ab-poc', 'test-mini',
      ], {
        env: {
          ...process.env,
          HOME: temp,
          PATH: `${bin}:${process.env.PATH}`,
          H_B2_NPM_BIN: npmBin,
          H_TEST_NPM_FAIL: npmFail ? '1' : '0',
        },
      })
      return { code: 0, stdout: String(result.stdout || ''), stderr: '' }
    } catch (error) {
      return { code: error.code, stdout: String(error.stdout || ''), stderr: String(error.stderr || '') }
    }
  }

  await prepare()
  const unavailable = await run({ npmBin: path.join(temp, 'missing-npm') })
  assert.notEqual(unavailable.code, 0)
  assert.match(unavailable.stderr, /npm unavailable; no runtime state has been changed/)
  assert.doesNotMatch(unavailable.stderr, /npm ci failed/)
  assert.equal(await fs.readFile(path.join(appRoot, 'current.txt'), 'utf8'), 'current\n')
  assert.equal(await fs.readFile(path.join(stateRoot, 'config/mini-b2.env'), 'utf8'), 'OLD_ENV=1\n')

  await prepare()
  const blocked = await run({ npmFail: true })
  assert.notEqual(blocked.code, 0)
  assert.match(blocked.stderr, /npm ci failed; no runtime state has been changed/)
  assert.doesNotMatch(blocked.stderr, /npm unavailable/)
  assert.equal(await fs.readFile(path.join(appRoot, 'current.txt'), 'utf8'), 'current\n')
  await assert.rejects(() => fs.access(path.join(appRoot, 'candidate.txt')))
  assert.equal(await fs.readFile(path.join(stateRoot, 'config/mini-b2.env'), 'utf8'), 'OLD_ENV=1\n')

  await prepare()
  const passed = await run()
  assert.equal(passed.code, 0, passed.stderr)
  assert.equal(await fs.readFile(path.join(appRoot, 'candidate.txt'), 'utf8'), 'candidate\n')
  await assert.rejects(() => fs.access(path.join(appRoot, 'current.txt')))
  assert.match(await fs.readFile(path.join(stateRoot, 'config/mini-b2.env'), 'utf8'), /H_USER_SANDBOX_MODE=bwrap/)
})

test('共享 Node 解析器按显式路径、当前 PATH、登录 shell 三级回退且区分不可执行与取不到', async () => {
  const resolver = path.join(root, 'deploy/lima/resolve-node-bin.sh')
  const windowCheck = path.join(root, 'deploy/lima/assert-mini-b2-window-env.sh')
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-b2-node-resolver-'))
  const makeExecutable = async (file, body = '#!/bin/sh\nexit 0\n') => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, body, { mode: 0o755 })
    return file
  }
  const explicitNode = await makeExecutable(path.join(temp, 'explicit/node'))
  const pathNode = await makeExecutable(path.join(temp, 'path-bin/node'))
  const loginNode = await makeExecutable(path.join(temp, 'login/node'))
  const loginShell = await makeExecutable(path.join(temp, 'login-shell'), [
    '#!/bin/sh',
    '[ "$1" = -lc ] || exit 64',
    `printf '%s\\n' '${loginNode}'`,
  ].join('\n'))
  const noNodeShell = await makeExecutable(path.join(temp, 'no-node-shell'), '#!/bin/sh\nexit 1\n')
  const emptyPath = path.join(temp, 'empty-path')
  await fs.mkdir(emptyPath)

  const runResolver = async (env) => {
    try {
      const result = await exec('/bin/sh', [resolver], { env })
      return { code: 0, stdout: String(result.stdout || '').trim(), stderr: '' }
    } catch (error) {
      return { code: error.code, stdout: String(error.stdout || '').trim(), stderr: String(error.stderr || '') }
    }
  }

  const explicit = await runResolver({ ...process.env, H_B2_NODE_BIN: explicitNode, PATH: emptyPath })
  assert.deepEqual(explicit, { code: 0, stdout: explicitNode, stderr: '' })

  const currentPath = await runResolver({
    ...process.env,
    H_B2_NODE_BIN: '',
    NODE_BIN: '',
    PATH: path.dirname(pathNode),
    H_B2_LOGIN_SHELL: noNodeShell,
  })
  assert.deepEqual(currentPath, { code: 0, stdout: pathNode, stderr: '' })

  const loginFallback = await runResolver({
    ...process.env,
    H_B2_NODE_BIN: '',
    NODE_BIN: '',
    PATH: emptyPath,
    H_B2_LOGIN_SHELL: loginShell,
  })
  assert.deepEqual(loginFallback, { code: 0, stdout: loginNode, stderr: '' })

  const invalidExplicit = await runResolver({
    ...process.env,
    H_B2_NODE_BIN: path.join(temp, 'not-executable'),
    PATH: path.dirname(pathNode),
    H_B2_LOGIN_SHELL: loginShell,
  })
  assert.notEqual(invalidExplicit.code, 0)
  assert.match(invalidExplicit.stderr, /explicit node path is not executable/)
  assert.doesNotMatch(invalidExplicit.stderr, /node not found via/)

  const directoryExplicit = await runResolver({
    ...process.env,
    H_B2_NODE_BIN: emptyPath,
    PATH: path.dirname(pathNode),
    H_B2_LOGIN_SHELL: loginShell,
  })
  assert.notEqual(directoryExplicit.code, 0)
  assert.match(directoryExplicit.stderr, /explicit node path is not executable/)
  assert.doesNotMatch(directoryExplicit.stderr, /node not found via/)

  const unavailable = await runResolver({
    ...process.env,
    H_B2_NODE_BIN: '',
    NODE_BIN: '',
    PATH: emptyPath,
    H_B2_LOGIN_SHELL: noNodeShell,
  })
  assert.notEqual(unavailable.code, 0)
  assert.match(unavailable.stderr, /node not found via H_B2_NODE_BIN, current PATH, or login shell/)
  assert.doesNotMatch(unavailable.stderr, /explicit node path is not executable/)

  const nativeRoot = path.join(temp, 'native')
  const nodeLog = path.join(temp, 'node.log')
  const checkNode = await makeExecutable(path.join(temp, 'check-node'), [
    '#!/bin/sh',
    'printf "%s\\n" "$*" >> "$H_TEST_NODE_LOG"',
    'exit 0',
  ].join('\n'))
  const memoryBin = await makeExecutable(path.join(temp, 'ai-memory'))
  const syncStub = await makeExecutable(path.join(temp, 'sync-stub'), [
    '#!/bin/sh',
    '[ "$1" = --check-only ] || exit 64',
    'exit 0',
  ].join('\n'))
  for (const file of [
    'bridge.mjs',
    'runner-worker.mjs',
    'scripts/run-entry-with-env.mjs',
    'scripts/write-deploy-meta.mjs',
    'node_modules/@larksuiteoapi/node-sdk/package.json',
  ]) {
    await fs.mkdir(path.dirname(path.join(nativeRoot, file)), { recursive: true })
    await fs.writeFile(path.join(nativeRoot, file), '{}\n')
  }
  await fs.writeFile(path.join(nativeRoot, '.deploy-meta.json'), '{}\n')
  await fs.writeFile(path.join(nativeRoot, '.env'), [
    'H_EXECUTION_SITE=mini',
    'H_APP_PLACEMENT_ENFORCE=1',
    'H_USER_SANDBOX_MODE=native',
    'H_OWNER_EXECUTION_SITE=dev198',
    'H_USER_MEMORY=0',
  ].join('\n') + '\n', { mode: 0o600 })
  await fs.chmod(path.join(nativeRoot, '.env'), 0o600)

  const checked = await exec('/bin/sh', [windowCheck, root, nativeRoot, 'cutover'], {
    env: {
      ...process.env,
      HOME: path.join(temp, 'home'),
      H_B2_NODE_BIN: checkNode,
      H_AI_MEMORY_BIN: memoryBin,
      H_B2_FORWARD_SYNC: syncStub,
      H_B2_REVERSE_SYNC: syncStub,
      H_TEST_NODE_LOG: nodeLog,
    },
  })
  assert.equal(String(checked.stdout || '').trim(), checkNode)
  assert.match(await fs.readFile(nodeLog, 'utf8'), /write-deploy-meta\.mjs .*--check/)
  await assert.rejects(() => fs.access(path.join(temp, 'home/Library/LaunchAgents')))

  const protectedMarker = path.join(temp, 'protected-marker')
  const protectedService = path.join(temp, 'protected-service')
  const failingSync = await makeExecutable(path.join(temp, 'failing-sync'), [
    '#!/bin/sh',
    'echo injected sync preflight failure >&2',
    'exit 7',
  ].join('\n'))
  for (const [mode, envKey, message] of [
    ['cutover', 'H_B2_FORWARD_SYNC', /forward state sync preflight failed/],
    ['rollback', 'H_B2_REVERSE_SYNC', /reverse state sync preflight failed/],
  ]) {
    await fs.writeFile(protectedMarker, 'present\n')
    await fs.writeFile(protectedService, 'active\n')
    let failure
    try {
      await exec('/bin/sh', [windowCheck, root, nativeRoot, mode], {
        env: {
          ...process.env,
          HOME: path.join(temp, 'home'),
          H_B2_NODE_BIN: checkNode,
          H_AI_MEMORY_BIN: memoryBin,
          H_B2_FORWARD_SYNC: syncStub,
          H_B2_REVERSE_SYNC: syncStub,
          [envKey]: failingSync,
          H_TEST_NODE_LOG: nodeLog,
        },
      })
    } catch (error) {
      failure = error
    }
    assert.ok(failure, `${mode} 同步预检失败时仍被放行`)
    assert.match(String(failure.stderr || ''), message)
    assert.match(String(failure.stderr || ''), /no runtime state has been changed/)
    assert.equal(await fs.readFile(protectedMarker, 'utf8'), 'present\n')
    assert.equal(await fs.readFile(protectedService, 'utf8'), 'active\n')
  }
})

test('rollback 与 cutover 在 Node 无效时必须先失败，VM active 与 marker 哨兵保持不变', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-b2-window-precondition-'))
  const bin = path.join(temp, 'bin')
  const nativeRoot = path.join(temp, 'native')
  const rollbackDir = path.join(temp, 'rollback')
  const marker = path.join(temp, 'mini-b2-enabled')
  const serviceState = path.join(temp, 'service-state')
  const actionLog = path.join(temp, 'actions.log')
  await fs.mkdir(path.join(rollbackDir, 'evidence'), { recursive: true })
  await fs.mkdir(nativeRoot, { recursive: true })
  await fs.mkdir(bin, { recursive: true })
  await fs.writeFile(marker, 'present\n')
  await fs.writeFile(serviceState, 'active\n')
  const actionStub = [
    '#!/bin/sh',
    'printf "%s\\n" "$0 $*" >> "$H_TEST_ACTION_LOG"',
    'printf stopped > "$H_TEST_SERVICE_STATE"',
    'rm -f "$H_TEST_MARKER"',
    'exit 0',
  ].join('\n')
  for (const command of ['limactl', 'launchctl', 'curl']) {
    await fs.writeFile(path.join(bin, command), actionStub, { mode: 0o755 })
  }
  const invalidNode = path.join(temp, 'missing-node')
  const baseEnv = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    PROJECT_ROOT: root,
    H_B2_NATIVE_ROOT: nativeRoot,
    H_B2_ROLLBACK_DIR: rollbackDir,
    H_B2_NODE_BIN: invalidNode,
    LIMACTL: path.join(bin, 'limactl'),
    H_TEST_ACTION_LOG: actionLog,
    H_TEST_SERVICE_STATE: serviceState,
    H_TEST_MARKER: marker,
  }

  for (const [script, confirmation] of [
    ['deploy/lima/rollback-mini-b2.sh', '--confirm-rollback'],
    ['deploy/lima/cutover-mini-b2.sh', '--confirm-cutover'],
  ]) {
    await fs.writeFile(actionLog, '')
    await fs.writeFile(marker, 'present\n')
    await fs.writeFile(serviceState, 'active\n')
    let failure
    try {
      await exec('bash', [path.join(root, script), confirmation], { env: baseEnv })
    } catch (error) {
      failure = error
    }
    assert.ok(failure, `${script} 在 NODE_BIN 无效时仍继续执行`)
    assert.match(String(failure.stderr || ''), /explicit node path is not executable/)
    assert.match(String(failure.stderr || ''), /no runtime state has been changed/)
    assert.equal(await fs.readFile(marker, 'utf8'), 'present\n')
    assert.equal(await fs.readFile(serviceState, 'utf8'), 'active\n')
    assert.equal(await fs.readFile(actionLog, 'utf8'), '', `${script} 已触达破坏性外部命令`)
  }
})

test('已割接态闸门真跑：marker、服务、状态根和 deploy meta 任一不符都阻断', async () => {
  const guard = path.join(root, 'deploy/lima/assert-mini-b2-active-state.sh')
  // macOS Unix socket 路径上限很短；走 /var/folders/... 会让测试 socket 路径被截断。
  const temp = await fs.mkdtemp('/tmp/h-b2-active-guard-')
  const bin = path.join(temp, 'bin')
  const stateRoot = path.join(temp, 'state')
  const appRoot = path.join(temp, 'app')
  const nativeRoot = '/Users/test/local/h-platform-mini-bot'
  const expectedCommit = '2eb827dd8aaabee6f5f9e3223d47abe85f6f45a0'
  const inactiveFile = path.join(temp, 'inactive-unit')
  const sentinel = path.join(temp, 'side-effect')
  const socketPath = path.join(stateRoot, 'runtime/runner-worker.sock')
  const durableKeys = [
    'GROK_CWD', 'GROK_SESSION_MAP', 'GROK_MSG_DEDUPE', 'H_GREETING_STATE', 'ROLE_STICKY_FILE',
    'EVOLVE_ROOT', 'H_SQLITE_STATE_FILE', 'H_SQLITE_BACKUP_DIR', 'H_SQLITE_MAINT_STATUS_FILE',
    'H_DELIVERY_OUTBOX_ROOT', 'H_FOLLOW_UP_ROOT', 'H_RUNNER_RPC_ROOT', 'H_BASE_INTAKE_STATE_FILE',
    'H_PROACTIVE_ACCEPTANCE_REQUEST_FILE', 'H_PROACTIVE_ACCEPTANCE_RESULT_FILE',
    'H_EVOLVE_CARD_ACCEPTANCE_REQUEST_FILE', 'H_EVOLVE_CARD_ACCEPTANCE_RESULT_FILE',
  ]
  await fs.copyFile(
    path.join(root, 'deploy/lima/resolve-node-bin.sh'),
    path.join(temp, 'resolve-node-bin.sh'),
  )
  await fs.chmod(path.join(temp, 'resolve-node-bin.sh'), 0o755)
  await fs.mkdir(bin, { recursive: true })
  await fs.mkdir(path.join(stateRoot, 'config'), { recursive: true })
  await fs.mkdir(path.dirname(socketPath), { recursive: true })
  await fs.mkdir(appRoot, { recursive: true })
  await fs.mkdir(path.join(appRoot, 'scripts'), { recursive: true })
  await fs.writeFile(path.join(appRoot, 'scripts/write-deploy-meta.mjs'), '')
  await fs.writeFile(path.join(bin, 'systemctl'), [
    '#!/bin/sh',
    'inactive=$(cat "$H_TEST_INACTIVE_UNIT" 2>/dev/null || true)',
    'last=""',
    'for arg in "$@"; do last=$arg; done',
    'case "$*" in',
    '  *is-active*) [ -n "$inactive" ] && [ "$last" = "$inactive" ] && exit 3; exit 0 ;;',
    'esac',
    'exit 0',
  ].join('\n'), { mode: 0o755 })
  await fs.writeFile(path.join(bin, 'node'), [
    '#!/bin/sh',
    '[ "${H_TEST_MANIFEST_FAIL:-0}" = 1 ] && exit 7',
    'exit 0',
  ].join('\n'), { mode: 0o755 })
  const socketServer = net.createServer()
  await new Promise((resolve, reject) => {
    socketServer.once('error', reject)
    socketServer.listen(socketPath, resolve)
  })

  const writeFixture = async ({ marker = true, leak = false, wrongKey = false, commit = expectedCommit, dirty = false } = {}) => {
    const markerFile = path.join(stateRoot, 'config/mini-b2-enabled')
    if (marker) await fs.writeFile(markerFile, 'enabled')
    else await fs.rm(markerFile, { force: true })
    const workspace = `${stateRoot}/workspace`
    const env = durableKeys.map((key, index) => {
      if (leak && key === 'GROK_CWD') return `${key}=${nativeRoot}/workspace`
      if (wrongKey && index === 0) return `${key}=/opt/h-platform/app/workspace`
      return `${key}=${workspace}/${key.toLowerCase()}`
    }).join('\n')
    const envFile = path.join(stateRoot, 'config/mini-b2.env')
    await fs.writeFile(envFile, `${env}\n`, { mode: 0o600 })
    await fs.chmod(envFile, 0o600)
    await fs.writeFile(path.join(appRoot, '.deploy-meta.json'), JSON.stringify({ commit, dirty }))
  }
  const run = async (fixture = {}, inactiveUnit = '', manifestFail = false) => {
    await writeFixture(fixture)
    await fs.writeFile(inactiveFile, inactiveUnit)
    await fs.rm(sentinel, { force: true })
    try {
      await exec('bash', [
        '-c',
        'set -e; bash "$1" "$2" "$3" "$4" "$5"; printf reached > "$6"',
        'active-guard-test', guard, expectedCommit, stateRoot, nativeRoot, appRoot, sentinel,
      ], {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          H_TEST_INACTIVE_UNIT: inactiveFile,
          H_TEST_MANIFEST_FAIL: manifestFail ? '1' : '0',
        },
      })
      return { code: 0, stderr: '', sideEffect: true }
    } catch (error) {
      let sideEffect = true
      try { await fs.access(sentinel) } catch { sideEffect = false }
      return { code: error.code, stderr: String(error.stderr || ''), sideEffect }
    }
  }

  try {
    for (const unit of ['h-mini-b2-runner.service', 'h-mini-b2-bridge.service']) {
      const result = await run({}, unit)
      assert.notEqual(result.code, 0, `${unit} inactive 时已割接态闸门仍放行`)
      assert.ok(result.stderr.includes(`${unit} must be active after cutover`), result.stderr)
      assert.equal(result.sideEffect, false)
    }
    const cases = [
      [{ marker: false }, /marker must be present/],
      [{ leak: true }, /native deploy root leaked/],
      [{ wrongKey: true }, /durable keys outside workspace root/],
      [{ commit: '1111111111111111111111111111111111111111' }, /deploy commit mismatch/],
      [{ dirty: true }, /dirty=false/],
    ]
    for (const [fixture, message] of cases) {
      const result = await run(fixture)
      assert.notEqual(result.code, 0, `错误状态被放行：${JSON.stringify(fixture)}`)
      assert.match(result.stderr, message)
      assert.equal(result.sideEffect, false)
    }
    const manifestFailed = await run({}, '', true)
    assert.notEqual(manifestFailed.code, 0)
    assert.match(manifestFailed.stderr, /deploy manifest check failed/)
    assert.equal(manifestFailed.sideEffect, false)
    const passed = await run()
    assert.equal(passed.code, 0, `合法已割接态被误拦：${passed.stderr}`)
    assert.equal(passed.sideEffect, true)
  } finally {
    await new Promise((resolve) => socketServer.close(resolve))
  }
})

test('已割接态验证器真跑编排：状态、health、长任务三层依次 fail-closed', async () => {
  const verifier = path.join(root, 'deploy/lima/verify-mini-b2-active.sh')
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-b2-active-verifier-'))
  const bin = path.join(temp, 'bin')
  const logFile = path.join(temp, 'limactl.log')
  const healthFile = path.join(temp, 'health.json')
  const expectedCommit = '2eb827dd8aaabee6f5f9e3223d47abe85f6f45a0'
  const expectedContract = '2026-08-04.2'
  const uid = 'u-active-test'
  await fs.mkdir(bin, { recursive: true })
  await fs.writeFile(path.join(bin, 'uname'), '#!/bin/sh\necho Darwin\n', { mode: 0o755 })
  await fs.writeFile(path.join(bin, 'curl'), '#!/bin/sh\ncat "$H_TEST_HEALTH_FILE"\n', { mode: 0o755 })
  await fs.writeFile(path.join(bin, 'limactl'), [
    '#!/bin/sh',
    'printf "%s\\n" "$*" >> "$H_TEST_LIMACTL_LOG"',
    'case "$*" in',
    '  *"bash -s --"*) cat >/dev/null; [ "${H_TEST_GUARD_FAIL:-0}" = 1 ] && { echo "active guard injected failure" >&2; exit 9; }; echo active-state=ready; exit 0 ;;',
    '  *verify-b3-long-task.mjs*) [ "${H_TEST_B3_FAIL:-0}" = 1 ] && { echo "b3 injected failure" >&2; exit 8; }; printf "%s\\n" ' + "'{\"ok\":true,\"checks\":{\"realFeishuInbound\":true}}'" + '; exit 0 ;;',
    'esac',
    'exit 0',
  ].join('\n'), { mode: 0o755 })

  const health = (commit = expectedCommit) => ({
    ok: true,
    connected: true,
    executionSite: 'mini',
    behaviorContractVersion: expectedContract,
    queueDepthTotal: 0,
    activeSessions: 0,
    liveGrokSessions: 0,
    deploy: { commit, dirty: false },
    deliveryOutbox: { pending: 0, retrying: 0 },
    runnerWorker: { connected: true, registeredApps: 1, pending: 0, active: 0, children: 0, leases: 0 },
    orphanRecovery: { total: 0 },
    apps: {
      cli_test: { uid, connected: true, lastError: null, executionSite: 'mini', behaviorContractVersion: expectedContract },
    },
  })
  const run = async ({ guardFail = false, b3Fail = false, healthCommit = expectedCommit, mutateHealth = null, skipLongTask = false } = {}) => {
    await fs.writeFile(logFile, '')
    const snapshot = health(healthCommit)
    mutateHealth?.(snapshot)
    await fs.writeFile(healthFile, JSON.stringify(snapshot))
    try {
      const args = [
        verifier,
        '--expected-commit', expectedCommit,
        '--expected-contract', expectedContract,
        '--uid', uid,
      ]
      if (skipLongTask) args.push('--skip-long-task')
      else args.push('--after', '2026-08-05T06:00:00Z')
      const result = await exec('bash', args, {
        env: {
          ...process.env,
          LIMACTL: path.join(bin, 'limactl'),
          CURL_BIN: path.join(bin, 'curl'),
          UNAME_BIN: path.join(bin, 'uname'),
          H_TEST_HEALTH_FILE: healthFile,
          H_TEST_LIMACTL_LOG: logFile,
          H_TEST_GUARD_FAIL: guardFail ? '1' : '0',
          H_TEST_B3_FAIL: b3Fail ? '1' : '0',
        },
      })
      return { code: 0, stdout: String(result.stdout || ''), stderr: '', log: await fs.readFile(logFile, 'utf8') }
    } catch (error) {
      return {
        code: error.code,
        stdout: String(error.stdout || ''),
        stderr: String(error.stderr || ''),
        log: await fs.readFile(logFile, 'utf8'),
      }
    }
  }

  const guardBlocked = await run({ guardFail: true })
  assert.notEqual(guardBlocked.code, 0)
  assert.match(guardBlocked.stderr, /active guard injected failure/)
  assert.doesNotMatch(guardBlocked.log, /verify-b3-long-task/)

  const healthBlocked = await run({ healthCommit: '1111111111111111111111111111111111111111' })
  assert.notEqual(healthBlocked.code, 0)
  assert.match(healthBlocked.stderr, /deploy_commit/)
  assert.doesNotMatch(healthBlocked.log, /verify-b3-long-task/)

  const missingKey = await run({ mutateHealth: (snapshot) => { delete snapshot.queueDepthTotal } })
  assert.notEqual(missingKey.code, 0)
  assert.match(missingKey.stderr, /missing health keys: queueDepthTotal/)
  assert.doesNotMatch(missingKey.stderr, /health values invalid/)
  assert.doesNotMatch(missingKey.log, /verify-b3-long-task/)

  const invalidValue = await run({ mutateHealth: (snapshot) => { snapshot.queueDepthTotal = 1 } })
  assert.notEqual(invalidValue.code, 0)
  assert.match(invalidValue.stderr, /health values invalid: queue_idle/)
  assert.doesNotMatch(invalidValue.stderr, /missing health keys/)
  assert.doesNotMatch(invalidValue.log, /verify-b3-long-task/)

  const b3Blocked = await run({ b3Fail: true })
  assert.notEqual(b3Blocked.code, 0)
  assert.match(b3Blocked.stderr, /b3 injected failure/)

  const partial = await run({ skipLongTask: true })
  assert.equal(partial.code, 0, partial.stderr)
  const partialPayload = JSON.parse(partial.stdout)
  assert.equal(partialPayload.ok, false)
  assert.equal(partialPayload.status, 'partial')
  assert.deepEqual(partialPayload.layersVerified, { activeState: true, health: true, longTask: false })
  assert.deepEqual(partialPayload.longTask, {
    skipped: true,
    reason: 'explicit --skip-long-task; active-state and health layers only',
  })
  assert.doesNotMatch(partial.log, /verify-b3-long-task/)

  const passed = await run()
  assert.equal(passed.code, 0, passed.stderr)
  assert.match(passed.stdout, /"ok": true/)
  assert.match(passed.stdout, /"status": "complete"/)
  assert.match(passed.stdout, /"commitRef": "2eb827dd8aaa"/)
  assert.match(passed.log, /verify-b3-long-task\.mjs/)
})

test('Mini B2 升级 dry-run 真跑十项新快照，逐项失败且全通过时才放行', async () => {
  const preflight = path.join(root, 'deploy/lima/preflight-mini-b2-upgrade.sh')
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-b2-upgrade-preflight-'))
  const bin = path.join(temp, 'bin')
  const miniFile = path.join(temp, 'mini-health.json')
  const logFile = path.join(temp, 'commands.log')
  const sentinel = path.join(temp, 'side-effect')
  const stateRoot = path.join(temp, 'state')
  const appRoot = path.join(temp, 'app')
  const targetSourceRoot = path.join(temp, 'target-source')
  const envFile = path.join(stateRoot, 'config/mini-b2.env')
  const expectedCommit = '1d5ccc53872ccd3cb642b468831bf2f58cc7aeb9'
  const targetAppId = 'cli_target'
  const targetUid = 'u-target'
  const ownerAppId = 'cli_owner'
  const controlToken = 'test-control-token-must-never-appear-0123456789'
  const durableKeys = [
    'GROK_CWD', 'GROK_SESSION_MAP', 'GROK_MSG_DEDUPE', 'H_GREETING_STATE', 'ROLE_STICKY_FILE',
    'EVOLVE_ROOT', 'H_SQLITE_STATE_FILE', 'H_SQLITE_BACKUP_DIR', 'H_SQLITE_MAINT_STATUS_FILE',
    'H_DELIVERY_OUTBOX_ROOT', 'H_FOLLOW_UP_ROOT', 'H_RUNNER_RPC_ROOT', 'H_BASE_INTAKE_STATE_FILE',
    'H_PROACTIVE_ACCEPTANCE_REQUEST_FILE', 'H_PROACTIVE_ACCEPTANCE_RESULT_FILE',
    'H_EVOLVE_CARD_ACCEPTANCE_REQUEST_FILE', 'H_EVOLVE_CARD_ACCEPTANCE_RESULT_FILE',
  ]
  await fs.mkdir(bin, { recursive: true })
  await fs.mkdir(path.join(stateRoot, 'config'), { recursive: true })
  await fs.mkdir(path.join(appRoot, 'deploy/lima'), { recursive: true })
  await fs.mkdir(path.join(targetSourceRoot, 'deploy/lima'), { recursive: true })
  // 双源对撞比的是【升级目标】的 renderer，不是活动 VM 里那份，所以桩要放在目标源目录下。
  const writeTargetRenderer = async (broken = false) => {
    const dest = path.join(targetSourceRoot, 'deploy/lima/render-mini-b2-env.mjs')
    if (broken) await fs.writeFile(dest, "throw new Error('injected renderer failure')\n")
    else await fs.copyFile(path.join(root, 'deploy/lima/render-mini-b2-env.mjs'), dest)
  }
  await fs.writeFile(path.join(bin, 'uname'), '#!/bin/sh\necho Darwin\n', { mode: 0o755 })
  await fs.writeFile(path.join(bin, 'curl'), [
    '#!/bin/sh',
    'for arg in "$@"; do last=$arg; done',
    'printf "curl %s\\n" "$last" >> "$H_TEST_COMMAND_LOG"',
    '[ "${H_TEST_CURL_FAIL:-0}" = 1 ] && exit 7',
    'cat "$H_TEST_MINI_HEALTH"',
  ].join('\n'), { mode: 0o755 })
  await fs.writeFile(path.join(bin, 'limactl'), [
    '#!/bin/sh',
    'printf "limactl %s\\n" "$*" >> "$H_TEST_COMMAND_LOG"',
    '[ "$1" = shell ] || exit 64',
    'shift 3',
    'exec "$@"',
  ].join('\n'), { mode: 0o755 })

  let controlMode = 'ok'
  let controlUsers = []
  let placement = null
  let controlHits = []
  const control = http.createServer((req, res) => {
    controlHits.push(req.url || '')
    const authorized = req.headers.authorization === `Bearer ${controlToken}`
    res.setHeader('Content-Type', 'application/json')
    if (!authorized) {
      res.statusCode = 401
      res.end(JSON.stringify({ ok: false, error: 'unauthorized' }))
      return
    }
    if (controlMode !== 'ok') {
      res.statusCode = 503
      res.end(JSON.stringify({ ok: false, error: 'injected unavailable' }))
      return
    }
    if (req.url === '/internal/users') {
      res.end(JSON.stringify({ ok: true, users: controlUsers }))
      return
    }
    if (req.url?.startsWith('/internal/app-placement?')) {
      res.end(JSON.stringify({ ok: true, ...placement }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ ok: false, error: 'not found' }))
  })
  const controlPort = await new Promise((resolve, reject) => {
    control.once('error', reject)
    control.listen(0, '127.0.0.1', () => resolve(control.address().port))
  })
  const controlUrl = `http://127.0.0.1:${controlPort}`

  const baseMini = () => ({
    ok: true,
    connected: true,
    executionSite: 'mini',
    queueDepthTotal: 0,
    activeSessions: 0,
    liveGrokSessions: 0,
    deploy: { commit: expectedCommit, dirty: false },
    deliveryOutbox: { pending: 0, retrying: 0 },
    runnerWorker: { connected: true, registeredApps: 1, pending: 0, active: 0, children: 0, leases: 0 },
    orphanRecovery: { total: 0 },
    followUps: { pending: 0, applied: 0 },
    runnerRpc: { running: 0, inflight: 0 },
    workConcurrency: { active: 0, waiting: 0 },
    apps: {
      [targetAppId]: { uid: targetUid, connected: true, lastError: null, executionSite: 'mini' },
    },
  })
  const baseControlUsers = () => [
    { uid: targetUid, appId: targetAppId, active: true, executionSite: 'mini' },
    { uid: 'u-owner', appId: ownerAppId, active: true, executionSite: 'dev198' },
    { uid: 'u-colleague', appId: 'cli_colleague', active: true, executionSite: 'dev198' },
  ]
  const basePlacement = () => ({
    uid: targetUid,
    site: 'mini',
    lease: { appId: targetAppId, site: 'mini', expiresAt: '2026-08-05T08:30:00Z' },
  })

  const writeGuestFixture = async ({ missingKey = '', outsideKey = '', envMode = 0o600, metaCommit = expectedCommit } = {}) => {
    const workspace = path.join(stateRoot, 'workspace')
    const env = durableKeys
      .filter((key) => key !== missingKey)
      .map((key) => `${key}=${key === outsideKey ? '/opt/h-platform/app/workspace' : `${workspace}/${key.toLowerCase()}`}`)
    env.push(`H_CONTROL_URL=${controlUrl}`)
    env.push(`H_CONTROL_TOKEN=${controlToken}`)
    await fs.writeFile(envFile, `${env.join('\n')}\n`, { mode: envMode })
    await fs.chmod(envFile, envMode)
    await fs.writeFile(path.join(appRoot, '.deploy-meta.json'), JSON.stringify({ commit: metaCommit, dirty: false }))
  }

  const run = async (mutate = () => {}, { script = preflight } = {}) => {
    const mini = baseMini()
    const state = {
      mini,
      controlUsers: baseControlUsers(),
      placement: basePlacement(),
      controlMode: 'ok',
      curlFail: false,
      brokenRenderer: false,
      guest: {},
    }
    mutate(state)
    controlMode = state.controlMode
    controlUsers = state.controlUsers
    placement = state.placement
    controlHits = []
    await writeTargetRenderer(state.brokenRenderer)
    await writeGuestFixture(state.guest)
    await fs.writeFile(miniFile, JSON.stringify(mini))
    await fs.writeFile(logFile, '')
    await fs.rm(sentinel, { force: true })
    const args = [
      script,
      '--expected-commit', expectedCommit,
      '--target-app-id', targetAppId,
      '--target-uid', targetUid,
      '--owner-app-id', ownerAppId,
      '--target-source-root', targetSourceRoot,
    ]
    try {
      const result = await exec('bash', [
        '-c',
        'set -e; bash "$1" "${@:2}"; printf reached > "$H_TEST_SENTINEL"',
        'preflight-test', ...args,
      ], {
        env: {
          ...process.env,
          LIMACTL: path.join(bin, 'limactl'),
          CURL_BIN: path.join(bin, 'curl'),
          UNAME_BIN: path.join(bin, 'uname'),
          H_TEST_MINI_HEALTH: miniFile,
          H_TEST_COMMAND_LOG: logFile,
          H_TEST_SENTINEL: sentinel,
          H_TEST_CURL_FAIL: state.curlFail ? '1' : '0',
          H_B2_STATE_ROOT: stateRoot,
          H_B2_APP_ROOT: appRoot,
          H_B2_NODE_BIN: process.execPath,
        },
      })
      const stdout = String(result.stdout || '')
      const stderr = String(result.stderr || '')
      return {
        code: 0,
        payload: JSON.parse(stdout || '{}'),
        stdout,
        stderr,
        sideEffect: true,
        log: await fs.readFile(logFile, 'utf8'),
        controlHits: [...controlHits],
      }
    } catch (error) {
      let sideEffect = true
      try { await fs.access(sentinel) } catch { sideEffect = false }
      const stdout = String(error.stdout || '')
      const stderr = String(error.stderr || '')
      return {
        code: error.code,
        payload: JSON.parse(stdout || '{}'),
        stdout,
        stderr,
        sideEffect,
        log: await fs.readFile(logFile, 'utf8'),
        controlHits: [...controlHits],
      }
    }
  }

  try {
    const failures = [
      ['criterion01_mini_health', ({ mini }) => { mini.ok = false }, /mini health ok/],
      ['criterion02_target_bot_unique', ({ mini }) => { mini.apps[targetAppId].connected = false }, /target connected/],
      ['criterion03_execution_idle', ({ mini }) => { mini.queueDepthTotal = 1 }, /queueDepthTotal/],
      ['criterion04_delivery_outbox_idle', ({ mini }) => { mini.deliveryOutbox.pending = 1 }, /deliveryOutbox\.pending/],
      ['criterion05_runner_idle', ({ mini }) => { mini.runnerWorker.active = 1 }, /runnerWorker\.active/],
      ['criterion06_orphan_recovery_empty', ({ mini }) => { mini.orphanRecovery.total = 1 }, /orphanRecovery\.total/],
      ['criterion07_placement_unique', (state) => { state.controlUsers[0].executionSite = 'dev198' }, /Mini health apps vs control mini apps/],
      ['criterion08_deploy_meta_truth', (state) => { state.guest.metaCommit = '1111111111111111111111111111111111111111' }, /guest deploy commit/],
      ['criterion09_durable_state_paths', (state) => { state.guest.outsideKey = 'GROK_CWD' }, /durable keys outside workspace/],
      ['criterion10_no_pending_user_work', ({ mini }) => { mini.followUps.pending = 1 }, /followUps\.pending/],
    ]
    for (const [criterion, mutate, message] of failures) {
      const result = await run(mutate)
      assert.notEqual(result.code, 0, `${criterion} 失败时 preflight 仍返回成功`)
      assert.equal(result.payload.ok, false)
      assert.equal(result.payload.criteria[criterion].ok, false)
      assert.match(result.payload.criteria[criterion].errors.join('\n'), message)
      assert.equal(result.sideEffect, false, `${criterion} 失败后仍触达闸门后哨兵`)
      assert.doesNotMatch(result.log, /\b(?:start|stop|restart|launchctl|cutover|rollback)\b/)
      assert.doesNotMatch(`${result.stdout}\n${result.stderr}\n${result.log}`, new RegExp(controlToken))
    }

    for (const [label, mutate, message] of [
      ['guest-env-missing-key', (state) => { state.guest.missingKey = 'GROK_CWD' }, /durable key missing list/],
      ['guest-env-mode', (state) => { state.guest.envMode = 0o644 }, /mini-b2\.env mode/],
      ['control-response-not-ok', (state) => { state.controlMode = 'unavailable' }, /control snapshot unavailable: response_not_ok/],
    ]) {
      const result = await run(mutate)
      assert.notEqual(result.code, 0, `${label} 未被 Guest 真执行链路拦截`)
      assert.match(JSON.stringify(result.payload.criteria), message, `${label} 未精确点名`)
      assert.doesNotMatch(`${result.stdout}\n${result.stderr}\n${result.log}`, new RegExp(controlToken))
    }

    const snapshotUnavailable = await run((state) => { state.curlFail = true })
    assert.notEqual(snapshotUnavailable.code, 0)
    assert.deepEqual(
      snapshotUnavailable.payload.criteria.criterion01_mini_health.errors,
      ['mini health snapshot unavailable: exit 7'],
    )
    assert.equal(snapshotUnavailable.payload.snapshotExitCodes.miniHealth, 7)

    // 目标 renderer 跑不起来，必须报「取不到」而不是「两源不一致」——空的 renderer 集合
    // 会让 checkerOnly 变成全部 17 个键，读起来像目标版本一个都不钉。
    const rendererUnavailable = await run((state) => { state.brokenRenderer = true })
    assert.notEqual(rendererUnavailable.code, 0)
    const c9 = rendererUnavailable.payload.criteria.criterion09_durable_state_paths
    assert.equal(c9.ok, false)
    assert.match(c9.errors.join('\n'), /target renderer snapshot unavailable: exit [1-9]/)
    assert.doesNotMatch(c9.errors.join('\n'), /durable checker\/renderer key mismatch/)
    assert.notEqual(rendererUnavailable.payload.snapshotExitCodes.targetRenderer, 0)

    const source = await fs.readFile(preflight, 'utf8')
    const degradedSource = source.replace(
      "    'GROK_CWD', 'GROK_SESSION_MAP'",
      "    'GROK_SESSION_MAP'",
    )
    assert.notEqual(degradedSource, source, '未能构造 checker 键表退化版本')
    const degraded = path.join(temp, 'preflight-missing-checker-key.sh')
    await fs.writeFile(degraded, degradedSource, { mode: 0o755 })
    await fs.copyFile(
      path.join(root, 'deploy/lima/resolve-node-bin.sh'),
      path.join(temp, 'resolve-node-bin.sh'),
    )
    await fs.chmod(path.join(temp, 'resolve-node-bin.sh'), 0o755)
    const dualSourceBlocked = await run(() => {}, { script: degraded })
    assert.notEqual(dualSourceBlocked.code, 0, 'criterion09 dual-source mismatch was not detected')
    assert.match(
      dualSourceBlocked.payload.criteria.criterion09_durable_state_paths.errors.join('\n'),
      /durable checker\/renderer key mismatch: checkerOnly= rendererOnly=GROK_CWD/,
    )

    const passed = await run()
    assert.equal(passed.code, 0, passed.stderr)
    assert.equal(passed.payload.ok, true)
    assert.equal(Object.keys(passed.payload.criteria).length, 10)
    assert.equal(Object.values(passed.payload.criteria).every((entry) => entry.ok), true)
    assert.equal(passed.payload.criteria.criterion09_durable_state_paths.current.checkerCount, 17)
    assert.equal(passed.payload.criteria.criterion09_durable_state_paths.current.rendererCount, 17)
    assert.deepEqual(passed.payload.snapshotExitCodes, { miniHealth: 0, guestAndControl: 0, targetRenderer: 0 })
    assert.equal(passed.sideEffect, true)
    assert.match(passed.log, /curl http:\/\/127\.0\.0\.1:18775\/healthz/)
    assert.match(passed.log, /limactl shell h-b2 -- bash -s --/)
    assert.deepEqual(controlHits.sort(), [
      `/internal/app-placement?appId=${targetAppId}`,
      '/internal/users',
    ].sort())
    assert.doesNotMatch(`${passed.stdout}\n${passed.stderr}\n${passed.log}`, new RegExp(controlToken))
  } finally {
    await new Promise((resolve) => control.close(resolve))
  }
})

test('升级 preflight 整个调用图只读，且回滚包记录两个 B2 LaunchAgent 状态', async () => {
  const preflight = await fs.readFile(path.join(root, 'deploy/lima/preflight-mini-b2-upgrade.sh'), 'utf8')
  const doc = await fs.readFile(path.join(root, 'docs/rollbacks/2026-08-05-mini-b2-upgrade-window.md'), 'utf8')
  assert.doesNotMatch(preflight, /systemctl --user (?:start|stop|restart)/)
  assert.doesNotMatch(preflight, /launchctl|cutover-mini-b2\.sh|rollback-mini-b2\.sh|sync-mini-b2-state/)
  assert.doesNotMatch(preflight, /dev198-health-url|DEV198_HEALTH_URL/)
  assert.match(preflight, /\/internal\/users/)
  // 防回归：持久键双源必须比【升级目标】的 renderer。指回 $APP_ROOT 就是比活动 VM 里
  // 那份——正是它要替换掉的版本，这条判据会在升级前恒红（2026-08-05 首次真机 dry-run）。
  assert.match(preflight, /--target-source-root/)
  assert.match(preflight, /TARGET_RENDERER="\$TARGET_SOURCE_ROOT\/deploy\/lima\/render-mini-b2-env\.mjs"/)
  assert.doesNotMatch(preflight, /\$APP_ROOT\/deploy\/lima\/render-mini-b2-env\.mjs/)
  assert.doesNotMatch(doc, /--dev198-health-url/)
  assert.match(doc, /com\.hplatform\.mini-b2-health\.plist/)
  assert.match(doc, /com\.hplatform\.mini-b2-lima\.plist/)
  assert.match(doc, /mini-b2-lima`：回迁原生和重新割接期间都应保持 \*\*enabled \+ loaded\*\*/)
  assert.match(doc, /mini-b2-health`：回迁原生后应为 \*\*disabled \+ unloaded\*\*/)
  assert.match(doc, /重新割接到 VM 后应为 \*\*enabled \+ loaded\*\*/)
})

test('已割接态验证器只读，不得包含任何服务启动、停止或割接动作', async () => {
  const guard = await fs.readFile(path.join(root, 'deploy/lima/assert-mini-b2-active-state.sh'), 'utf8')
  const verifier = await fs.readFile(path.join(root, 'deploy/lima/verify-mini-b2-active.sh'), 'utf8')
  assert.match(guard, /len\(keys\)/)
  assert.doesNotMatch(guard, /durable=17/)
  assert.match(verifier, /assert-mini-b2-active-state\.sh/)
  assert.match(verifier, /verify-b3-long-task\.mjs/)
  assert.match(verifier, /--threshold-ms 120000/)
  assert.doesNotMatch(verifier, /systemctl --user (?:start|stop|restart)/)
  assert.doesNotMatch(verifier, /launchctl/)
  assert.doesNotMatch(verifier, /cutover-mini-b2\.sh|rollback-mini-b2\.sh/)
})

test('deploy/lima 不再存在依赖 set -e 的空 shell 取反闸门', async () => {
  const directory = path.join(root, 'deploy/lima')
  const files = (await fs.readdir(directory)).filter((name) => name.endsWith('.sh'))
  const hits = []
  for (const file of files) {
    const lines = (await fs.readFile(path.join(directory, file), 'utf8')).split('\n')
    lines.forEach((line, index) => {
      if (/^\s*!\s/.test(line)) hits.push({ file, line: index + 1, text: line.trim() })
    })
  }
  assert.equal(hits.length, 4, `deploy/lima shell 取反命中数异常：${JSON.stringify(hits)}`)
  assert.deepEqual(
    hits.filter(({ text }) => /systemctl --user is-active|grep -[F]?q/.test(text)),
    [],
    `仍有空闸门：${JSON.stringify(hits)}`,
  )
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
  assert.match(forward, /ControlMaster=no/)
  assert.match(forward, /ControlPath=none/)
  assert.match(forward, /ExitOnForwardFailure=yes/)
})

test('正式割接先停原生再静止同步，回滚先停 VM 再恢复原生', async () => {
  const cutover = await fs.readFile(path.join(root, 'deploy/lima/cutover-mini-b2.sh'), 'utf8')
  const rollback = await fs.readFile(path.join(root, 'deploy/lima/rollback-mini-b2.sh'), 'utf8')
  const reverseSync = await fs.readFile(path.join(root, 'deploy/lima/sync-mini-b2-state-back.sh'), 'utf8')
  const stopNative = cutover.indexOf('launchctl bootout "gui/$UID_VALUE/$label"')
  const waitNative = cutover.indexOf('wait_launchd_unloaded "$label"')
  const syncState = cutover.indexOf('sync-mini-b2-state.sh" quiesced')
  const startGuest = cutover.indexOf('systemctl --user start h-mini-b2-runner.service')
  const cutoverEnvCheck = cutover.indexOf('assert-mini-b2-window-env.sh')
  const verifyShadow = cutover.indexOf('verify-mini-b2-shadow.sh" >/dev/null')
  assert.ok(stopNative >= 0 && waitNative > stopNative && syncState > waitNative && startGuest > syncState)
  assert.ok(cutoverEnvCheck >= 0 && verifyShadow > cutoverEnvCheck && stopNative > cutoverEnvCheck)
  assert.match(cutover, /--confirm-cutover/)
  assert.match(cutover, /H_B2_ROLLBACK_DIR is required/)
  assert.match(cutover, /SOURCE_ROOT=\$\{PROJECT_ROOT:-\}/)
  assert.match(cutover, /PROJECT_ROOT is required/)
  assert.doesNotMatch(cutover, /SOURCE_ROOT=\$\{PROJECT_ROOT:-"\$HOME\/local\/h-platform-mini-bot"\}/)
  const stopGuest = rollback.indexOf('systemctl --user stop h-mini-b2-bridge.service')
  const rollbackEnvCheck = rollback.indexOf('assert-mini-b2-window-env.sh')
  const stopHealth = rollback.indexOf('\nstop_health_forward\n', rollbackEnvCheck)
  const syncBack = rollback.lastIndexOf('sync-mini-b2-state-back.sh"')
  const restoreMemory = rollback.lastIndexOf('scripts/ai-memory-provision-macos.sh')
  const restoreNative = rollback.lastIndexOf('"$SOURCE_ROOT/deploy/launchd/install-mini-bot.sh"')
  assert.ok(stopGuest >= 0 && syncBack > stopGuest && restoreMemory > syncBack && restoreNative > restoreMemory)
  assert.ok(rollbackEnvCheck >= 0 && stopHealth > rollbackEnvCheck && stopGuest > rollbackEnvCheck)
  assert.match(rollback, /--confirm-rollback/)
  assert.match(rollback, /SOURCE_ROOT=\$\{PROJECT_ROOT:-\}/)
  assert.match(rollback, /PROJECT_ROOT is required/)
  assert.doesNotMatch(rollback, /SOURCE_ROOT=\$\{PROJECT_ROOT:-"\$HOME\/local\/h-platform-mini-bot"\}/)
  assert.match(
    rollback,
    /PROJECT_ROOT="\$NATIVE_ROOT" \\\n\s+H_B2_NODE_RESOLVER="\$SOURCE_ROOT\/deploy\/lima\/resolve-node-bin\.sh" \\\n\s+NODE_BIN="\$NODE_BIN" \\\n\s+"\$SOURCE_ROOT\/deploy\/launchd\/install-mini-bot\.sh"/,
  )
  assert.match(rollback, /"\$SOURCE_ROOT\/scripts\/ai-memory-provision-macos\.sh"/)
  assert.match(rollback, /H_B2_ROLLBACK_DIR is required/)
  assert.match(rollback, /systemctl --user stop h-mini-b2-bridge\.service h-mini-b2-runner\.service \|\| true/)
  assert.match(rollback, /stop_health_forward/)
  assert.match(rollback, /-O cancel/)
  assert.match(rollback, /health port \$HEALTH_PORT is still occupied after tunnel shutdown/)
  assert.match(rollback, /rollback dir must stay outside source root/)
  assert.match(rollback, /no runtime state has been changed/)
  assert.match(cutover, /no runtime state has been changed/)
  assert.match(reverseSync, /h-mini-b2-bridge\.service/)
  assert.match(reverseSync, /h-mini-b2-runner\.service/)
  assert.match(reverseSync, /VM users\.json missing before reverse sync/)
  assert.match(reverseSync, /VM users\.json missing from archive/)
  assert.match(reverseSync, /rollback dir must stay outside source root/)
  assert.match(reverseSync, /vm-state-pre-rollback\.tar\.gz/)
  assert.match(reverseSync, /rsync -a --delete "\$TMP\/state\/users\/" "\$NATIVE_ROOT\/data\/users\/"/)
  assert.match(reverseSync, /config\.mini\.toml/)
  assert.match(reverseSync, /reverse-sync-completed-at\.txt/)
})

test('macOS ai-memory provision 对 launchd 瞬时 bootstrap 失败做有界重试', async () => {
  const provision = await fs.readFile(path.join(root, 'scripts/ai-memory-provision-macos.sh'), 'utf8')
  assert.match(provision, /bootstrap_job\(\)/)
  assert.match(provision, /while \[ "\$i" -lt 20 \]/)
  assert.match(provision, /launchctl enable "\$TARGET"/)
  assert.match(provision, /launchctl kickstart "\$TARGET"/)
})

test('回滚的健康端口闸门必须拦住活监听、同时忽略 TIME_WAIT 残留', async () => {
  const rollback = await fs.readFile(path.join(root, 'deploy/lima/rollback-mini-b2.sh'), 'utf8')
  const probeSource = rollback.split('health_port_is_free() {')[1]?.split("<<'PY'\n")[1]?.split('\nPY\n')[0]
  assert.ok(probeSource && probeSource.includes('bind('), '未能从 rollback 脚本中提取端口探针')

  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-b2-port-'))
  const probePath = path.join(temp, 'probe.py')
  await fs.writeFile(probePath, probeSource)
  // 锚：不带 SO_REUSEADDR 的裸 bind。用它证明「TIME_WAIT 确实存在」，
  // 否则下面那条断言会在压根没有 TIME_WAIT 时空洞通过。
  const barePath = path.join(temp, 'bare.py')
  await fs.writeFile(barePath, [
    'import socket,sys',
    'sock=socket.socket()',
    'try:',
    '    sock.bind(("127.0.0.1", int(sys.argv[1])))',
    'except OSError:',
    '    raise SystemExit(1)',
    'finally:',
    '    sock.close()',
  ].join('\n'))
  const run = async (script, port) => {
    try {
      await exec('python3', [script, String(port)])
      return 'free'
    } catch {
      return 'occupied'
    }
  }
  const listenOn = (server) => new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })

  // ① 真实活监听必须判占用——漏放的话回滚会在隧道还持有端口时继续走下去
  const live = net.createServer()
  const livePort = await listenOn(live)
  assert.equal(await run(probePath, livePort), 'occupied', '活监听被判为端口空闲')
  await new Promise((resolve) => live.close(resolve))

  // ② 服务端先关的连接会在本地端口留下 TIME_WAIT（2*MSL，macOS 达 30s，
  //    远长于闸门 10s 的重试窗口）；必须判空闲，否则回滚被假故障中断
  const graceful = net.createServer((socket) => socket.end())
  const twPort = await listenOn(graceful)
  await new Promise((resolve, reject) => {
    const client = net.connect(twPort, '127.0.0.1')
    client.on('close', resolve)
    client.on('error', reject)
  })
  await new Promise((resolve) => graceful.close(resolve))
  assert.equal(await run(barePath, twPort), 'occupied', 'TIME_WAIT 未形成，本用例无效')
  assert.equal(await run(probePath, twPort), 'free', 'TIME_WAIT 残留被误判为端口占用')
})

test('反向回迁的服务停止闸门必须真的拒绝执行，而不只是写着服务名', async () => {
  const script = await fs.readFile(path.join(root, 'deploy/lima/sync-mini-b2-state-back.sh'), 'utf8')
  const guest = script.split("<<'GUEST'\n")[1]?.split('\nGUEST\n')[0]
  assert.ok(guest && guest.includes('is-active'), '未能从脚本中提取 guest 代码块')

  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-b2-guard-'))
  const guestPath = path.join(temp, 'guest.sh')
  await fs.writeFile(guestPath, guest)

  // systemctl 桩：is-active 对 activeUnit 返回 0（在跑），其余返回 3（已停）；list-units 无输出
  const stubFor = async (activeUnit) => {
    const dir = path.join(temp, `bin-${activeUnit || 'none'}`)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, 'systemctl'), [
      '#!/bin/sh',
      'for arg in "$@"; do',
      `  [ "$arg" = "${activeUnit}" ] && exit 0`,
      'done',
      'case "$*" in *is-active*) exit 3 ;; esac',
      'exit 0',
    ].join('\n'), { mode: 0o755 })
    return `${dir}:${process.env.PATH}`
  }

  const stateRoot = path.join(temp, 'state')
  await fs.mkdir(path.join(stateRoot, 'config'), { recursive: true })
  for (const directory of ['users', 'memory', 'shared', 'orgs', 'workspace']) {
    await fs.mkdir(path.join(stateRoot, directory), { recursive: true })
  }
  await fs.writeFile(path.join(stateRoot, 'config/users.json'), '{"users":[]}')

  const run = async (activeUnit, archive) => {
    try {
      await exec('bash', [guestPath, 'apply', stateRoot, archive], { env: { ...process.env, PATH: await stubFor(activeUnit) } })
      return { code: 0, stderr: '' }
    } catch (error) {
      return { code: error.code, stderr: String(error.stderr || '') }
    }
  }

  // 负向：bridge / runner 任一仍在跑，必须非零退出且不产出归档
  for (const unit of ['h-mini-b2-bridge.service', 'h-mini-b2-runner.service']) {
    const archive = path.join(temp, `blocked-${unit}.tar.gz`)
    const result = await run(unit, archive)
    assert.notEqual(result.code, 0, `${unit} 仍在跑却放行了反向回迁`)
    assert.match(result.stderr, /must be stopped before reverse sync/)
    await assert.rejects(() => fs.access(archive), `${unit} 仍在跑却已导出 VM 状态`)
  }

  // 正向锚：全部已停时必须真的跑通并产出归档，证明闸门不是恒失败
  const passArchive = path.join(temp, 'allowed.tar.gz')
  const passed = await run('', passArchive)
  assert.equal(passed.code, 0, `服务全停时反向回迁被误拦：${passed.stderr}`)
  assert.equal((await fs.stat(passArchive)).size > 0, true)
})

test('正反状态同步 check-only 真跑传输与解包，失败或成功都不改运行状态', async () => {
  const forward = path.join(root, 'deploy/lima/sync-mini-b2-state.sh')
  const reverse = path.join(root, 'deploy/lima/sync-mini-b2-state-back.sh')
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-b2-sync-preflight-'))
  const bin = path.join(temp, 'bin')
  const nativeRoot = path.join(temp, 'native')
  const stateRoot = path.join(temp, 'guest-state')
  const rollbackDir = path.join(temp, 'rollback')
  const commandLog = path.join(temp, 'commands.log')
  await fs.mkdir(bin, { recursive: true })
  await fs.mkdir(path.join(nativeRoot, 'data/users'), { recursive: true })
  for (const directory of ['memory', 'shared', 'orgs', 'workspace']) {
    await fs.mkdir(path.join(nativeRoot, directory), { recursive: true })
    await fs.writeFile(path.join(nativeRoot, directory, 'native-sentinel'), `${directory}-native\n`)
  }
  await fs.writeFile(path.join(nativeRoot, 'data/users/u.json'), '{}\n')
  await fs.writeFile(path.join(nativeRoot, 'data/users.json'), '{"users":[]}\n')
  await fs.mkdir(path.join(rollbackDir, 'evidence'), { recursive: true })
  await fs.mkdir(stateRoot, { recursive: true })
  await fs.writeFile(path.join(stateRoot, 'runtime-sentinel'), 'guest-runtime\n')
  await fs.writeFile(path.join(bin, 'tar'), [
    '#!/usr/bin/env bash',
    'args=()',
    'for arg in "$@"; do',
    '  case "$arg" in --touch|--no-same-owner|--no-same-permissions) ;; *) args+=("$arg") ;; esac',
    'done',
    'exec /usr/bin/tar "${args[@]}"',
  ].join('\n'), { mode: 0o755 })
  await fs.writeFile(path.join(bin, 'rsync'), [
    '#!/bin/sh',
    'case "$*" in *-an*) [ "${H_TEST_RSYNC_DRY_RUN_FAIL:-0}" = 1 ] && exit 9 ;; esac',
    'exec /usr/bin/rsync "$@"',
  ].join('\n'), { mode: 0o755 })
  await fs.writeFile(path.join(bin, 'limactl'), [
    '#!/bin/sh',
    'printf "%s\\n" "$*" >> "$H_TEST_COMMAND_LOG"',
    'case "$1" in',
    '  copy)',
    '    source=$2; target=$3',
    '    case "$source" in *:*) source=${source#*:} ;; esac',
    '    case "$target" in *:*) target=${target#*:} ;; esac',
    '    cp "$source" "$target" ;;',
    '  shell)',
    '    shift 3',
    '    exec "$@" ;;',
    '  *) exit 64 ;;',
    'esac',
  ].join('\n'), { mode: 0o755 })
  const baseEnv = {
    ...process.env,
    LIMACTL: path.join(bin, 'limactl'),
    H_B2_NATIVE_ROOT: nativeRoot,
    H_B2_STATE_ROOT: stateRoot,
    H_B2_ROLLBACK_DIR: rollbackDir,
    H_TEST_COMMAND_LOG: commandLog,
    PATH: `${bin}:${process.env.PATH}`,
  }
  const run = async (script, args = [], envOverrides = {}) => {
    try {
      const result = await exec('bash', [script, ...args], { env: { ...baseEnv, ...envOverrides } })
      return { code: 0, stdout: String(result.stdout || ''), stderr: '' }
    } catch (error) {
      return { code: error.code, stdout: String(error.stdout || ''), stderr: String(error.stderr || '') }
    }
  }

  const forwardPassed = await run(forward, ['--check-only'])
  assert.equal(forwardPassed.code, 0, forwardPassed.stderr)
  assert.match(forwardPassed.stdout, /no runtime state has been changed/)
  assert.equal(await fs.readFile(path.join(stateRoot, 'runtime-sentinel'), 'utf8'), 'guest-runtime\n')
  await assert.rejects(() => fs.access(path.join(stateRoot, 'config/users.json')))

  await fs.rm(path.join(nativeRoot, 'data/users.json'))
  const forwardBlocked = await run(forward, ['--check-only'])
  assert.notEqual(forwardBlocked.code, 0)
  assert.match(forwardBlocked.stderr, /native users\.json missing/)
  assert.equal(await fs.readFile(path.join(stateRoot, 'runtime-sentinel'), 'utf8'), 'guest-runtime\n')
  await fs.writeFile(path.join(nativeRoot, 'data/users.json'), '{"users":[]}\n')

  await fs.mkdir(path.join(stateRoot, 'config'), { recursive: true })
  await fs.writeFile(path.join(stateRoot, 'config/users.json'), '{"users":[]}\n')
  for (const directory of ['users', 'memory', 'shared', 'orgs', 'workspace']) {
    await fs.mkdir(path.join(stateRoot, directory), { recursive: true })
    await fs.writeFile(path.join(stateRoot, directory, 'guest-sentinel'), `${directory}-guest\n`)
  }
  const reversePassed = await run(reverse, ['--check-only'])
  assert.equal(reversePassed.code, 0, reversePassed.stderr)
  assert.match(reversePassed.stdout, /no runtime state has been changed/)
  assert.equal(await fs.readFile(path.join(nativeRoot, 'memory/native-sentinel'), 'utf8'), 'memory-native\n')
  await assert.rejects(() => fs.access(path.join(nativeRoot, 'memory/guest-sentinel')))
  await assert.rejects(() => fs.access(path.join(rollbackDir, 'state')))
  await assert.rejects(() => fs.access(path.join(rollbackDir, 'evidence/vm-state-pre-rollback.sha256')))

  const reverseRejected = await run(reverse, ['--check-only'], { H_TEST_RSYNC_DRY_RUN_FAIL: '1' })
  assert.notEqual(reverseRejected.code, 0)
  assert.match(reverseRejected.stderr, /native users dry-run validation failed/)
  assert.doesNotMatch(reverseRejected.stderr, /VM users\.json missing/)
  assert.equal(await fs.readFile(path.join(nativeRoot, 'memory/native-sentinel'), 'utf8'), 'memory-native\n')
  await assert.rejects(() => fs.access(path.join(nativeRoot, 'memory/guest-sentinel')))

  await fs.rm(path.join(stateRoot, 'config/users.json'))
  const reverseBlocked = await run(reverse, ['--check-only'])
  assert.notEqual(reverseBlocked.code, 0)
  assert.match(reverseBlocked.stderr, /VM users\.json missing before reverse sync/)
  assert.equal(await fs.readFile(path.join(nativeRoot, 'memory/native-sentinel'), 'utf8'), 'memory-native\n')
  await assert.rejects(() => fs.access(path.join(nativeRoot, 'memory/guest-sentinel')))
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
