import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

test('Mini Bot LaunchAgent installer enforces owner/dev198 and user/native boundaries', async () => {
  const install = await fs.readFile(new URL('../deploy/launchd/install-mini-bot.sh', import.meta.url), 'utf8')
  assert.match(install, /H_EXECUTION_SITE must be mini/)
  assert.match(install, /H_APP_PLACEMENT_ENFORCE must be 1/)
  assert.match(install, /H_USER_SANDBOX_MODE must be native/)
  assert.match(install, /owner must remain fixed on dev198/)
  assert.match(install, /scripts\/run-entry-with-env\.mjs/)
  assert.match(install, /scripts\/write-deploy-meta\.mjs/)
  assert.match(install, /H_DEPLOY_COMMIT/)
  assert.match(install, /missing deploy metadata/)
  assert.match(install, /wait_unloaded/)
  assert.match(install, /bootstrap_job/)
  assert.ok(
    install.indexOf('launchctl enable "gui/$UID_VALUE/$RUNNER_LABEL"')
      < install.indexOf('bootstrap_job "$RUNNER_LABEL"'),
  )
  assert.ok(
    install.indexOf('launchctl enable "gui/$UID_VALUE/$BRIDGE_LABEL"')
      < install.indexOf('bootstrap_job "$BRIDGE_LABEL"'),
  )
  assert.ok(install.indexOf('runner worker socket not ready') < install.indexOf('BRIDGE_LABEL.plist'))
})

test('Mini Bot entry loader applies .env before importing path-bound modules', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'h-mini-env-'))
  const usersRoot = path.join(tempRoot, 'users')
  const envFile = path.join(tempRoot, '.env')
  await fs.writeFile(envFile, `H_USERS_ROOT=${usersRoot}\n`, { mode: 0o600 })

  const result = spawnSync(
    process.execPath,
    ['scripts/run-entry-with-env.mjs', 'test/fixtures/mini-env-profile-probe.mjs'],
    {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, H_ENV_FILE: envFile, H_USERS_ROOT: undefined },
      encoding: 'utf8',
    },
  )

  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout.trim()), { ok: true, root: usersRoot })
  await fs.rm(tempRoot, { recursive: true, force: true })
})

