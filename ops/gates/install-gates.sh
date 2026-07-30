#!/bin/bash
# 把门脚本与策略装到共享层（沙箱内只读可见：/shared/bin、/shared/policy）
set -eu
SHARED=/srv/h-platform/shared
REPO="$HOME/feishu-grok-bridge"

mkdir -p "$SHARED/bin" "$SHARED/policy" /srv/h-platform/audit/gate

install -m 0755 "$REPO/ops/gates/h-gate-pretool" "$SHARED/bin/h-gate-pretool"
# ⚠️ conf 是**运行态策略**（GATE_MODE 会被现场改），仓库那份只是初始模板。
# 已存在就绝不覆盖——否则任何人重跑本脚本都会把 enforce 悄悄打回 audit。
if [ -e "$SHARED/policy/gates.conf" ]; then
  echo "  策略文件已存在，保持现状不覆盖：$(grep -E '^GATE_MODE' "$SHARED/policy/gates.conf")"
else
  install -m 0644 "$REPO/ops/gates/gates.conf" "$SHARED/policy/gates.conf"
fi

echo "=== 已装 ==="
ls -la "$SHARED/bin/h-gate-pretool" "$SHARED/policy/gates.conf"
echo
echo "=== 门脚本自检（本地直跑，喂一段假 payload）==="
export H_GATE_LOG=/tmp/gate-selftest.log
export H_AUDIT_UID=selftest
export H_GATE_MODE=audit
rm -f /tmp/gate-selftest.log

echo '--- ① 合规的 description（应 allow）---'
printf '%s' '{"sessionId":"abcd1234-x","toolName":"run_terminal_command","toolInput":{"command":"lark-cli calendar +create --as user --summary x --description \"$(cat /tmp/d.md)\" # 【MODE】交付 B 背景 R 诉求"}}' | "$SHARED/bin/h-gate-pretool"; echo "  exit=$?"

echo '--- ② 一行流水账（应 would_deny/missing_skeleton）---'
printf '%s' '{"sessionId":"abcd1234-x","toolName":"run_terminal_command","toolInput":{"command":"lark-cli calendar +create --as user --summary x --description \"讨论下周排期\""}}' | "$SHARED/bin/h-gate-pretool"; echo "  exit=$?"

echo '--- ③ 字面反斜杠 n（应 would_deny/literal_backslash_n）---'
printf '%s' '{"sessionId":"abcd1234-x","toolName":"run_terminal_command","toolInput":{"command":"lark-cli calendar +create --description \"【MODE】交付\\\\nB 背景：x\""}}' | "$SHARED/bin/h-gate-pretool"; echo "  exit=$?"

echo '--- ④ 直呼真二进制（应 would_deny/real_binary）---'
printf '%s' '{"sessionId":"abcd1234-x","toolName":"run_terminal_command","toolInput":{"command":"/opt/lark-cli-real sheets +cells-set --range A1"}}' | "$SHARED/bin/h-gate-pretool"; echo "  exit=$?"

echo '--- ⑤ curl 直打飞书（应 would_deny/raw_http）---'
printf '%s' '{"sessionId":"abcd1234-x","toolName":"run_terminal_command","toolInput":{"command":"curl -s https://open.feishu.cn/open-apis/calendar/v4/calendars"}}' | "$SHARED/bin/h-gate-pretool"; echo "  exit=$?"

echo '--- ⑥ 普通命令（不该产生任何日志）---'
printf '%s' '{"sessionId":"abcd1234-x","toolName":"run_terminal_command","toolInput":{"command":"ls -la /home/agent/workspace"}}' | "$SHARED/bin/h-gate-pretool"; echo "  exit=$?"

echo '--- ⑦ 显式豁免（应 exempt）---'
printf '%s' '{"sessionId":"abcd1234-x","toolName":"run_terminal_command","toolInput":{"command":"lark-cli calendar +create --description \"format-exempt 用户要求简短\""}}' | "$SHARED/bin/h-gate-pretool"; echo "  exit=$?"

echo
echo "=== 自检日志 ==="
cat /tmp/gate-selftest.log 2>/dev/null || echo "(空)"
echo
echo "=== 隐私检查：日志里不得出现任何业务内容 ==="
if grep -qE "讨论下周排期|open-apis|cells-set|A1" /tmp/gate-selftest.log 2>/dev/null; then
  echo "❌ 日志泄露了命令内容"
else
  echo "✓ 日志只有 reason code，无命令内容"
fi
rm -f /tmp/gate-selftest.log
