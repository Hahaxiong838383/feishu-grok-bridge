import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import test from 'node:test'

import { memoryProvisionScript, memoryServiceLabel } from '../lib/memory-provision.mjs'

test('Mini 使用 macOS 原生独立 ai-memory provisioner', async () => {
  assert.equal(memoryProvisionScript('/opt/h', 'darwin'), '/opt/h/scripts/ai-memory-provision-macos.sh')
  assert.equal(memoryProvisionScript('/opt/h', 'linux'), '/opt/h/scripts/ai-memory-provision.sh')
  assert.equal(memoryServiceLabel('u-test'), 'com.hplatform.memory.u-test')

  const script = await fs.readFile(new URL('../scripts/ai-memory-provision-macos.sh', import.meta.url), 'utf8')
  assert.match(script, /H_MEMORY_ROOT 必须位于当前用户 HOME 下/)
  assert.match(script, /config\.mini\.toml/)
  assert.match(script, /qwen3-embedding:0\.6b/)
  assert.match(script, /qwen3:4b/)
  assert.match(script, /AI_MEMORY_AUTH_TOKEN="\$\(cat/)
  assert.doesNotMatch(script, /Authorization = "Bearer \$\{?TOKEN/)
  assert.ok(script.indexOf('launchctl enable "$TARGET"') < script.lastIndexOf('bootstrap_job'))
  assert.match(script, /launchctl bootstrap "gui\/\$\(id -u\)" "\$PLIST"/)
  assert.match(script, /while \[ "\$i" -lt 20 \]/)
})

test('Mini 安装器要求先安装 ai-memory，卸载保留记忆数据', async () => {
  const install = await fs.readFile(new URL('../deploy/launchd/install-mini-bot.sh', import.meta.url), 'utf8')
  const binaryInstall = await fs.readFile(new URL('../deploy/launchd/install-ai-memory-macos.sh', import.meta.url), 'utf8')
  const githubFetch = await fs.readFile(new URL('../scripts/mini-github-fetch.sh', import.meta.url), 'utf8')
  const githubGit = await fs.readFile(new URL('../scripts/mini-github-git.sh', import.meta.url), 'utf8')
  const githubProxySetup = await fs.readFile(new URL('../scripts/configure-mini-github-proxy.sh', import.meta.url), 'utf8')
  const uninstall = await fs.readFile(new URL('../deploy/launchd/uninstall-mini-bot.sh', import.meta.url), 'utf8')
  assert.match(install, /H_USER_MEMORY requires executable ai-memory/)
  assert.match(install, /H_MEMORY_ROOT must stay under the Mini user HOME/)
  assert.match(binaryInstall, /AI_MEMORY_RELEASE_DIR/)
  assert.match(binaryInstall, /shasum -a 256 -c/)
  assert.match(binaryInstall, /mini-github-fetch\.sh/)
  assert.match(githubFetch, /socks5h:\/\/127\.0\.0\.1:10808/)
  assert.match(githubFetch, /--proxy "\$PROXY" --noproxy ''/)
  assert.doesNotMatch(githubFetch, /\|\|\s*curl/)
  assert.match(githubGit, /GIT_CONFIG_KEY_0=http\.proxy/)
  assert.match(githubGit, /GIT_CONFIG_VALUE_0=\$PROXY/)
  assert.match(githubGit, /GIT_CONFIG_KEY_1=http\.https:\/\/github\.com\.proxy/)
  assert.match(githubGit, /GIT_CONFIG_VALUE_1=\$PROXY/)
  assert.match(githubGit, /NO_PROXY=''/)
  assert.match(githubProxySetup, /git config --global "http\.https:\/\/\$host\.proxy" "\$PROXY"/)
  assert.match(githubProxySetup, /git -c http\.proxy="\$PROXY" ls-remote/)
  assert.doesNotMatch(githubProxySetup, /unset .*PROXY/)
  assert.match(uninstall, /com\.hplatform\.memory\.\*\.plist/)
  assert.match(uninstall, /memory data/)
  assert.doesNotMatch(uninstall, /rm -rf/)
})

test('记忆验收只输出聚合结果，不输出 token 或页面正文', async () => {
  const verifier = await fs.readFile(new URL('../scripts/verify-user-memory.mjs', import.meta.url), 'utf8')
  assert.match(verifier, /memory_write_page/)
  assert.match(verifier, /memory_query/)
  assert.match(verifier, /memory_delete_page/)
  assert.doesNotMatch(verifier, /console\.log\([^\n]*token/)
  assert.doesNotMatch(verifier, /console\.log\([^\n]*result/)
})
