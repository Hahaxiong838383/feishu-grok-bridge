import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const scriptUrl = new URL('./deploy-company-ontology-control-plane.sh', import.meta.url)
const acceptanceUrl = new URL('./company-ontology-whitebox-acceptance.js', import.meta.url)

test('Task 6-R 发布脚本允许 h-control 穿透暂存目录且不暴露密码文件', async () => {
  const source = await readFile(scriptUrl, 'utf8')
  assert.match(source, /^CURRENT_VERSION=v1\.56\.2$/m)
  assert.match(source, /^TARGET_VERSION=v1\.57\.0$/m)
  assert.match(source, /docs\/rollbacks\/2026-08-10-release-provenance-guard-v1570\.md/)
  assert.match(source, /chown root:h-control "\$staging_root"/)
  assert.match(source, /chmod 750 "\$staging_root"/)
  assert.match(source, /secret_file=\$staging_root\/admin-password/)
  assert.match(source, /scp -q "\$secret_file" "\$HOST:\$remote_dir\/admin-password"/)
  assert.match(source, /cd '\$staging_app' && node --test/)
  assert.match(source, /H_CONTROL_SUBTREE_TEST=1 node --test test\/\*\.test\.mjs/)
})

test('发布 Manifest 必须从暂存发布文件生成并纳入安装、备份和回滚', async () => {
  const source = await readFile(scriptUrl, 'utf8')
  assert.match(source, /PROVENANCE_FILES=\([\s\S]*lib\/runtime-release-provenance\.mjs/)
  assert.match(source, /TARGET_FILES=\([\s\S]*runtime-release-provenance\.json/)
  assert.match(source, /buildRuntimeReleaseProvenanceManifest/)
  assert.match(source, /appRoot,\n\s*files,\n\s*sourceCommit,\n\s*releaseId,\n\s*version/)
  assert.match(source, /expected_file_set_hash=/)
  assert.match(source, /health\.release\?\.state!=="in_sync"/)
  assert.match(source, /health\.release\?\.sourceCommit!==sourceCommit/)
  assert.match(source, /health\.release\?\.fileSetHash!==fileSetHash/)
  assert.match(source, /health\.release\?\.mismatchCount!==0/)
})

test('预变更失败必须清理临时密码，覆盖生产文件后才切换到回滚 trap', async () => {
  const source = await readFile(scriptUrl, 'utf8')
  const preflightTrap = source.indexOf('trap preflight_cleanup EXIT HUP INT TERM')
  const stagingTests = source.indexOf('sudo -u h-control bash -lc "cd')
  const backupEnv = source.indexOf('install -m 600 /srv/h-control/.env "$backup_root/h-control.env"')
  const rollbackTrap = source.indexOf('trap rollback EXIT HUP INT TERM')
  const firstMutation = source.indexOf('install -D -o h-control -g h-control -m 644 "$staging_app/$relative"')

  assert.ok(preflightTrap > 0 && preflightTrap < stagingTests)
  assert.ok(backupEnv > stagingTests && backupEnv < rollbackTrap)
  assert.ok(rollbackTrap > backupEnv && rollbackTrap < firstMutation)
  assert.match(source, /preflight_cleanup\(\)[\s\S]*cleanup_secret/)
})

test('正式重启与回滚均先归零 systemd 自动重启计数', async () => {
  const source = await readFile(scriptUrl, 'utf8')
  const resetMatches = source.match(/systemctl reset-failed h-control/g) || []
  assert.equal(resetMatches.length, 2)
  assert.match(source, /systemctl reset-failed h-control\n\s*systemctl restart h-control/)
  assert.match(source, /\[ "\$\(systemctl show h-control -p NRestarts --value\)" = 0 \]/)
})

test('发布脚本自身与安全测试必须属于评审提交一致性范围', async () => {
  const source = await readFile(scriptUrl, 'utf8')
  assert.match(source, /LOCAL_RELEASE_FILES=\([\s\S]*ops\/deploy-company-ontology-control-plane\.sh/)
  assert.match(source, /LOCAL_RELEASE_FILES=\([\s\S]*ops\/test-deploy-company-ontology-control-plane\.mjs/)
  assert.match(source, /git diff --quiet "\$SOURCE_COMMIT" -- "\$\{LOCAL_RELEASE_FILES\[@\]\}"/)
  assert.match(source, /node --test ops\/test-deploy-company-ontology-control-plane\.mjs/)
})

test('所有为生产子树适配的测试都进入备份与回滚清单', async () => {
  const source = await readFile(scriptUrl, 'utf8')
  for (const relative of [
    'test/deploy-boundary.test.mjs',
    'test/providers.test.mjs',
    'test/release-announcement-routes.test.mjs',
    'test/schedules.test.mjs',
    'test/skill-action.test.mjs',
    'test/runtime-release-provenance.test.mjs',
  ]) {
    assert.ok(source.includes(relative), `${relative} 未进入 TARGET_FILES`)
  }
})

test('本机工作目录清理 trap 捕获实际路径，不在 EXIT 时引用失效的局部变量', async () => {
  const source = await readFile(scriptUrl, 'utf8')
  assert.match(source, /printf -v cleanup_command 'rm -rf -- %q' "\$work_dir"/)
  assert.match(source, /trap "\$cleanup_command" EXIT/)
  assert.doesNotMatch(source, /trap 'rm -rf "\$work_dir"'/)
})

test('浏览器验收使用白盒真实选中态类名且不依赖 run-code 缺失的 URL 全局', async () => {
  const source = await readFile(acceptanceUrl, 'utf8')
  assert.match(source, /classList\.contains\('is-selected'\)/)
  assert.doesNotMatch(source, /classList\.contains\('selected'\)/)
  assert.doesNotMatch(source, /new URL\(page\.url\(\)\)/)
  assert.match(source, /search\.fill\('Market Read Model'\)/)
  assert.doesNotMatch(source, /search\.fill\('Market Signal Read Model'\)/)
  assert.match(source, /edge_ports_land_on_card_boundaries/)
  assert.match(source, /edges_do_not_cross_unrelated_cards/)
  assert.match(source, /edgeGeometryAvailable/)
})

test('浏览器验收覆盖 Goal 6 真值、发布溯源、完整组件和连线分层', async () => {
  const source = await readFile(acceptanceUrl, 'utf8')
  for (const assertion of [
    'agent_core_version',
    'domain_connector_version',
    'erp_read_model_95',
    'operations_read_model_38',
    'device_read_model_57',
    'market_read_model_369',
    'action_intents_exposed',
    'delivery_outbox_exposed',
    'edge_halos_render_below_all_colored_lines',
    'release_provenance_in_sync',
    'health_release_provenance_in_sync',
    'release_source_commit_full',
    'release_file_set_hash_full',
    'release_files_match',
    'runtime_has_12_component_cards',
    'runtime_has_release_provenance_card',
    'runtime_truth_writeback_closed',
  ]) {
    assert.match(source, new RegExp(assertion))
  }
  assert.match(source, /document\.querySelectorAll\('#components \.card'\)\.length === 12/)
  assert.match(source, /Math\.max\(\.\.\.haloIndexes\) < Math\.min\(\.\.\.lineIndexes\)/)
  assert.match(source, /runtimeTruth\.actionIntent === String\(status\.components\.action\.actionIntents\)/)
  assert.match(source, /runtimeTruth\.outbox === String\(status\.components\.action\.deliveryOutbox\)/)
})

test('浏览器验收只接受 v1.57.0 发布溯源版本', async () => {
  const source = await readFile(new URL('./accept-company-ontology-whitebox.sh', import.meta.url), 'utf8')
  assert.match(source, /H_CONTROL_ACCEPT_VERSION:-v1\.57\.0/)
})
