import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const scriptUrl = new URL('./attest-current-h-control-release.sh', import.meta.url)

test('当前版本补签默认只读，生产写入必须独立授权', async () => {
  const source = await readFile(scriptUrl, 'utf8')
  assert.match(source, /MODE=\$\{1:-check\}/)
  assert.match(source, /H_CONTROL_ATTEST_APPROVED:-/)
  assert.match(source, /H_CONTROL_APPROVAL_REFERENCE/)
  assert.match(source, /attestation_readiness=ready restart_executed=false production_mutation=false/)
  assert.doesNotMatch(source, /systemctl restart h-control/)
  assert.doesNotMatch(source, /systemctl reset-failed h-control/)
})

test('补签将运行源码提交与工具提交分离校验', async () => {
  const source = await readFile(scriptUrl, 'utf8')
  assert.match(source, /SOURCE_COMMIT=\$\{H_CONTROL_SOURCE_COMMIT:-\}/)
  assert.match(source, /TOOL_COMMIT=\$\{H_CONTROL_TOOL_COMMIT:-HEAD\}/)
  assert.match(source, /runtime source commit is not pushed to origin\/main/)
  assert.match(source, /attestation tool commit is not pushed to origin\/main/)
  assert.match(source, /git diff --quiet "\$TOOL_COMMIT"/)
})

test('Manifest 覆盖完整控制面运行时而不是固定六个文件', async () => {
  const source = await readFile(scriptUrl, 'utf8')
  for (const path of [
    'control-plane/server.mjs',
    'control-plane/lib',
    'control-plane/announcement-templates',
    'control-plane/builtin-skills',
    'control-plane/package.json',
  ]) assert.ok(source.includes(path), `${path} 未进入运行时文件发现范围`)
  assert.match(source, /buildRuntimeReleaseProvenanceManifest/)
  assert.match(source, /runtime provenance file list exceeds schema limit/)
})

test('补签前逐文件比对生产哈希，补签失败原地回滚 Manifest', async () => {
  const source = await readFile(scriptUrl, 'utf8')
  assert.match(source, /sha256\(fs\.readFileSync\(file\)\) !== entry\.sha256/)
  assert.match(source, /stat\.isSymbolicLink\(\)/)
  assert.match(source, /manifest-was-missing/)
  assert.match(source, /attestation_failed=true rollback_attempted=true/)
  assert.match(source, /\.runtime-release-provenance\.json\.next/)
})

test('补签验收证明服务没有重启', async () => {
  const source = await readFile(scriptUrl, 'utf8')
  assert.match(source, /MainPID/)
  assert.match(source, /ActiveEnterTimestamp/)
  assert.match(source, /NRestarts/)
  assert.match(source, /health\.release\?\.state!=="in_sync"/)
  assert.match(source, /health\.release\?\.fileSetHash!==fileSetHash/)
  assert.match(source, /restart_executed=false/)
})

test('补签本地清理 trap 捕获真实路径，不在函数返回后引用失效局部变量', async () => {
  const source = await readFile(scriptUrl, 'utf8')
  assert.match(source, /printf -v cleanup_command 'rm -rf -- %q' "\$work_dir"/)
  assert.match(source, /trap "\$cleanup_command" EXIT/)
  assert.doesNotMatch(source, /trap 'rm -rf "\$work_dir"'/)
})

test('旧 Manifest 被新源提交取代时允许补签，同源提交的 drifted 仍拒绝，补签后仍必须 in_sync', async () => {
  const source = await readFile(scriptUrl, 'utf8')
  // 放行条件必须绑定「清单 sourceCommit ≠ 本次源提交」，不能无条件放过 drifted
  assert.match(source, /state==="drifted" && health\.release\?\.sourceCommit===sourceCommit\) process\.exit\(2\)/)
  assert.doesNotMatch(source, /if \(health\.release\?\.state==="drifted"\) process\.exit\(2\)/)
  assert.match(source, /stale_manifest=superseded/)
  // 放行前必须已经逐文件比对过生产运行时（check_remote_files 在 check_public_health 之前）
  const check = source.slice(source.indexOf('run_check() ('))
  assert.ok(check.indexOf('check_remote_files "$manifest"') < check.indexOf('check_public_health'), 'check_remote_files 必须先于 check_public_health')
  // 补签后的公网验收带 fileSetHash，仍要求 in_sync 且 mismatchCount 为 0
  assert.match(source, /fileSetHash && \(health\.release\?\.state!=="in_sync"/)
})
