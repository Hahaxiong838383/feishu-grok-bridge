#!/usr/bin/env bash

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOST=${H_CONTROL_HOST:-aliyun-hk}
PUBLIC_BASE_URL=${H_CONTROL_PUBLIC_BASE_URL:-https://ai.kidshub.cn}
SOURCE_COMMIT=${H_CONTROL_SOURCE_COMMIT:-}
TOOL_COMMIT=${H_CONTROL_TOOL_COMMIT:-HEAD}
# 默认值从仓库 version.mjs 现取，不钉死字面量：钉死的版本号会随每次发版腐烂，
# 而它腐烂时的表现是「跑起来了但校验的是上上个版本」，不会报错。
EXPECTED_VERSION=${H_CONTROL_EXPECTED_VERSION:-$(sed -n "s/^export const H_VERSION = '\([^']*\)'/\1/p" "$REPO_ROOT/control-plane/lib/version.mjs" 2>/dev/null)}
MODE=${1:-check}

LOCAL_TOOL_FILES=(
  ops/attest-current-h-control-release.sh
  ops/test-attest-current-h-control-release.mjs
  docs/rollbacks/2026-08-10-h-control-v1581-provenance-adoption.md
)

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

validate_commits() {
  cd "$REPO_ROOT"
  [ -n "$SOURCE_COMMIT" ] || die 'H_CONTROL_SOURCE_COMMIT is required'
  SOURCE_COMMIT=$(git rev-parse "$SOURCE_COMMIT^{commit}")
  TOOL_COMMIT=$(git rev-parse "$TOOL_COMMIT^{commit}")
  git merge-base --is-ancestor "$SOURCE_COMMIT" origin/main \
    || die 'runtime source commit is not pushed to origin/main'
  git merge-base --is-ancestor "$TOOL_COMMIT" origin/main \
    || die 'attestation tool commit is not pushed to origin/main'
  git diff --quiet "$TOOL_COMMIT" -- "${LOCAL_TOOL_FILES[@]}" \
    || die 'attestation tool working tree differs from the reviewed tool commit'

  local declared_version
  declared_version=$(git show "$SOURCE_COMMIT:control-plane/lib/version.mjs" \
    | sed -n "s/^export const H_VERSION = '\([^']*\)'/\1/p")
  [ "$declared_version" = "$EXPECTED_VERSION" ] \
    || die "runtime source version is $declared_version, expected $EXPECTED_VERSION"
  printf 'commits=validated source_commit=%s tool_commit=%s version=%s\n' \
    "$SOURCE_COMMIT" "$TOOL_COMMIT" "$EXPECTED_VERSION"
}

write_runtime_file_list() {
  local destination=$1
  git -C "$REPO_ROOT" ls-tree -r --name-only "$SOURCE_COMMIT" -- \
    control-plane/server.mjs \
    control-plane/lib \
    control-plane/announcement-templates \
    control-plane/builtin-skills \
    control-plane/package.json \
    | awk '
      /^control-plane\/server\.mjs$/ ||
      /^control-plane\/lib\/.*\.mjs$/ ||
      /^control-plane\/announcement-templates\/.*\.json$/ ||
      /^control-plane\/builtin-skills\/.*\/SKILL\.md$/ ||
      /^control-plane\/package\.json$/ {
        sub(/^control-plane\//, "")
        print
      }
    ' >"$destination"
  [ -s "$destination" ] || die 'runtime provenance file list is empty'
  [ "$(wc -l <"$destination" | tr -d ' ')" -le 256 ] \
    || die 'runtime provenance file list exceeds schema limit'
}

build_manifest() {
  local work_dir=$1
  local release_id=$2
  local archive=$work_dir/control-plane.tar.gz
  local app_root=$work_dir/app
  local file_list=$work_dir/runtime-files.txt
  local manifest=$work_dir/runtime-release-provenance.json

  git -C "$REPO_ROOT" archive --format=tar.gz -o "$archive" "$SOURCE_COMMIT:control-plane"
  install -d -m 700 "$app_root"
  tar -xzf "$archive" -C "$app_root"
  write_runtime_file_list "$file_list"
  node --input-type=module - "$app_root" "$SOURCE_COMMIT" "$release_id" "$EXPECTED_VERSION" "$file_list" "$manifest" <<'NODE'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [appRoot, sourceCommit, releaseId, version, fileList, destination] = process.argv.slice(2)
const files = (await fs.readFile(fileList, 'utf8')).split('\n').filter(Boolean)
const moduleUrl = pathToFileURL(path.join(appRoot, 'lib/runtime-release-provenance.mjs')).href
const { buildRuntimeReleaseProvenanceManifest } = await import(moduleUrl)
const manifest = await buildRuntimeReleaseProvenanceManifest({ appRoot, files, sourceCommit, releaseId, version })
await fs.writeFile(destination, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
NODE
  printf '%s\n' "$manifest"
}

manifest_base64() {
  base64 <"$1" | tr -d '\n'
}

check_remote_files() {
  local manifest=$1
  local encoded
  encoded=$(manifest_base64 "$manifest")
  ssh -o ConnectTimeout=12 "$HOST" node - "$EXPECTED_VERSION" "$SOURCE_COMMIT" "$encoded" <<'NODE'
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const [expectedVersion, sourceCommit, encoded] = process.argv.slice(2)
const manifest = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))
const appRoot = '/srv/h-control/app'
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex')
const versionSource = fs.readFileSync(path.join(appRoot, 'lib/version.mjs'), 'utf8')
const actualVersion = versionSource.match(/^export const H_VERSION = '([^']+)'/m)?.[1]
if (actualVersion !== expectedVersion || manifest.version !== expectedVersion) process.exit(11)
if (manifest.sourceCommit !== sourceCommit) process.exit(12)
for (const entry of manifest.files) {
  const file = path.resolve(appRoot, entry.path)
  if (!file.startsWith(`${path.resolve(appRoot)}${path.sep}`)) process.exit(13)
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink()) process.exit(14)
  if (sha256(fs.readFileSync(file)) !== entry.sha256) process.exit(15)
}
const active = execFileSync('systemctl', ['is-active', 'h-control'], { encoding: 'utf8' }).trim()
if (active !== 'active') process.exit(16)
const restarts = execFileSync('systemctl', ['show', 'h-control', '-p', 'NRestarts', '--value'], { encoding: 'utf8' }).trim()
console.log(`remote_runtime=matched version=${actualVersion} source_commit=${sourceCommit} tracked_files=${manifest.files.length} file_set_hash=${manifest.fileSetHash} restart_count=${restarts}`)
NODE
}

