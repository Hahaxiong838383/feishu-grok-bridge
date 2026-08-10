#!/usr/bin/env bash

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PUBLIC_BASE_URL=${H_CONTROL_PUBLIC_BASE_URL:-https://ai.kidshub.cn}
TARGET_VERSION=${H_CONTROL_ACCEPT_VERSION:-v1.57.0}
PASSWORD_RTF=${H_ADMIN_PASSWORD_RTF:-}
CODEX_HOME=${CODEX_HOME:-$HOME/.codex}
PWCLI=${PWCLI:-$CODEX_HOME/skills/playwright/scripts/playwright_cli.sh}
OUTPUT_DIR=${H_CONTROL_ACCEPT_OUTPUT_DIR:-$REPO_ROOT/output/playwright/goal6}
SESSION=goal6-ontology-acceptance-$$

if [ ! -f "$PWCLI" ] && [ -f "$REPO_ROOT/../../.codex/skills/playwright/scripts/playwright_cli.sh" ]; then
  CODEX_HOME="$REPO_ROOT/../../.codex"
  PWCLI="$CODEX_HOME/skills/playwright/scripts/playwright_cli.sh"
fi

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

[ -n "$PASSWORD_RTF" ] || die 'H_ADMIN_PASSWORD_RTF is required'
[ -f "$PASSWORD_RTF" ] || die 'administrator password source file is missing'
[ -f "$PWCLI" ] || die 'playwright CLI wrapper is missing'
command -v npx >/dev/null || die 'npx is required'
command -v textutil >/dev/null || die 'textutil is required'

health=$(curl -fsS --max-time 12 "$PUBLIC_BASE_URL/healthz")
printf '%s' "$health" | grep -q "\"version\":\"$TARGET_VERSION\"" \
  || die "production version is not $TARGET_VERSION; browser acceptance was not started"

work_dir=$(mktemp -d /tmp/h-ontology-browser.XXXXXX)
secret_file=$work_dir/admin-password
cookie_jar=$work_dir/cookies.txt
storage_state=$work_dir/storage-state.json
result_raw=$work_dir/result.txt
mkdir -p "$OUTPUT_DIR"

cleanup() {
  CODEX_HOME="$CODEX_HOME" bash "$PWCLI" -s="$SESSION" close >/dev/null 2>&1 || true
  rm -rf "$work_dir"
}
trap cleanup EXIT HUP INT TERM

textutil -convert txt -stdout "$PASSWORD_RTF" | perl -CS -Mutf8 -e '
  use strict;
  use warnings;
  local $/;
  my $raw = <STDIN> // q{};
  $raw =~ s/\r//g;
  my @lines = grep { /\S/ } map { s/^\s+|\s+$//gr } split /\n/, $raw;
  my @candidates = grep { length($_) >= 20 && /[A-Za-z]/ && /[0-9]/ && /[^A-Za-z0-9]/ && !/\s/ } @lines;
  die "administrator password source is ambiguous\n" unless @candidates == 1;
  print $candidates[0];
' >"$secret_file"
chmod 600 "$secret_file"

login_code=$(node -e 'const fs=require("node:fs");process.stdout.write(JSON.stringify({password:fs.readFileSync(process.argv[1],"utf8")}))' "$secret_file" \
  | curl -sS --max-time 12 -o /dev/null -w '%{http_code}' -c "$cookie_jar" \
      -H 'Content-Type: application/json' --data-binary @- "$PUBLIC_BASE_URL/admin/login")
[ "$login_code" = 200 ] || die "administrator login failed with HTTP $login_code"
chmod 600 "$cookie_jar"

node - "$cookie_jar" "$storage_state" <<'NODE'
const fs = require('node:fs')
const [cookieJar, storageState] = process.argv.slice(2)
const lines = fs.readFileSync(cookieJar, 'utf8').split('\n')
const cookies = []
for (const sourceLine of lines) {
  let line = sourceLine
  let httpOnly = false
  if (line.startsWith('#HttpOnly_')) {
    line = line.slice('#HttpOnly_'.length)
    httpOnly = true
  } else if (!line || line.startsWith('#')) {
    continue
  }
  const fields = line.split('\t')
  if (fields.length !== 7) continue
  const [domain, , path, secure, expires, name, value] = fields
  if (name !== 'hadm') continue
  cookies.push({
    name,
    value,
    domain,
    path,
    expires: Number(expires) > 0 ? Number(expires) : -1,
    httpOnly,
    secure: secure === 'TRUE',
    sameSite: 'Lax',
  })
}
if (cookies.length !== 1) throw new Error('administrator session cookie was not captured')
fs.writeFileSync(storageState, JSON.stringify({ cookies, origins: [] }), { mode: 0o600 })
NODE

cd "$work_dir"
CODEX_HOME="$CODEX_HOME" bash "$PWCLI" -s="$SESSION" open about:blank --browser chrome --headed >/dev/null
CODEX_HOME="$CODEX_HOME" bash "$PWCLI" -s="$SESSION" state-load "$storage_state" >/dev/null
CODEX_HOME="$CODEX_HOME" bash "$PWCLI" -s="$SESSION" resize 1728 1117 >/dev/null
CODEX_HOME="$CODEX_HOME" bash "$PWCLI" -s="$SESSION" run-code --filename "$REPO_ROOT/ops/company-ontology-whitebox-acceptance.js" | tee "$result_raw"

result_json=$(awk '/^### Result$/{getline; print; exit}' "$result_raw")
[ -n "$result_json" ] || die 'playwright acceptance result was not captured'
timestamp=$(date +%Y%m%d-%H%M%S)
result_file=$OUTPUT_DIR/goal6-whitebox-$timestamp.json
screenshot_file=$OUTPUT_DIR/goal6-whitebox-$timestamp.png
printf '%s\n' "$result_json" >"$result_file"
CODEX_HOME="$CODEX_HOME" bash "$PWCLI" -s="$SESSION" screenshot --filename "$screenshot_file" --full-page >/dev/null
printf 'browser_acceptance=passed result=%s screenshot=%s\n' "$result_file" "$screenshot_file"