test('LaunchAgent 候选 plist 校验失败时保留现役 plist，且不触达 launchctl', async () => {
  const repoRoot = path.resolve(new URL('..', import.meta.url).pathname)
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-launchd-gate-'))
  const home = path.join(temp, 'home')
  const project = path.join(temp, 'project')
  const bin = path.join(temp, 'bin')
  const launchDir = path.join(home, 'Library/LaunchAgents')
  const actionLog = path.join(temp, 'launchctl.log')
  const nodeStub = path.join(bin, 'node')
  await fs.mkdir(bin, { recursive: true })
  await fs.mkdir(launchDir, { recursive: true })
  for (const file of [
    'bridge.mjs',
    'runner-worker.mjs',
    'scripts/run-entry-with-env.mjs',
    'scripts/write-deploy-meta.mjs',
    'node_modules/@larksuiteoapi/node-sdk/package.json',
  ]) {
    await fs.mkdir(path.dirname(path.join(project, file)), { recursive: true })
    await fs.writeFile(path.join(project, file), '{}\n')
  }
  await fs.writeFile(path.join(project, '.deploy-meta.json'), '{}\n')
  await fs.writeFile(path.join(project, '.env'), [
    'H_EXECUTION_SITE=mini',
    'H_APP_PLACEMENT_ENFORCE=1',
    'H_USER_SANDBOX_MODE=native',
    'H_OWNER_EXECUTION_SITE=dev198',
    'H_USER_MEMORY=0',
  ].join('\n') + '\n', { mode: 0o600 })
  await fs.chmod(path.join(project, '.env'), 0o600)
  await fs.writeFile(nodeStub, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  await fs.writeFile(path.join(bin, 'plutil'), '#!/bin/sh\necho injected invalid plist >&2\nexit 9\n', { mode: 0o755 })
  await fs.writeFile(path.join(bin, 'launchctl'), [
    '#!/bin/sh',
    'printf "%s\\n" "$*" >> "$H_TEST_ACTION_LOG"',
    'exit 0',
  ].join('\n'), { mode: 0o755 })
  for (const label of ['com.hplatform.mini-bot.runner', 'com.hplatform.mini-bot.bridge']) {
    await fs.writeFile(path.join(launchDir, `${label}.plist`), `${label}-live\n`)
  }

  const installResult = spawnSync('/bin/sh', [path.join(repoRoot, 'deploy/launchd/install-mini-bot.sh')], {
    env: {
      ...process.env,
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
      PROJECT_ROOT: project,
      H_B2_NODE_RESOLVER: path.join(repoRoot, 'deploy/lima/resolve-node-bin.sh'),
      H_B2_NODE_BIN: nodeStub,
      H_TEST_ACTION_LOG: actionLog,
    },
    encoding: 'utf8',
  })
  assert.notEqual(installResult.status, 0)
  assert.match(installResult.stderr, /generated plist is invalid/)
  assert.equal(
    await fs.readFile(path.join(launchDir, 'com.hplatform.mini-bot.runner.plist'), 'utf8'),
    'com.hplatform.mini-bot.runner-live\n',
  )
  assert.equal(
    await fs.readFile(path.join(launchDir, 'com.hplatform.mini-bot.bridge.plist'), 'utf8'),
    'com.hplatform.mini-bot.bridge-live\n',
  )
  await assert.rejects(() => fs.access(actionLog))

  const limactl = path.join(bin, 'limactl')
  await fs.writeFile(limactl, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  for (const label of ['com.hplatform.mini-b2-lima', 'com.hplatform.mini-b2-health']) {
    await fs.writeFile(path.join(launchDir, `${label}.plist`), `${label}-live\n`)
  }
  const hostResult = spawnSync('/bin/sh', [path.join(repoRoot, 'deploy/lima/install-mini-b2-host.sh')], {
    env: {
      ...process.env,
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
      PROJECT_ROOT: repoRoot,
      H_B2_HOST_ROOT: path.join(temp, 'host-root'),
      LIMACTL: limactl,
      H_TEST_ACTION_LOG: actionLog,
    },
    encoding: 'utf8',
  })
  assert.notEqual(hostResult.status, 0)
  assert.match(hostResult.stderr, /invalid Lima launch plist; existing host services unchanged/)
  assert.equal(
    await fs.readFile(path.join(launchDir, 'com.hplatform.mini-b2-lima.plist'), 'utf8'),
    'com.hplatform.mini-b2-lima-live\n',
  )
  assert.equal(
    await fs.readFile(path.join(launchDir, 'com.hplatform.mini-b2-health.plist'), 'utf8'),
    'com.hplatform.mini-b2-health-live\n',
  )
  await assert.rejects(() => fs.access(actionLog))
})

test('ai-memory 候选二进制版本不符时，macOS 与 Linux 安装器都保留现役二进制', async () => {
  const repoRoot = path.resolve(new URL('..', import.meta.url).pathname)
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-memory-binary-gate-'))
  const bin = path.join(temp, 'bin')
  const release = path.join(temp, 'release')
  const payload = path.join(temp, 'payload')
  const project = path.join(temp, 'project')
  const guestHome = path.join(temp, 'guest-home')
  await fs.mkdir(bin, { recursive: true })
  await fs.mkdir(release, { recursive: true })
  await fs.mkdir(payload, { recursive: true })
  await fs.mkdir(path.join(project, 'scripts'), { recursive: true })
  await fs.mkdir(path.join(guestHome, '.local/bin'), { recursive: true })
  await fs.writeFile(path.join(bin, 'uname'), [
    '#!/bin/sh',
    'case "$1" in -m) echo arm64 ;; -s) echo Darwin ;; *) echo Darwin ;; esac',
  ].join('\n'), { mode: 0o755 })
  const wrongBinary = path.join(payload, 'ai-memory')
  await fs.writeFile(wrongBinary, '#!/bin/sh\necho "ai-memory 0.0.0"\n', { mode: 0o755 })

  const makeAsset = async (asset) => {
    const archive = path.join(release, asset)
    const packed = spawnSync('tar', ['-C', payload, '-czf', archive, 'ai-memory'], { encoding: 'utf8' })
    assert.equal(packed.status, 0, packed.stderr)
    const checksum = spawnSync('shasum', ['-a', '256', archive], { encoding: 'utf8' })
    assert.equal(checksum.status, 0, checksum.stderr)
    const hash = checksum.stdout.trim().split(/\s+/)[0]
    await fs.writeFile(`${archive}.sha256`, `${hash}  ${asset}\n`)
  }
  await makeAsset('ai-memory-macos-aarch64.tar.gz')
  await makeAsset('ai-memory-linux-aarch64.tar.gz')

  const macDest = path.join(temp, 'mac-bin/ai-memory')
  await fs.mkdir(path.dirname(macDest), { recursive: true })
  await fs.writeFile(macDest, '#!/bin/sh\necho "ai-memory 1.13.0"\n', { mode: 0o755 })
  const macBefore = await fs.readFile(macDest, 'utf8')
  const macResult = spawnSync('/bin/sh', [path.join(repoRoot, 'deploy/launchd/install-ai-memory-macos.sh')], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TMPDIR: path.join(temp, 'tmp'),
      AI_MEMORY_RELEASE_DIR: release,
      H_AI_MEMORY_BIN: macDest,
    },
    encoding: 'utf8',
  })
  assert.notEqual(macResult.status, 0)
  assert.match(macResult.stderr, /版本不匹配，现有安装未修改/)
  assert.equal(await fs.readFile(macDest, 'utf8'), macBefore)

  await fs.writeFile(path.join(project, 'scripts/mini-github-fetch.sh'), [
    '#!/bin/sh',
    'source="$H_TEST_RELEASE_DIR/$(basename "$1")"',
    'cp "$source" "$2"',
  ].join('\n'), { mode: 0o755 })
  await fs.writeFile(path.join(bin, 'limactl'), [
    '#!/bin/sh',
    'case "$1" in',
    '  copy) target=${3#*:}; cp "$2" "$target" ;;',
    '  shell) shift 3; exec "$@" ;;',
    '  *) exit 64 ;;',
    'esac',
  ].join('\n'), { mode: 0o755 })
  const linuxDest = path.join(guestHome, '.local/bin/ai-memory')
  await fs.writeFile(linuxDest, '#!/bin/sh\necho "ai-memory 1.13.0"\n', { mode: 0o755 })
  const linuxBefore = await fs.readFile(linuxDest, 'utf8')
  const linuxResult = spawnSync('/bin/sh', [path.join(repoRoot, 'deploy/lima/install-ai-memory-linux.sh')], {
    env: {
      ...process.env,
      HOME: guestHome,
      PATH: `${bin}:${process.env.PATH}`,
      TMPDIR: path.join(temp, 'tmp'),
      PROJECT_ROOT: project,
      LIMACTL: path.join(bin, 'limactl'),
      H_TEST_RELEASE_DIR: release,
    },
    encoding: 'utf8',
  })
  assert.notEqual(linuxResult.status, 0)
  assert.match(linuxResult.stderr, /version mismatch; existing install unchanged/)
  assert.equal(await fs.readFile(linuxDest, 'utf8'), linuxBefore)
})

test('Mini Bot uninstall retains durable evidence', async () => {
  const uninstall = await fs.readFile(new URL('../deploy/launchd/uninstall-mini-bot.sh', import.meta.url), 'utf8')
  assert.doesNotMatch(uninstall, /rm -rf/)
  assert.match(uninstall, /task state and logs retained/)
})
