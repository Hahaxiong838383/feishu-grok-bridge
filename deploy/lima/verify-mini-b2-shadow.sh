#!/usr/bin/env bash
set -euo pipefail

INSTANCE=${H_B2_LIMA_INSTANCE:-h-b2}
LIMACTL=${LIMACTL:-/opt/homebrew/bin/limactl}
STATE_ROOT=${H_B2_STATE_ROOT:-/srv/h-platform}
APP_ROOT=${H_B2_APP_ROOT:-/opt/h-platform/app}

"$LIMACTL" shell "$INSTANCE" -- bash -lc "
  set -euo pipefail
  test -x \"\$HOME/.grok/bin/grok\"
  test -x \"\$HOME/.local/bin/ai-memory\"
  test -x \"\$HOME/.local/node/lib/node_modules/@larksuite/cli/bin/lark-cli\"
  test -f '$STATE_ROOT/config/mini-b2.env'
  test \"\$(stat -c %a '$STATE_ROOT/config/mini-b2.env')\" = 600
  test ! -e '$STATE_ROOT/config/mini-b2-enabled'
  ! systemctl --user is-active --quiet h-mini-b2-runner.service
  ! systemctl --user is-active --quiet h-mini-b2-bridge.service
  grep -q '^H_USER_SANDBOX_MODE=bwrap$' '$STATE_ROOT/config/mini-b2.env'
  grep -q '^H_OWNER_EXECUTION_SITE=dev198$' '$STATE_ROOT/config/mini-b2.env'
  grep -q '^H_EXECUTION_SITE=mini$' '$STATE_ROOT/config/mini-b2.env'
  grep -q 'host.lima.internal:10808' '$STATE_ROOT/config/mini-b2.env'
  ! grep -q '$HOME/local/h-platform-mini-bot' '$STATE_ROOT/config/mini-b2.env'
  cd '$APP_ROOT'
  H_USER_SANDBOX_MODE=bwrap node --test test/sandbox.test.mjs >/dev/null
  outside=\$(mktemp /tmp/h-b2-outside.XXXXXX)
  printf secret > \"\$outside\"
  user='$STATE_ROOT/users/h-b2-probe'
  mkdir -p \"\$user/workspace\" \"\$user/.grok\"
  args=(--unshare-all --share-net --die-with-parent --new-session --ro-bind /usr /usr --ro-bind /etc /etc --ro-bind /bin /bin --ro-bind /lib /lib --proc /proc --dev /dev --tmpfs /tmp --bind \"\$user\" /home/agent --chdir /home/agent/workspace --clearenv --setenv HOME /home/agent /bin/sh -c 'test ! -e '\"\$outside\"'')
  bwrap \"\${args[@]}\"
  rm -f \"\$outside\"
  rm -rf \"\$user\"
  curl -fsS --max-time 8 --proxy http://host.lima.internal:10808 https://registry.npmjs.org/@xai-official%2fgrok/latest >/dev/null
  curl -fsS --max-time 5 http://host.lima.internal:11434/v1/models >/dev/null
  printf 'shadow=ready node=%s grok=%s memory=%s bwrap=%s\\n' \
    \"\$(node --version)\" \
    \"\$(\"\$HOME/.grok/bin/grok\" --version | awk '{print \$2}')\" \
    \"\$(\"\$HOME/.local/bin/ai-memory\" --version | awk '{print \$2}')\" \
    \"\$(bwrap --version | awk '{print \$2}')\"
"
