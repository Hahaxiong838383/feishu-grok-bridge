#!/usr/bin/env bash

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOST=${H_CONTROL_HOST:-aliyun-hk}
REQUIRED_BASE_COMMIT=e113f5dc95f835158d268bb4befcc78bc4bb111d
SOURCE_COMMIT=${H_CONTROL_SOURCE_COMMIT:-}
CURRENT_VERSION=${H_CONTROL_CURRENT_VERSION:-v1.64.0}
TARGET_VERSION=${H_CONTROL_TARGET_VERSION:-}
PUBLIC_BASE_URL=${H_CONTROL_PUBLIC_BASE_URL:-https://ai.kidshub.cn}
ONTOLOGY_PASSWORD_FILE=${H_COMPANY_ONTOLOGY_PASSWORD_FILE:-}
MODE=${1:-check}

TARGET_FILES=()
PROVENANCE_FILES=()

LOCAL_RELEASE_FILES=(
  control-plane
  ops/deploy-company-ontology-control-plane.sh
  ops/test-deploy-company-ontology-control-plane.mjs
  ops/accept-company-ontology-whitebox.sh
  ops/company-ontology-whitebox-acceptance.js
  package.json
  docs/rollbacks/2026-08-10-release-provenance-guard-v1570.md
  docs/rollbacks/2026-08-10-h-control-v1582-release.md
)

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

prepare_release_metadata() {
  cd "$REPO_ROOT"
  [ -n "$SOURCE_COMMIT" ] || die 'H_CONTROL_SOURCE_COMMIT is required and must identify the reviewed pushed release commit'
  SOURCE_COMMIT=$(git rev-parse "$SOURCE_COMMIT^{commit}")
  local declared_version
  declared_version=$(git show "$SOURCE_COMMIT:control-plane/lib/version.mjs" \
    | sed -n "s/^export const H_VERSION = '\([^']*\)'/\1/p")
  [ -n "$declared_version" ] || die 'source commit does not declare an H version'
  if [ -n "$TARGET_VERSION" ]; then
    [ "$TARGET_VERSION" = "$declared_version" ] || die 'configured target version differs from source commit'
  else
    TARGET_VERSION=$declared_version
  fi
  [ "$TARGET_VERSION" != "$CURRENT_VERSION" ] \
    || die 'target version equals current production; use attest-current-h-control-release.sh instead of restarting'

  TARGET_FILES=(runtime-release-provenance.json)
  PROVENANCE_FILES=()
  while IFS= read -r relative; do
    [ -n "$relative" ] || continue
    TARGET_FILES+=("$relative")
    PROVENANCE_FILES+=("$relative")
  done < <(
    git ls-tree -r --name-only "$SOURCE_COMMIT" -- \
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
      '
  )
  [ "${#PROVENANCE_FILES[@]}" -gt 0 ] || die 'release runtime file list is empty'
  [ "${#PROVENANCE_FILES[@]}" -le 256 ] || die 'release runtime file list exceeds provenance schema limit'
}

require_ontology_password_source() {
  [ -n "$ONTOLOGY_PASSWORD_FILE" ] || die 'H_COMPANY_ONTOLOGY_PASSWORD_FILE is required'
  [ -f "$ONTOLOGY_PASSWORD_FILE" ] || die 'Ontology password source file is missing'
}

extract_ontology_password() {
  local destination=$1
  require_ontology_password_source
  node - "$ONTOLOGY_PASSWORD_FILE" "$destination" <<'NODE'
const fs = require('node:fs')
const [source, destination] = process.argv.slice(2)
const password = fs.readFileSync(source, 'utf8')
if (password.length < 20 || password.length > 256 || /[\r\n]/.test(password)) {
  throw new Error('invalid Ontology password source')
}
fs.writeFileSync(destination, password, { mode: 0o600 })
NODE
  chmod 600 "$destination"
  local length
  length=$(wc -c <"$destination" | tr -d ' ')
  [ "$length" -ge 20 ] || die 'Ontology password candidate is too short'
  printf 'ontology_password_source=validated candidate_length=%s\n' "$length"
}

check_local_release() {
  cd "$REPO_ROOT"
  prepare_release_metadata
  git merge-base --is-ancestor "$SOURCE_COMMIT" origin/main || die 'source commit is not pushed to origin/main'
  git merge-base --is-ancestor "$REQUIRED_BASE_COMMIT" "$SOURCE_COMMIT" \
    || die 'source commit does not include the reviewed v1.54.1 skill-fork safety baseline'
  git diff --quiet "$SOURCE_COMMIT" -- "${LOCAL_RELEASE_FILES[@]}" \
    || die 'release working tree differs from the reviewed source commit'
  node --test ops/test-deploy-company-ontology-control-plane.mjs >/dev/null
  node --test \
    control-plane/test/company-architecture-contract.test.mjs \
    control-plane/test/company-ontology-dashboard.test.mjs \
    control-plane/test/company-ontology-whitebox.test.mjs >/dev/null
  node --test control-plane/test/*.test.mjs >/dev/null
  printf 'local_release=validated source_commit=%s target_version=%s\n' "$SOURCE_COMMIT" "$TARGET_VERSION"
}

check_remote_baseline() {
  ssh -o ConnectTimeout=12 "$HOST" bash -s -- "$CURRENT_VERSION" <<'REMOTE'
set -euo pipefail
expected_version=$1
[ "$(systemctl is-active h-control)" = active ]
[ "$(stat -c '%U:%G' /srv/h-control/.env)" = h-control:h-control ]
[ "$(stat -c '%a' /srv/h-control/.env)" = 600 ]
sudo -u h-control test -r /srv/h-control/.env
actual_version=$(sed -n "s/^export const H_VERSION = '\([^']*\)'/\1/p" /srv/h-control/app/lib/version.mjs)
[ "$actual_version" = "$expected_version" ]
curl -fsS --max-time 10 http://127.0.0.1:18790/healthz | grep -q "\"version\":\"$expected_version\""
printf 'remote_baseline=validated version=%s service=active env_owner=h-control:h-control env_mode=600\n' "$actual_version"
REMOTE
}

check_public_baseline() {
  local health admin_code
  health=$(curl -fsS --max-time 12 "$PUBLIC_BASE_URL/healthz")
  printf '%s' "$health" | grep -q "\"version\":\"$CURRENT_VERSION\"" || die 'public health version does not match the expected baseline'
  admin_code=$(curl -sS --max-time 12 -o /dev/null -w '%{http_code}' "$PUBLIC_BASE_URL/admin/company-ontology")
  { [ "$admin_code" = 302 ] || [ "$admin_code" = 200 ]; } \
    || die 'unauthenticated Ontology route is unavailable'
  printf 'public_baseline=validated health=200 unauthenticated_ontology=%s\n' "$admin_code"
}

run_check() (
  local secret_file archive
  secret_file=$(mktemp /tmp/h-control-ontology-password.XXXXXX)
  archive=$(mktemp /tmp/h-control-release.XXXXXX.tar.gz)
  trap 'rm -f "$secret_file" "$archive"' EXIT HUP INT TERM
  check_local_release
  extract_ontology_password "$secret_file"
  check_remote_baseline
  check_public_baseline
  git -C "$REPO_ROOT" archive --format=tar.gz -o "$archive" "$SOURCE_COMMIT:control-plane"
  printf 'release_archive=validated sha256=%s\n' "$(shasum -a 256 "$archive" | awk '{print $1}')"
  printf 'change_readiness=ready restart_executed=false\n'
)

run_apply() {
  [ "${H_CONTROL_RESTART_APPROVED:-}" = YES ] || die 'H_CONTROL_RESTART_APPROVED=YES is required'
  [ -n "${H_CONTROL_APPROVAL_REFERENCE:-}" ] || die 'H_CONTROL_APPROVAL_REFERENCE is required'

  run_check

  prepare_release_metadata

  local run_id work_dir cleanup_command archive secret_file remote_dir
  run_id=$(date +%Y%m%d-%H%M%S)-h-control-${TARGET_VERSION#v}
  work_dir=$(mktemp -d /tmp/h-control-release.XXXXXX)
  archive=$work_dir/control-plane.tar.gz
  secret_file=$work_dir/ontology-password
  remote_dir=/srv/h-control/staging/$run_id
  printf -v cleanup_command 'rm -rf -- %q' "$work_dir"
  trap "$cleanup_command" EXIT
  trap "$cleanup_command; exit 130" HUP INT TERM

  extract_ontology_password "$secret_file" >/dev/null
  git -C "$REPO_ROOT" archive --format=tar.gz -o "$archive" "$SOURCE_COMMIT:control-plane"
  ssh "$HOST" "install -d -m 700 '$remote_dir'"
  scp -q "$archive" "$HOST:$remote_dir/control-plane.tar.gz"
  scp -q "$secret_file" "$HOST:$remote_dir/ontology-password"

  ssh "$HOST" bash -s -- \
    "$run_id" "$CURRENT_VERSION" "$TARGET_VERSION" "$PUBLIC_BASE_URL" "$SOURCE_COMMIT" "${#TARGET_FILES[@]}" \
    "${TARGET_FILES[@]}" "${PROVENANCE_FILES[@]}" <<'REMOTE'
set -euo pipefail
run_id=$1
current_version=$2
target_version=$3
public_base_url=$4
source_commit=$5
target_count=$6
shift 6
app_root=/srv/h-control/app
staging_root=/srv/h-control/staging/$run_id
staging_app=$staging_root/app
secret_file=$staging_root/ontology-password
cookie_file=$staging_root/ontology-cookie.jar
backup_root=/srv/h-control/backups/$run_id
target_files=()
for ((index=0; index<target_count; index+=1)); do
  target_files+=("$1")
  shift
done
provenance_files=("$@")
[ "${#target_files[@]}" -gt 0 ]
[ "${#provenance_files[@]}" -gt 0 ]

cleanup_secret() {
  rm -f "$cookie_file"
  if [ -f "$secret_file" ]; then
    if command -v shred >/dev/null 2>&1; then
      shred -u "$secret_file"
    else
      size=$(wc -c <"$secret_file" | tr -d ' ')
      [ "$size" -eq 0 ] || dd if=/dev/zero of="$secret_file" bs=1 count="$size" conv=notrunc status=none
      rm -f "$secret_file"
    fi
  fi
}

preflight_cleanup() {
  status=$?
  trap - EXIT HUP INT TERM
  cleanup_secret
  printf 'deployment_failed_before_mutation=true secret_cleaned=true staging=%s\n' "$staging_root" >&2
  exit "$status"
}

rollback() {
  status=$?
  trap - EXIT HUP INT TERM
  set +e
  for relative in "${target_files[@]}"; do
    if [ -f "$backup_root/app/$relative" ]; then
      install -D -o h-control -g h-control -m 644 "$backup_root/app/$relative" "$app_root/$relative"
    elif grep -Fxq "$relative" "$backup_root/missing-files.txt" 2>/dev/null; then
      rm -f "$app_root/$relative"
    fi
  done
  install -o h-control -g h-control -m 600 "$backup_root/h-control.env" /srv/h-control/.env
  systemctl reset-failed h-control
  systemctl restart h-control
  cleanup_secret
  printf 'deployment_failed=true rollback_attempted=true backup=%s\n' "$backup_root" >&2
  exit "$status"
}

trap preflight_cleanup EXIT HUP INT TERM

[ "$(systemctl is-active h-control)" = active ]
[ "$(stat -c '%U:%G' /srv/h-control/.env)" = h-control:h-control ]
[ "$(stat -c '%a' /srv/h-control/.env)" = 600 ]
actual_version=$(sed -n "s/^export const H_VERSION = '\([^']*\)'/\1/p" "$app_root/lib/version.mjs")
[ "$actual_version" = "$current_version" ]

install -d -m 700 "$staging_app"
tar -xzf "$staging_root/control-plane.tar.gz" -C "$staging_app"
node --input-type=module - "$staging_app" "$source_commit" "$run_id" "$target_version" "${provenance_files[@]}" <<'NODE'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [appRoot, sourceCommit, releaseId, version, ...files] = process.argv.slice(2)
const moduleUrl = pathToFileURL(path.join(appRoot, 'lib/runtime-release-provenance.mjs')).href
const {
  RUNTIME_RELEASE_PROVENANCE_FILE,
  buildRuntimeReleaseProvenanceManifest,
} = await import(moduleUrl)
const manifest = await buildRuntimeReleaseProvenanceManifest({
  appRoot,
  files,
  sourceCommit,
  releaseId,
  version,
})
await fs.writeFile(
  path.join(appRoot, RUNTIME_RELEASE_PROVENANCE_FILE),
  `${JSON.stringify(manifest, null, 2)}\n`,
  { mode: 0o644 },
)
NODE
ln -s "$app_root/node_modules" "$staging_app/node_modules"
chown -R h-control:h-control "$staging_app"
chown root:h-control "$staging_root"
chmod 750 "$staging_root"
sudo -u h-control bash -lc "cd '$staging_app' && node --test \
  test/company-architecture-contract.test.mjs \
  test/company-ontology-dashboard.test.mjs \
  test/company-ontology-whitebox.test.mjs \
  test/runtime-release-provenance.test.mjs" >/dev/null
sudo -u h-control bash -lc "cd '$staging_app' && H_CONTROL_SUBTREE_TEST=1 node --test test/*.test.mjs" >/dev/null
[ "$(sed -n "s/^export const H_VERSION = '\([^']*\)'/\1/p" "$staging_app/lib/version.mjs")" = "$target_version" ]
expected_file_set_hash=$(node -e 'const fs=require("node:fs");process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).fileSetHash)' "$staging_app/runtime-release-provenance.json")
[ "${#expected_file_set_hash}" -eq 64 ]

install -d -m 700 "$backup_root/app"
: >"$backup_root/missing-files.txt"
for relative in "${target_files[@]}"; do
  if [ -f "$app_root/$relative" ]; then
    install -D -m 600 "$app_root/$relative" "$backup_root/app/$relative"
  else
    printf '%s\n' "$relative" >>"$backup_root/missing-files.txt"
  fi
done
install -m 600 /srv/h-control/.env "$backup_root/h-control.env"
find "$backup_root/app" -type f -print0 | sort -z | xargs -0 sha256sum >"$backup_root/SHA256SUMS.before"

trap rollback EXIT HUP INT TERM
for relative in "${target_files[@]}"; do
  install -D -o h-control -g h-control -m 644 "$staging_app/$relative" "$app_root/$relative"
done

admin_password_before=$(grep '^ADMIN_PASSWORD=' /srv/h-control/.env || true)
node - "$secret_file" <<'NODE'
const fs = require('node:fs')
const secretFile = process.argv[2]
const envFile = '/srv/h-control/.env'
const password = fs.readFileSync(secretFile, 'utf8')
if (password.length < 20 || password.length > 256 || /[\r\n]/.test(password)) throw new Error('invalid Ontology password candidate')
const raw = fs.readFileSync(envFile, 'utf8')
const encoded = JSON.stringify(password)
const lines = raw.split('\n')
let replaced = false
const next = lines.map((line) => {
  if (!line.startsWith('COMPANY_ONTOLOGY_PASSWORD=')) return line
  replaced = true
  return `COMPANY_ONTOLOGY_PASSWORD=${encoded}`
})
if (!replaced) next.push(`COMPANY_ONTOLOGY_PASSWORD=${encoded}`)
fs.writeFileSync(`${envFile}.next`, next.join('\n'), { mode: 0o600 })
NODE
chown h-control:h-control /srv/h-control/.env.next
chmod 600 /srv/h-control/.env.next
mv /srv/h-control/.env.next /srv/h-control/.env
sudo -u h-control test -r /srv/h-control/.env
admin_password_after=$(grep '^ADMIN_PASSWORD=' /srv/h-control/.env || true)
[ "$admin_password_after" = "$admin_password_before" ]

systemctl reset-failed h-control
systemctl restart h-control
for attempt in $(seq 1 30); do
  sleep 2
  if curl -fsS --max-time 5 http://127.0.0.1:18790/healthz \
    | node -e '
      const fs=require("node:fs")
      const health=JSON.parse(fs.readFileSync(0,"utf8"))
      const [version,sourceCommit,fileSetHash]=process.argv.slice(1)
      if (health.version!==version || health.release?.state!=="in_sync" || health.release?.sourceCommit!==sourceCommit || health.release?.fileSetHash!==fileSetHash || health.release?.mismatchCount!==0) process.exit(1)
    ' "$target_version" "$source_commit" "$expected_file_set_hash"; then
    break
  fi
  [ "$attempt" -lt 30 ] || exit 1
done
sleep 10
[ "$(systemctl is-active h-control)" = active ]
[ "$(systemctl show h-control -p NRestarts --value)" = 0 ]
curl -fsS --max-time 12 "$public_base_url/healthz" \
  | node -e '
    const fs=require("node:fs")
    const health=JSON.parse(fs.readFileSync(0,"utf8"))
    const [version,sourceCommit,fileSetHash]=process.argv.slice(1)
    if (health.version!==version || health.release?.state!=="in_sync" || health.release?.sourceCommit!==sourceCommit || health.release?.fileSetHash!==fileSetHash || health.release?.mismatchCount!==0) process.exit(1)
  ' "$target_version" "$source_commit" "$expected_file_set_hash"
login_code=$(node -e 'const fs=require("node:fs");process.stdout.write(JSON.stringify({password:fs.readFileSync(process.argv[1],"utf8")}))' "$secret_file" \
  | curl -sS --max-time 12 -c "$cookie_file" -o /dev/null -w '%{http_code}' \
      -H 'Content-Type: application/json' \
      --data-binary @- \
      "$public_base_url/admin/company-ontology/login")
[ "$login_code" = 200 ]
grep -q $'\thont\t' "$cookie_file"
[ "$(curl -sS --max-time 12 -b "$cookie_file" -o /dev/null -w '%{http_code}' "$public_base_url/admin/company-ontology#architecture")" = 200 ]
[ "$(curl -sS --max-time 12 -b "$cookie_file" -o /dev/null -w '%{http_code}' "$public_base_url/admin/api/company-ontology")" = 200 ]
[ "$(curl -sS --max-time 12 -b "$cookie_file" -o /dev/null -w '%{http_code}' "$public_base_url/admin/api/company-ontology/approvals")" = 200 ]
[ "$(curl -sS --max-time 12 -b "$cookie_file" -o /dev/null -w '%{http_code}' "$public_base_url/admin/api/runtime")" = 401 ]
h_admin_code=$(node -e 'const fs=require("node:fs");process.stdout.write(JSON.stringify({password:fs.readFileSync(process.argv[1],"utf8")}))' "$secret_file" \
  | curl -sS --max-time 12 -o /dev/null -w '%{http_code}' \
      -H 'Content-Type: application/json' \
      --data-binary @- \
      "$public_base_url/admin/login")
[ "$h_admin_code" = 401 ]

cleanup_secret
trap - EXIT HUP INT TERM
printf 'deployment=passed version=%s source_commit=%s file_set_hash=%s backup=%s restart_count=0\n' \
  "$target_version" "$source_commit" "$expected_file_set_hash" "$backup_root"
REMOTE

  printf 'production_change=completed version=%s approval_reference=%s\n' "$TARGET_VERSION" "$H_CONTROL_APPROVAL_REFERENCE"
}

case "$MODE" in
  check)
    run_check
    ;;
  apply)
    run_apply
    ;;
  *)
    die 'usage: deploy-company-ontology-control-plane.sh <check|apply>'
    ;;
esac
