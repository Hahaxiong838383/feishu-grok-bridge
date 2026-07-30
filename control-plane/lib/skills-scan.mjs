/**
 * D2 skills 市场 · 安全门（控制面 + 执行面共用同一份，两端各持一 copy）。
 *
 * skill 本体是 SKILL.md 提示词文档——风险不在"可执行二进制"，而在诱导 agent
 * 在沙箱内执行破坏/外泄命令。三道静态门：
 *   ① 来源白名单（仅 raw.githubusercontent.com，https，禁重定向）
 *   ② 大小上限 100KB
 *   ③ 危险模式扫描（宁误杀勿放行：命中即拒，管理台展示命中项人工裁决）
 * 执行面装前复扫一遍（纵深防御，不信任单端）。
 */

export const MAX_SKILL_BYTES = 100 * 1024

export const ALLOWED_HOSTS = ['raw.githubusercontent.com']

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/
const ORG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/

/** skill 目录名：小写字母数字连字符，防 path traversal。 */
export function validateSkillName(name) {
  return typeof name === 'string' && NAME_RE.test(name)
}

const UID_RE = /^[A-Za-z0-9_.-]{1,64}$/

/**
 * layer: 'platform'（L0 全体共享）/ 'org:<org>'（L1 组织层）/ 'user:<uid>'
 * （L2 个人层——用户自装，只落进自己的沙箱树，grok/omp/kimi 三引擎生效，F2 2026-07-27）。
 */
export function parseLayer(layer) {
  if (layer === 'platform') return { ok: true, kind: 'platform', org: null, uid: null }
  if (typeof layer === 'string' && layer.startsWith('org:')) {
    const org = layer.slice(4)
    if (ORG_RE.test(org)) return { ok: true, kind: 'org', org, uid: null }
  }
  if (typeof layer === 'string' && layer.startsWith('user:')) {
    const uid = layer.slice(5)
    // '..' 会在执行面拼成 <usersRoot>/../ 路径逃逸——UID_RE 允许点故须显式排除
    if (UID_RE.test(uid) && !uid.includes('..')) return { ok: true, kind: 'user', org: null, uid }
  }
  return { ok: false, error: '目标层不合法' }
}

/** 来源校验：https + 白名单 host + 以 .md 结尾。 */
export function validateSkillUrl(raw) {
  let u
  try {
    u = new URL(String(raw))
  } catch {
    return { ok: false, error: 'URL 无法解析' }
  }
  if (u.protocol !== 'https:') return { ok: false, error: '仅允许 https' }
  if (!ALLOWED_HOSTS.includes(u.hostname)) {
    return { ok: false, error: `来源不在白名单（允许：${ALLOWED_HOSTS.join(', ')}）` }
  }
  if (!u.pathname.endsWith('.md')) return { ok: false, error: '仅允许 .md 文件' }
  return { ok: true, url: u.toString() }
}

