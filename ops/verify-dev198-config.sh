#!/usr/bin/env bash
#
# dev198 基础设施配置：仓内 == 机上 对撞（默认只读），以及双向同步。
#
# 为什么要有它：systemd unit、drop-in 和 LLM 代理都是手工建的，丢了没法恢复。
# 而「放进仓库」只解决了一半——**仓里那份和机上跑的那份会各自漂移，且两边都不报错**。
# bridge 代码有 deploy-sites.sh 管这件事，配置一直没有。
#
# 用法：
#   ops/verify-dev198-config.sh            # 对撞（只读，默认）
#   ops/verify-dev198-config.sh --pull     # 机上 → 仓内（固化现状；改完自己 git diff 审）
#   ops/verify-dev198-config.sh --push     # 仓内 → 机上（先备份，再 daemon-reload）
#
# 退出码：0=全一致；1=有差异或缺失；2=脚本自身失败（ssh 不通等）
#
# 同步方向的约定：**仓库是真源，机器是部署目标**，与 bridge 代码同一模型。
# --pull 只在「机上手工改过、要把改动追认进仓库」时用，用完必须 git diff 逐条审。
#
# 三条纪律（每条都对应一次真实事故，别改）：
#   1. 清单只在 UNITS/EXTRA 里定义一次，两处清单必然漂移；
#   2. md5 **全量**对撞，不比前缀、不比大小；
#   3. 期望零命中的检查（secret 扫描）必须先证明扫描面非零，再配正向锚
#      —— 否则「没扫到东西」和「扫了但没问题」在输出上完全一样。

set -euo pipefail

HOST=dev198
UNIT_DIR='$HOME/.config/systemd/user'          # 远端展开，别在本地展开
PROXY_SRC='$HOME/.local/share/ai-memory-llm-proxy/proxy.py'
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_UNITS="$REPO_ROOT/deploy/systemd"
REPO_PROXY="$REPO_ROOT/deploy/dev198/ai-memory-llm-proxy/proxy.py"

# ── 纳入版本控制的清单（相对 ~/.config/systemd/user）──────────────────
# 判据是「丢了没法恢复，且不含任何身份/凭据」。
UNITS=(
  # H 平台执行面
  feishu-grok-bridge.service
  feishu-grok-bridge.service.d/10-proxy.conf
  feishu-grok-runner-worker.service
  feishu-grok-runner-worker.service.d/10-proxy.conf
  feishu-grok-sqlite-maintenance.service
  feishu-grok-sqlite-maintenance.timer
  feishu-qr-login.service
  # 记忆
  ai-memory.service
  ai-memory-llm-proxy.service
  h-memory@.service                 # 模板；per-uid 实例是运行态，见下方排除说明
  # 巡检与例行
  h-tenant-parity.service
  h-tenant-parity.timer
  grok-auto-update.service
  grok-auto-update.timer
  h-grok-cli-poll.service
  h-grok-cli-poll.timer
  grok-session-gc.service
  grok-session-gc.timer
  grok-xai-refresh.service
  grok-xai-refresh.timer
  grok-evolve-advisor.service
  grok-evolve-advisor.timer
  grok-evolve-curator.service
  grok-evolve-curator.timer
  grok-evolve-weekly.service
  grok-evolve-weekly.timer
  grok-p2-due-remind.service
  grok-p2-due-remind.timer
  # H 平台依赖的本机基础设施
  xray.service                      # grok 出网走 127.0.0.1:10808，断了全平台不可用
  ollama.service                    # 记忆向量/LLM 本地腿
)

# ── 明确排除，每条写清理由（不写理由的排除等于漏了）────────────────────
#  hx-permission-after-0900.*  Description 与脚本名带真实人名，属一次性运维；
#                              身份标识只留生产机，不入 Git（隐私墙铁律）
#  kidsbench-ollama-shim.*     KidsBench 项目的，不属 H 平台
#  default.target.wants/*      运行态 symlink，由 systemctl enable 生成；
#  timers.target.wants/*       其中 h-memory@<uid> 还带租户 uid，更不能进
#  *.bak-*                     机上备份残留
#  snap.*                      系统自带

