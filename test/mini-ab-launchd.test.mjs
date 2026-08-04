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

test('Mini Bot uninstall retains durable evidence', async () => {
  const uninstall = await fs.readFile(new URL('../deploy/launchd/uninstall-mini-bot.sh', import.meta.url), 'utf8')
  assert.doesNotMatch(uninstall, /rm -rf/)
  assert.match(uninstall, /task state and logs retained/)
})