check_public_health() {
  local expected_file_set_hash=${1:-}
  curl -fsS --max-time 12 "$PUBLIC_BASE_URL/healthz" \
    | node -e '
      const fs=require("node:fs")
      const health=JSON.parse(fs.readFileSync(0,"utf8"))
      const [version,sourceCommit,fileSetHash]=process.argv.slice(1)
      if (health.version!==version) process.exit(1)
      // 2026-09-11：代码已升到新 Source Commit 而旧 Manifest 还在时，公网必然是 drifted——
      // 这是「清单过期被取代」不是「运行时被改」：run_check 里 check_remote_files 已先逐文件证明
      // 运行时 == 本次源提交。只有 drifted 且清单记的就是本次源提交，才是真漂移，拒绝。
      if (health.release?.state==="drifted" && health.release?.sourceCommit===sourceCommit) process.exit(2)
      if (health.release?.state==="drifted" && !fileSetHash) console.log(`stale_manifest=superseded previous_source_commit=${health.release?.sourceCommit||"unknown"} previous_release_id=${health.release?.releaseId||"unknown"}`)
      if (health.release?.state==="in_sync" && health.release?.sourceCommit!==sourceCommit) process.exit(3)
      if (fileSetHash && (health.release?.state!=="in_sync" || health.release?.fileSetHash!==fileSetHash || health.release?.mismatchCount!==0)) process.exit(4)
      console.log(`public_health=validated version=${health.version} release_state=${health.release?.state||"unknown"}`)
    ' "$EXPECTED_VERSION" "$SOURCE_COMMIT" "$expected_file_set_hash"
}

run_check() (
  local work_dir cleanup_command release_id manifest
  work_dir=$(mktemp -d /tmp/h-control-attest-check.XXXXXX)
  printf -v cleanup_command 'rm -rf -- %q' "$work_dir"
  trap "$cleanup_command" EXIT
  trap "$cleanup_command; exit 130" HUP INT TERM
  validate_commits
  node --test ops/test-attest-current-h-control-release.mjs >/dev/null
  node --test control-plane/test/runtime-release-provenance.test.mjs >/dev/null
  release_id=$(date +%Y%m%d-%H%M%S)-h-control-$EXPECTED_VERSION
  manifest=$(build_manifest "$work_dir" "$release_id")
  check_remote_files "$manifest"
  check_public_health
  printf 'attestation_readiness=ready restart_executed=false production_mutation=false\n'
)