# ── 只留指针、绝不进 Git 的凭据文件 ──────────────────────────────────
#  ~/.config/ai-memory/llm-proxy.env   PRIMARY_LLM_API_KEY / FALLBACK_LLM_API_KEY
#  ~/.config/ai-memory/env             AI_MEMORY_AUTH_TOKEN / OPENAI_API_KEY / LLM_API_KEY
#  ~/.config/ai-memory/config.toml     14 行含 key/token
#  ~/.config/xray/config.json          节点 uuid
#  ~/feishu-grok-bridge/.env           平台全部 secret
#  /srv/h-platform/memory/<uid>/auth.token   每租户实例 token
# 恢复步骤与键名清单见 deploy/dev198/README.md

MODE="${1:-}"
case "$MODE" in ''|--check|--pull|--push) ;; *) echo "未知参数：$MODE" >&2; exit 2 ;; esac

die()  { echo "❌ $*" >&2; exit "${2:-1}"; }
ok()   { echo "✅ $*"; }
step() { echo; echo "── $* ──"; }

# ── secret 扫描：先证明扫描面非零，再看零命中 ────────────────────────
scan_secrets() {
  python3 - "$REPO_UNITS" "$REPO_PROXY" <<'PY'
import pathlib, re, sys
roots = [pathlib.Path(sys.argv[1])]
extra = pathlib.Path(sys.argv[2])
files = sorted(f for r in roots for f in r.rglob('*') if f.is_file())
if extra.is_file():
    files.append(extra)
blob = [(f, f.read_text(encoding='utf8', errors='replace')) for f in files]
lines = sum(t.count('\n') + 1 for _, t in blob)
print(f'   扫描面：{len(files)} 个文件 / {lines} 行')
if not files or lines == 0:
    print('   ❌ 扫描面为 0 —— 这次检查无效，不是「通过」'); sys.exit(1)

# 正向锚：内容里必然存在的东西。任一为 0 说明根本没扫到正文
for name, pat in {
    'ExecStart=': r'ExecStart=',
    '代理地址 127.0.0.1:10808': r'127\.0\.0\.1:10808',
}.items():
    n = sum(len(re.findall(pat, t)) for _, t in blob)
    if n == 0:
        print(f'   ❌ 正向锚「{name}」零命中 = 没扫到正文'); sys.exit(1)

# 已知占位值：判定**认来源标记不认内容**。ai-memory 强制要求这两个非空，
# 即使 provider 是本机 ollama（ollama 不校验 key）——unit 注释里写着。
# 新出现的值不在这张表里就会被报出来，不会静默放过。
ALLOW = {
    'API_KEY=ollama-local': 'ai-memory 要求非空的占位，本机 ollama 不校验',
    'API_KEY=proxy-local':  '同上，指向本机 LLM 代理',
}
BAD = {
    'sk- 长串':        r'sk-[A-Za-z0-9_\-]{16,}',
    'Bearer 长串':     r'Bearer\s+[A-Za-z0-9_\-\.]{16,}',
    '32 位以上 hex':   r'\b[a-f0-9]{32,}\b',
    '飞书 appId':      r'\bcli_[a-z0-9]{16,}\b',
    'JWT':             r'\beyJ[A-Za-z0-9_\-]{10,}\.',
    '真实 open_id':    r'\bou_[0-9a-f]{32}\b',
    'key/token 字面量': r'(?i)(api_key|auth_token|secret|password)\s*=\s*["\']?[A-Za-z0-9_\-]{12,}',
}
hits = []
for name, pat in BAD.items():
    for f, t in blob:
        for m in re.findall(pat, t):
            s = m if isinstance(m, str) else ''.join(m)
            frag = next((k for k in ALLOW if k in t and k.endswith(s.split('=')[-1])), None)
            full = re.search(pat, t)
            txt = full.group(0) if full else s
            if any(a == txt for a in ALLOW):
                continue
            hits.append((name, f, txt))
if hits:
    for name, f, txt in hits:
        print(f'   ❌ {name}: {f} → {txt[:60]}')
    sys.exit(1)
print('   ✅ 零 secret（占位值已按来源标记放行）')
PY
}

# ── 取 md5。两边都输出「md5<空格><清单里的相对路径>」──────────────────
# ⚠️ 绝不归一到 basename：两个 drop-in 都叫 10-proxy.conf，剥掉目录后会撞成
#    同一条，比对结果是「机上缺失」这种彻头彻尾的假故障（第一版就这么错的）。
md5_of() { md5sum "$1" 2>/dev/null | cut -d' ' -f1 || md5 -q "$1"; }

