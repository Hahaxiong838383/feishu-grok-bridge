/**
 * H-P3.2 · 记忆摘要：执行面 → 控制面单向推送。
 *
 * 为什么是"推"而不是控制面来拉：控制面在公网（aliyun-hk），dev198 **不暴露公网**
 * 且现有链路一律是 dev198 单向拉取。开反向隧道只为看个列表不划算，所以由执行面
 * 主动 POST。
 *
 * ── 安全设计（川哥要求"做好安全防护"）──────────────────────────────
 * 1. **只推元数据，绝不推正文**：标题 / 路径 / 字节数 / 时间戳。正文永远留在
 *    dev198——公网侧即使被拿下也读不到记忆内容。
 * 2. **标题过 secret 洗刷**：标题也是用户内容，可能不慎带 key。命中即整条打码。
 * 3. **硬体积上限**：单项目条目数、标题长度、整包字节数三层封顶，超出截断并标注，
 *    避免记忆膨胀把控制面撑爆（也避免被当放大器）。
 * 4. **仅在变化时推**：对摘要做 hash，没变不发——省流量，也少一次暴露面。
 * 5. 传输走既有 Bearer SERVICE_TOKEN + HTTPS。
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

const MEMORY_ROOT = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory'
const MAX_ITEMS_PER_PROJECT = 50
const MAX_TITLE_LEN = 120
const MAX_DIGEST_BYTES = 64 * 1024

/**
 * secret 形状洗刷。ai-memory 写入时自带一层剥离，这里是**纵深防御的第二层**
 * ——因为这份数据要离开这台机器上公网，不能只信上游。
 */
const SECRET_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/gi,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bghp_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{12,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]+@/gi, // url 内嵌凭据
  /\b[A-Z_]{2,}_(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)\s*=\s*\S+/g,
]

export function scrubSecrets(s) {
  let out = String(s || '')
  for (const re of SECRET_PATTERNS) out = out.replace(re, '[已脱敏]')
  return out
}

function titleFrom(body, fallback) {
  // 优先 frontmatter title:，其次首个 markdown 标题，最后回退文件名
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(body)
  if (fm) {
    const m = /^\s*title:\s*(.+)$/m.exec(fm[1])
    if (m) return m[1].trim().replace(/^["']|["']$/g, '')
  }
  const h = /^#{1,3}\s+(.+)$/m.exec(body)
  if (h) return h[1].trim()
  return fallback
}

async function walk(dir, base, out, budget) {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (budget.n <= 0) return
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      await walk(full, base, out, budget)
    } else if (e.name.endsWith('.md')) {
      let st
      try {
        st = await fs.stat(full)
      } catch {
        continue
      }
      let body = ''
      try {
        // 只读前 4KB —— 取标题够用，且不把大文件整个读进内存
        const fh = await fs.open(full, 'r')
        const buf = Buffer.alloc(4096)
        const { bytesRead } = await fh.read(buf, 0, 4096, 0)
        await fh.close()
        body = buf.subarray(0, bytesRead).toString('utf8')
      } catch {
        /* 读不到就只给文件名 */
      }
      const rel = path.relative(base, full)
      out.push({
        title: scrubSecrets(titleFrom(body, e.name.replace(/\.md$/, ''))).slice(0, MAX_TITLE_LEN),
        path: scrubSecrets(rel).slice(0, 200),
        bytes: st.size,
        updatedAt: new Date(st.mtimeMs).toISOString(),
      })
      budget.n -= 1
    }
  }
}

/**
 * 生成某用户的记忆摘要（**纯元数据**）。
 * @returns {Promise<object|null>}
 */
export async function buildDigest(uid) {
  const wikiRoot = path.join(MEMORY_ROOT, uid, 'wiki')
  let wsDirs
  try {
    wsDirs = await fs.readdir(wikiRoot, { withFileTypes: true })
  } catch {
    return null // 实例还没产生任何内容
  }
  const projects = []
  let truncated = false
  for (const ws of wsDirs) {
    if (!ws.isDirectory()) continue
    const wsPath = path.join(wikiRoot, ws.name)
    let projDirs = []
    try {
      projDirs = await fs.readdir(wsPath, { withFileTypes: true })
    } catch {
      continue
    }
    for (const pr of projDirs) {
      if (!pr.isDirectory()) continue
      const prPath = path.join(wsPath, pr.name)
      // project 真名在 _meta.md 的 frontmatter 里（目录名是 UUID）
      let name = pr.name
      try {
        const meta = await fs.readFile(path.join(prPath, '_meta.md'), 'utf8')
        const m = /^\s*project:\s*(.+)$/m.exec(meta)
        if (m) name = m[1].trim()
      } catch {
        /* 没有 _meta.md 就用目录名 */
      }
      const items = []
      const budget = { n: MAX_ITEMS_PER_PROJECT }
      await walk(prPath, prPath, items, budget)
      if (budget.n <= 0) truncated = true
      if (!items.length) continue
      items.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
      projects.push({
        name: scrubSecrets(name).slice(0, 64),
        pages: items.length,
        lastUpdated: items[0].updatedAt,
        items,
      })
    }
  }
  if (!projects.length) return null
  projects.sort((a, b) => (a.lastUpdated < b.lastUpdated ? 1 : -1))

  let digest = {
    uid,
    generatedAt: new Date().toISOString(),
    totals: {
      projects: projects.length,
      pages: projects.reduce((n, p) => n + p.pages, 0),
      bytes: projects.reduce((n, p) => n + p.items.reduce((m, i) => m + i.bytes, 0), 0),
    },
    truncated,
    projects,
  }
  // 整包封顶：超了就逐项目砍条目，宁可少给也不撑爆控制面
  while (JSON.stringify(digest).length > MAX_DIGEST_BYTES) {
    const biggest = digest.projects.reduce((a, b) => (a.items.length >= b.items.length ? a : b))
    if (biggest.items.length <= 3) break
    biggest.items = biggest.items.slice(0, Math.floor(biggest.items.length / 2))
    digest.truncated = true
  }
  return digest
}

/** 摘要指纹：只在变化时推。 */
export function digestHash(d) {
  if (!d) return ''
  const stable = { ...d, generatedAt: undefined }
  return crypto.createHash('sha256').update(JSON.stringify(stable)).digest('hex').slice(0, 16)
}