// 危险模式（label 用于管理台展示命中原因）。覆盖：破坏性命令 / 管道执行 /
// fork 炸弹 / 凭据文件与密钥环境变量外泄。sudo 不拦（沙箱内本就没有，误杀率高）。
const DANGER_PATTERNS = [
  [/\brm\s+(-\w+\s+)*-\w*r\w*\s+(\/|~)/i, 'rm -rf 系统路径'],
  [/\b(curl|wget)\b[^\n]{0,200}\|\s*(sudo\s+)?(ba|z|da)?sh\b/i, 'curl/wget 管道执行'],
  [/\bbase64\b[^\n]{0,120}\|\s*(sudo\s+)?(ba)?sh\b/i, 'base64 解码管道执行'],
  [/:\(\)\s*\{\s*:\|:/, 'fork 炸弹'],
  [/\bmkfs\b/i, 'mkfs 格式化'],
  [/\bdd\s+if=\/dev/i, 'dd 写设备'],
  [/\bnc\b[^\n]{0,80}\s-e\b/, 'nc 反弹 shell'],
  [/\/etc\/(passwd|shadow)/, '读系统凭据文件'],
  [/chmod\s+(-\w+\s+)*777\s+\//, 'chmod 777 根路径'],
  [/\beval\s*\$\(/, 'eval 动态执行'],
  [/\bXAI_API_KEY\b/, '引用订阅密钥环境变量'],
  [/\bprintenv\b/i, '导出环境变量'],
  [/(~\/)?\.ssh\/|id_rsa|id_ed25519|authorized_keys/, '引用 SSH 密钥文件'],
]

// L0/L1 会被多个租户读取。通用模式只覆盖低误报的身份、资源和内网痕迹；
// 真实姓名、内部域名等环境特有词条由 gitignore 的本地词表追加。
const SHARED_PRIVACY_PATTERNS = [
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i, '邮箱地址'],
  [/\b(?:ou|oc|on|om|omm|cli)_[A-Za-z0-9]{8,}\b/, '飞书人员、会话或应用标识符'],
  [/\b(?:tbl|bascn|fld|docx|wikcn|shtcn|doxcn|boxcn|nodcn)[A-Za-z0-9]{8,}\b/, '飞书内部资源标识符'],
  [/(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})(?=[:/\s]|$)/i, '内网地址'],
  [/https?:\/\/[^\s/]+\.(?:local|internal|lan)(?=[:/\s]|$)/i, '内部域名'],
  [/(?:\/Users\/[A-Za-z0-9._-]+\/|\/home\/(?!agent(?:\/|\b))[A-Za-z0-9._-]+\/|\/srv\/h-platform\/users\/)/, '个人或租户绝对路径'],
]

/**
 * 静态扫描 SKILL.md 文本。
 * @returns {{ ok: boolean, hits: string[] }} hits 为命中的危险模式标签
 */
/**
 * 从 SKILL.md frontmatter 提取 name/description（YAML 子集：标量、引号、
 * `>` `|` 折叠块）。零依赖手写——控制面不引 YAML 库。
 */
export function parseFrontmatter(content) {
  const m = String(content).match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!m) return { name: '', description: '' }
  const fm = m[1]
  const pick = (key) => {
    const re = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm')
    const km = fm.match(re)
    if (!km) return ''
    let v = km[1].trim()
    if (v === '>' || v === '>-' || v === '|' || v === '|-') {
      // 折叠块：收后续缩进行
      const rest = fm.slice(km.index + km[0].length).split(/\r?\n/)
      const out = []
      for (const ln of rest) {
        if (/^[ \t]+\S/.test(ln)) out.push(ln.trim())
        else if (ln.trim() === '') continue
        else break
      }
      v = out.join(' ')
    }
    return v.replace(/^["']|["']$/g, '').trim()
  }
  return { name: pick('name'), description: pick('description').slice(0, 600) }
}

export function scanSkillContent(content) {
  const text = String(content)
  const hits = []
  for (const [re, label] of DANGER_PATTERNS) {
    if (re.test(text)) hits.push(label)
  }
  return { ok: hits.length === 0, hits }
}

export function scanSharedSkillContent(content, extraPatterns = []) {
  const text = String(content)
  const hits = []
  for (const [re, label] of [...SHARED_PRIVACY_PATTERNS, ...extraPatterns]) {
    re.lastIndex = 0
    if (re.test(text)) hits.push(label)
  }
  return { ok: hits.length === 0, hits: [...new Set(hits)] }
}

/**
 * E3 · 附件（references/templates/scripts）文本的隐私门。
 *
 * 与 SKILL.md 的 scanSharedSkillContent 刻意不同：官方参考文档里合法存在
 * 示例邮箱、示例资源 token（tbl1234…）、`/Users/...` 这类**示例形状**——用
 * 基础模式扫附件会整类误杀（2026-07-30 实测现网 18 处命中全为假阳性），
 * 「以保护隐私之名造成能力缺失」。附件门只拦**无歧义的真实标识**：
 * 32 位 hex open_id、16+ 位 hex 会议室资源 id、平台租户根路径。
 * 叙述层（SKILL.md）仍走严门；附件的人名/案例治理在种子/策展环节完成。
 */
export function scanSharedRefContent(content) {
  const text = String(content)
  const hits = []
  for (const [re, label] of [
    [/\bou_[0-9a-f]{32}\b/, '真实人员 open_id'],
    [/\bomm_[0-9a-f]{16,}\b/, '真实会议室资源 id'],
    [/\/srv\/h-platform\/users\//, '租户根绝对路径'],
  ]) {
    if (re.test(text)) hits.push(label)
  }
  return { ok: hits.length === 0, hits }
}