host_md5() {
  ssh "$HOST" "cd $UNIT_DIR 2>/dev/null || exit 3
  for f in $(printf '%s ' "${UNITS[@]}"); do
    if [ -f \"\$f\" ]; then echo \"\$(md5sum \"\$f\" | cut -d' ' -f1)  \$f\"; else echo \"MISSING  \$f\"; fi
  done
  if [ -f $PROXY_SRC ]; then echo \"\$(md5sum $PROXY_SRC | cut -d' ' -f1)  proxy.py\"; else echo 'MISSING  proxy.py'; fi"
}

repo_md5() {
  cd "$REPO_UNITS"
  for f in "${UNITS[@]}"; do
    if [ -f "$f" ]; then echo "$(md5_of "$f")  $f"; else echo "MISSING  $f"; fi
  done
  if [ -f "$REPO_PROXY" ]; then echo "$(md5_of "$REPO_PROXY")  proxy.py"; else echo "MISSING  proxy.py"; fi
}

step "清单：${#UNITS[@]} 个 unit/drop-in + proxy.py"

if [ "$MODE" = "--pull" ]; then
  step "机上 → 仓内"
  mkdir -p "$REPO_UNITS/feishu-grok-bridge.service.d" \
           "$REPO_UNITS/feishu-grok-runner-worker.service.d" \
           "$(dirname "$REPO_PROXY")"
  ssh "$HOST" "cd $UNIT_DIR && tar -cf - $(printf '%s ' "${UNITS[@]}")" | tar -xf - -C "$REPO_UNITS"
  ssh "$HOST" "cat $PROXY_SRC" > "$REPO_PROXY"
  ok "已拉取；**必须 git diff 逐条审**再提交"
elif [ "$MODE" = "--push" ]; then
  step "仓内 → 机上（先备份）"
  TS=$(date +%Y%m%d-%H%M%S)
  ssh "$HOST" "mkdir -p ~/h-config-backup-$TS && chmod 700 ~/h-config-backup-$TS && cd $UNIT_DIR && tar -cf - $(printf '%s ' "${UNITS[@]}") | tar -xf - -C ~/h-config-backup-$TS" \
    || die "备份失败，不继续" 2
  ok "已备份到 ~/h-config-backup-$TS"
  (cd "$REPO_UNITS" && tar -cf - "${UNITS[@]}") | ssh "$HOST" "cd $UNIT_DIR && tar -xf -"
  ssh "$HOST" "cat > $PROXY_SRC" < "$REPO_PROXY"
  ssh "$HOST" 'systemctl --user daemon-reload' || die "daemon-reload 失败" 2
  ok "已下发并 daemon-reload（**改了哪个服务就要重启哪个**，脚本不替你决定）"
fi

step "secret 扫描"
scan_secrets || die "仓内出现凭据形状的值，禁止提交"

step "对撞：仓内 vs 机上（全量 md5）"
H=$(mktemp); R=$(mktemp); trap 'rm -f "$H" "$R"' EXIT
host_md5 | sort -k2 > "$H" || die "取机上 md5 失败（ssh 不通？）" 2
repo_md5 | sort -k2 > "$R"

# 两边键完全一致（都是清单里的相对路径），逐条核对并给出差异明细
DIFF=0; CHECKED=0
while read -r rmd rf; do
  CHECKED=$((CHECKED + 1))
  hmd=$(awk -v p="$rf" '$2==p{print $1}' "$H")
  if [ -z "$hmd" ];            then echo "  ⚠️  机上没读到：$rf"; DIFF=1
  elif [ "$hmd" = "MISSING" ]; then echo "  ⚠️  机上缺失：$rf";   DIFF=1
  elif [ "$rmd" = "MISSING" ]; then echo "  ⚠️  仓内缺失：$rf";   DIFF=1
  elif [ "$hmd" != "$rmd" ];   then echo "  ❌ 内容不同：$rf"; echo "       仓内 $rmd / 机上 $hmd"; DIFF=1
  fi
done < "$R"
# 期望零命中的比对，同样要证明它真比过东西
[ "$CHECKED" -eq $((${#UNITS[@]} + 1)) ] || die "只核对了 $CHECKED 项，与清单 $((${#UNITS[@]} + 1)) 项不符 —— 这次对撞无效" 2

if [ "$DIFF" = 0 ]; then
  ok "全部 $((${#UNITS[@]} + 1)) 项逐一一致（md5 全量比对）"
else
  die "存在差异 —— 机上手工改过就 --pull 追认，仓内是新版就 --push 下发"
fi
