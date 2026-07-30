/**
 * E3 · L0/L1 skill 附属文件（references/templates/scripts 等整个子树）的控制面存储。
 *
 * 为什么存在：skills-sync 历史上只同步 SKILL.md，references/ 等附件靠人工
 * `ops/sync-skill-references.sh` 手搬 → 必然漂移、断链（Bot 读不到不报错只凭猜）。
 * 控制面成为附件的 source of truth 后，执行面按 refsSha 差异自动增量同步 + 自愈。
 *
 * 磁盘布局：<rootDir>/<fsKey>/<relPath>，fsKey = key 中 '/' → '__'（user 层 key 含 uid）。
 * 安全：relPath 白名单字符 + 禁 '..' + 禁绝对路径 + resolve 后必须仍在本 skill 目录内；
 * 文本文件写入前过危险扫描，共享层（platform/org）再过基础隐私扫描（与 bridge 装前复扫同门）。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { parseLayer, scanSharedRefContent, scanSkillContent } from './skills-scan.mjs'

export const REFS_LIMITS = {
  maxFiles: 128,
  maxFileBytes: 512 * 1024,
  maxTotalBytes: 6 * 1024 * 1024,
  maxDepth: 5,
}

const REL_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/

/** 文本后缀才做内容扫描；其余按二进制放行（危险扫描对二进制无意义）。 */
const TEXT_EXT = new Set(['.md', '.txt', '.json', '.py', '.mjs', '.js', '.mmd', '.sh', '.yml', '.yaml', '.csv'])

export function validateRefPath(relPath) {
  const p = String(relPath || '')
  if (!p || p.length > 200) return { ok: false, error: 'ref path 长度非法' }
  if (p === 'SKILL.md') return { ok: false, error: 'SKILL.md 走正文通道，不属于附件' }
  if (!REL_PATH_RE.test(p)) return { ok: false, error: `ref path 含非法字符: ${p.slice(0, 60)}` }
  const segs = p.split('/')
  if (segs.length > REFS_LIMITS.maxDepth) return { ok: false, error: 'ref path 层级过深' }
  if (segs.some((s) => s === '..' || s === '.')) return { ok: false, error: 'ref path 禁止相对跳转' }
  return { ok: true }
}

export function fsKeyOf(key) {
  return String(key || '').replace(/\//g, '__')
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function isTextRef(relPath) {
  return TEXT_EXT.has(path.extname(relPath).toLowerCase())
}

/** 对一批 refs 计算稳定指纹：path+sha 排序拼接再 hash；空集返回 null。 */
export function computeRefsSha(list) {
  if (!Array.isArray(list) || list.length === 0) return null
  const lines = [...list]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((r) => `${r.path}\n${r.sha256}\n`)
  return sha256(Buffer.from(lines.join(''), 'utf8'))
}

export function createSkillRefsStore({ rootDir, log = () => {} }) {
  if (!rootDir) throw new Error('skill-refs-store 需要 rootDir')
  fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 })

  function dirOf(key) {
    const dir = path.resolve(rootDir, fsKeyOf(key))
    if (!dir.startsWith(path.resolve(rootDir) + path.sep)) throw new Error('bad key')
    return dir
  }

  function safeFile(key, relPath) {
    const v = validateRefPath(relPath)
    if (!v.ok) throw new Error(v.error)
    const base = dirOf(key)
    const file = path.resolve(base, relPath)
    if (!file.startsWith(base + path.sep)) throw new Error('ref path 越界')
    return file
  }

  function listRefs(key) {
    const base = dirOf(key)
    let out = []
    const walk = (dir, rel) => {
      let entries
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        const r = rel ? `${rel}/${e.name}` : e.name
        const full = path.join(dir, e.name)
        if (e.isSymbolicLink()) continue // 不跟符号链接（allowlist-not-path-safety）
        if (e.isDirectory()) walk(full, r)
        else if (e.isFile()) {
          const buf = fs.readFileSync(full)
          out.push({ path: r, sha256: sha256(buf), size: buf.length })
        }
      }
    }
    walk(base, '')
    out.sort((a, b) => (a.path < b.path ? -1 : 1))
    return out
  }

  function refsSha(key) {
    return computeRefsSha(listRefs(key))
  }

  function readRef(key, relPath) {
    const file = safeFile(key, relPath)
    return fs.readFileSync(file)
  }

  /**
   * 全量替换某 skill 的附件集合（种子/管理入口用）。
   * files: [{ path, contentBase64 }]；layer 用于决定是否过共享隐私门。
   */
  function replaceRefs(key, layer, files) {
    if (!Array.isArray(files)) throw new Error('files 必须是数组')
    if (files.length > REFS_LIMITS.maxFiles) throw new Error(`附件数超上限 ${REFS_LIMITS.maxFiles}`)
    const lay = parseLayer(layer)
    if (!lay.ok) throw new Error(`bad layer ${layer}`)
    const decoded = []
    let total = 0
    const seen = new Set()
    for (const f of files) {
      const v = validateRefPath(f?.path)
      if (!v.ok) throw new Error(v.error)
      if (seen.has(f.path)) throw new Error(`重复路径 ${f.path}`)
      seen.add(f.path)
      const buf = Buffer.from(String(f.contentBase64 || ''), 'base64')
      if (!buf.length) throw new Error(`空文件 ${f.path}`)
      if (buf.length > REFS_LIMITS.maxFileBytes) throw new Error(`${f.path} 超单文件上限`)
      total += buf.length
      if (total > REFS_LIMITS.maxTotalBytes) throw new Error('附件总量超上限')
      if (isTextRef(f.path)) {
        const text = buf.toString('utf8')
        const danger = scanSkillContent(text)
        if (!danger.ok) throw new Error(`${f.path} 危险扫描不过: ${danger.hits.join(',')}`)
        if (lay.kind !== 'user') {
          // 附件走真实 ID 门（scanSharedRefContent），不用 SKILL.md 的基础门——
          // 官方参考文档里的示例邮箱/示例 token 会被基础门整类误杀（见 skills-scan.mjs 注释）。
          const privacy = scanSharedRefContent(text)
          if (!privacy.ok) throw new Error(`${f.path} 附件隐私扫描不过: ${privacy.hits.join(',')}`)
        }
      }
      decoded.push({ path: f.path, buf })
    }
    const base = dirOf(key)
    fs.rmSync(base, { recursive: true, force: true })
    for (const { path: rel, buf } of decoded) {
      const file = safeFile(key, rel)
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      const tmp = `${file}.tmp-${process.pid}`
      fs.writeFileSync(tmp, buf, { mode: 0o600 })
      fs.renameSync(tmp, file)
    }
    const list = listRefs(key)
    log('skill refs replaced', key, `files=${list.length}`)
    return { count: list.length, refsSha: computeRefsSha(list) }
  }

  function removeRefs(key) {
    fs.rmSync(dirOf(key), { recursive: true, force: true })
  }

  return { listRefs, refsSha, readRef, replaceRefs, removeRefs }
}