run_attest() {
  [ "${H_CONTROL_ATTEST_APPROVED:-}" = YES ] || die 'H_CONTROL_ATTEST_APPROVED=YES is required'
  [ -n "${H_CONTROL_APPROVAL_REFERENCE:-}" ] || die 'H_CONTROL_APPROVAL_REFERENCE is required'
  run_check

  local work_dir cleanup_command release_id manifest encoded
  work_dir=$(mktemp -d /tmp/h-control-attest-apply.XXXXXX)
  printf -v cleanup_command 'rm -rf -- %q' "$work_dir"
  trap "$cleanup_command" EXIT
  trap "$cleanup_command; exit 130" HUP INT TERM
  validate_commits >/dev/null
  release_id=$(date +%Y%m%d-%H%M%S)-h-control-$EXPECTED_VERSION
  manifest=$(build_manifest "$work_dir" "$release_id")
  check_remote_files "$manifest"
  encoded=$(manifest_base64 "$manifest")

  ssh "$HOST" bash -s -- "$EXPECTED_VERSION" "$SOURCE_COMMIT" "$release_id" "$encoded" <<'REMOTE'
set -euo pipefail
expected_version=$1
source_commit=$2
release_id=$3
encoded=$4
expected_file_set_hash=$(printf '%s' "$encoded" | base64 -d | node -e 'const fs=require("node:fs");process.stdout.write(JSON.parse(fs.readFileSync(0,"utf8")).fileSetHash)')
app_root=/srv/h-control/app
manifest=$app_root/runtime-release-provenance.json
backup_root=/srv/h-control/backups/$release_id
main_pid=$(systemctl show h-control -p MainPID --value)
active_since=$(systemctl show h-control -p ActiveEnterTimestamp --value)
restart_count=$(systemctl show h-control -p NRestarts --value)

rollback() {
  status=$?
  trap - EXIT HUP INT TERM
  set +e
  if [ -f "$backup_root/runtime-release-provenance.json" ]; then
    install -o h-control -g h-control -m 644 "$backup_root/runtime-release-provenance.json" "$manifest"
  else
    rm -f "$manifest"
  fi
  printf 'attestation_failed=true rollback_attempted=true backup=%s\n' "$backup_root" >&2
  exit "$status"
}

install -d -m 700 "$backup_root"
if [ -f "$manifest" ]; then
  install -m 600 "$manifest" "$backup_root/runtime-release-provenance.json"
else
  : >"$backup_root/manifest-was-missing"
  chmod 600 "$backup_root/manifest-was-missing"
fi
printf '%s' "$encoded" | base64 -d >"$app_root/.runtime-release-provenance.json.next"
chown h-control:h-control "$app_root/.runtime-release-provenance.json.next"
chmod 644 "$app_root/.runtime-release-provenance.json.next"
trap rollback EXIT HUP INT TERM
mv "$app_root/.runtime-release-provenance.json.next" "$manifest"

sleep 11
curl -fsS --max-time 10 http://127.0.0.1:18790/healthz \
  | node -e '
    const fs=require("node:fs")
    const health=JSON.parse(fs.readFileSync(0,"utf8"))
    const [version,sourceCommit,fileSetHash]=process.argv.slice(1)
    if (health.version!==version || health.release?.state!=="in_sync" || health.release?.sourceCommit!==sourceCommit || health.release?.fileSetHash!==fileSetHash || health.release?.mismatchCount!==0) process.exit(1)
  ' "$expected_version" "$source_commit" "$expected_file_set_hash"
[ "$(systemctl show h-control -p MainPID --value)" = "$main_pid" ]
[ "$(systemctl show h-control -p ActiveEnterTimestamp --value)" = "$active_since" ]
[ "$(systemctl show h-control -p NRestarts --value)" = "$restart_count" ]
trap - EXIT HUP INT TERM
printf 'attestation=passed version=%s source_commit=%s release_id=%s backup=%s restart_executed=false\n' \
  "$expected_version" "$source_commit" "$release_id" "$backup_root"
REMOTE

  local expected_file_set_hash
  expected_file_set_hash=$(node -e 'const fs=require("node:fs");process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).fileSetHash)' "$manifest")
  check_public_health "$expected_file_set_hash"
  printf 'production_change=completed approval_reference=%s restart_executed=false\n' "$H_CONTROL_APPROVAL_REFERENCE"
}

case "$MODE" in
  check)
    run_check
    ;;
  attest)
    run_attest
    ;;
  *)
    die 'usage: attest-current-h-control-release.sh <check|attest>'
    ;;
esac
