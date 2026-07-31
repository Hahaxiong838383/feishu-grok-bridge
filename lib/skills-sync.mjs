/**
 * D2 skills 市场 · 执行面同步器。
 *
 * 控制面是 skills 的 source of truth（管理台/用户 dashboard 装删，安全门在那）。
 * 本模块定时拉 /internal/skills 元数据 → sha 有差异才拉正文 → **装前复扫**
 * （纵深防御，不信任单端）→ 原子落盘：
 *   L0 platform   → <sharedRoot>/skills/<name>/SKILL.md    （沙箱 /shared/skills）
 *   L1 org:<org>  → <orgsRoot>/<org>/skills/<name>/SKILL.md（沙箱 /org/skills）
 *   L2 user:<uid> → <usersRoot>/<uid>/.grok/skills/<name>/ （沙箱 ~/.grok/skills，
 *                    grok config paths L2 最优先，天然覆盖 L0）
 * 沙箱挂载已就绪，落盘即生效（L0/L1 全员 ro，L2 仅本人）。
 *
 * manifest（.skills-manifest.json）按控制面 key（user 层含 uid 命名空间）记录
 * 本模块**自己装的**目录——删除只删 manifest 内的，绝不动手放内容。旧版
 * manifest 按 name 记，load 时迁移为 key。
 *
 * E3（2026-07-30）：附件（references/templates/scripts 等子树）随 SKILL.md 一起
 * 同步。控制面 /internal/skills 每条带 refsSha（附件集合指纹，null=无附件），
 * 差异或本地文件被删/被改时按清单增量拉取自愈；manifest 记录本模块管理的附件
 * （entry.refs = {relPath: sha256}），**未跟踪的手放文件永不删除**。老控制面
 * 不吐 refsSha（undefined）时整个附件逻辑跳过，双端可独立升级。
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import {
  parseLayer,
  scanSharedRefContent,
  scanSharedSkillContent,
  scanSkillContent,
  validateSkillName,
} from './skills-scan.mjs'

/** 附件相对路径白名单：拒绝越界/隐藏段/超深（与控制面 skill-refs-store 同规）。 */
const REF_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/
const REF_MAX_DEPTH = 5
/** 文本后缀才做内容扫描；其余按二进制放行。 */
const REF_TEXT_EXT = new Set(['.md', '.txt', '.json', '.py', '.mjs', '.js', '.mmd', '.sh', '.yml', '.yaml', '.csv'])

function validRefPath(relPath) {
  const p = String(relPath || '')
  if (!p || p.length > 200 || p === 'SKILL.md') return false
  if (!REF_PATH_RE.test(p)) return false
  const segs = p.split('/')
  if (segs.length > REF_MAX_DEPTH) return false
  return !segs.some((s) => s === '..' || s === '.')
}

function sha256Of(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

/** 与控制面 computeRefsSha 同构：path+sha 排序拼接再 hash；空集 null。 */
function refsShaOf(list) {
  if (!Array.isArray(list) || list.length === 0) return null
  const lines = [...list]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((r) => `${r.path}\n${r.sha256}\n`)
  return crypto.createHash('sha256').update(Buffer.from(lines.join(''), 'utf8')).digest('hex')
}

export function createSkillsSync({
  client,
  sharedRoot,
  orgsRoot,
  usersRoot,
  manifestFile,
  allowedUserUids = null,
  allowedOrgs = null,
  log = () => {},
}) {
  function resolvedScope(value) {
    const current = typeof value === 'function' ? value() : value
    return current == null ? null : current instanceof Set ? current : new Set(current)
  }

  function layerAllowed(layer, scopes = {}) {
    const lay = parseLayer(layer)
    if (!lay.ok) return false
    const userUids = scopes.userUids ?? resolvedScope(allowedUserUids)
    const orgs = scopes.orgs ?? resolvedScope(allowedOrgs)
    if (lay.kind === 'user' && userUids) return userUids.has(lay.uid)
    if (lay.kind === 'org' && orgs) return orgs.has(lay.org)
    return true
  }

  function targetDir(name, layer) {
    const lay = parseLayer(layer)
    if (!lay.ok) return null
    if (lay.kind === 'org') return path.join(orgsRoot, lay.org, 'skills', name)
    if (lay.kind === 'user') return path.join(usersRoot, lay.uid, '.grok', 'skills', name)
    return path.join(sharedRoot, 'skills', name)
  }

  async function loadManifest() {
    let m
    try {
      m = JSON.parse(await fs.readFile(manifestFile, 'utf8'))
      if (!m.installed || typeof m.installed !== 'object') return { installed: {} }
    } catch {
      return { installed: {} }
    }
    // 旧版按 name 记（无 user 层时代），迁移成控制面 key（platform/org 的 key
    // 就是 name，等值迁移；带 '/' 的已是新 key 原样保留）。
    const migrated = {}
    for (const [k, v] of Object.entries(m.installed)) {
      migrated[k] = v
    }
    return { installed: migrated }
  }

  async function saveManifest(m) {
    const tmp = `${manifestFile}.tmp.${process.pid}`
    await fs.writeFile(tmp, `${JSON.stringify(m, null, 2)}\n`)
    await fs.rename(tmp, manifestFile)
  }

  async function installOne(meta, manifest) {
    const data = await client.fetchSkillContent(meta.key)
    const skill = data?.skill
    if (!skill?.content) throw new Error('empty content')
    const buf = Buffer.from(skill.content, 'utf8')
    const sha = crypto.createHash('sha256').update(buf).digest('hex')
    if (sha !== meta.sha256) throw new Error(`sha mismatch ${sha.slice(0, 8)}≠${meta.sha256.slice(0, 8)}`)
    const scan = scanSkillContent(skill.content)
    if (!scan.ok) throw new Error(`local scan reject: ${scan.hits.join(',')}`)
    const lay = parseLayer(meta.layer)
    if (!lay.ok) throw new Error(`bad layer ${meta.layer}`)
    if (lay.kind !== 'user') {
      const privacy = scanSharedSkillContent(skill.content)
      if (!privacy.ok) throw new Error(`local privacy reject: ${privacy.hits.join(',')}`)
    }
    const dir = targetDir(meta.name, meta.layer)
    if (!dir) throw new Error(`bad layer ${meta.layer}`)
    await fs.mkdir(dir, { recursive: true })
    const file = path.join(dir, 'SKILL.md')
    const tmp = `${file}.tmp.${process.pid}`
    await fs.writeFile(tmp, buf)
    await fs.rename(tmp, file)
    const prev = manifest.installed[meta.key]
    manifest.installed[meta.key] = {
      name: meta.name,
      layer: meta.layer,
      sha256: meta.sha256,
      dir,
      ...(prev?.refs ? { refs: prev.refs } : {}),
      ...(prev?.refsSha !== undefined ? { refsSha: prev.refsSha } : {}),
    }
    log('skill installed', meta.key, meta.sha256.slice(0, 8))
    await client.reportSkillInstalled(meta.key, meta.sha256).catch(() => {})
  }

  /** tracked 附件是否在本地完好（存在且 sha 一致）。每轮自愈探测的依据。 */
  async function trackedIntact(entry) {
    const refs = entry.refs || {}
    for (const [rel, sha] of Object.entries(refs)) {
      try {
        const buf = await fs.readFile(path.join(entry.dir, rel))
        if (sha256Of(buf) !== sha) return false
      } catch {
        return false
      }
    }
    return true
  }

  /**
   * 附件对账（单 skill）。返回是否改了 manifest。
   * 原则：远端清单是唯一真源；只删**本模块跟踪过**的路径；手放文件不动。
   */
  /**
   * @param {object} refsSource 取附件用的来源 meta。L0/L1 就是自己；
   *   **L2 fork 用同名共享版**——控制面只给 platform/org 存附件（fork 语义是
   *   "正文可改"，附件属共享资源），若拿 fork 自己的 key 取，refsSha 永远是
   *   null，fork 目录里的 references/ 就永远停在人工铺过的那一版（2026-07-30
   *   实测：某用户 144 个附件里那个当晚重写过的模板就这样落后了一版）。
   */
  async function syncRefsOne(meta, manifest, refsSource = meta) {
    // 用户自装且无同名共享版 → 没有附件来源，保持现状（绝不清用户文件）
    if (!refsSource) return false
    // 老控制面（无 refsSha 字段）→ 完全跳过，双端可独立升级
    if (refsSource.refsSha === undefined) return false
    const entry = manifest.installed[meta.key]
    if (!entry?.dir) return false
    const tracked = entry.refs || {}

    // 快路径：远端指纹没变 + 本地跟踪文件完好 → 无事可做
    if (refsSource.refsSha === (entry.refsSha ?? null) && (await trackedIntact(entry))) return false

    const lay = parseLayer(meta.layer)
    if (!lay.ok) return false

    // 远端无附件：清掉本模块跟踪过的文件（手放的不动）
    if (refsSource.refsSha === null) {
      let removed = false
      for (const rel of Object.keys(tracked)) {
        await fs.rm(path.join(entry.dir, rel), { force: true }).catch(() => {})
        removed = true
      }
      if (removed || entry.refsSha !== null) {
        delete entry.refs
        entry.refsSha = null
        log('skill refs cleared', meta.key)
        return true
      }
      return false
    }

    const data = await client.fetchSkillRefs(refsSource.key)
    const remote = (Array.isArray(data?.refs) ? data.refs : []).filter((r) => validRefPath(r?.path))
    const remoteSet = new Map(remote.map((r) => [r.path, r]))
    let failed = 0
    const newTracked = {}

    for (const ref of remote) {
      const file = path.join(entry.dir, ref.path)
      let need = true
      try {
        const cur = await fs.readFile(file)
        if (sha256Of(cur) === ref.sha256) need = false
      } catch {
        need = true
      }
      if (need) {
        try {
          const one = await client.fetchSkillRef(refsSource.key, ref.path)
          const buf = Buffer.from(String(one?.ref?.contentBase64 || ''), 'base64')
          if (!buf.length) throw new Error('empty ref')
          if (sha256Of(buf) !== ref.sha256) throw new Error('ref sha mismatch')
          const ext = path.extname(ref.path).toLowerCase()
          if (REF_TEXT_EXT.has(ext)) {
            const text = buf.toString('utf8')
            const danger = scanSkillContent(text)
            if (!danger.ok) throw new Error(`ref scan reject: ${danger.hits.join(',')}`)
            if (lay.kind !== 'user') {
              // 附件走真实 ID 门（非 SKILL.md 基础门）：官方参考文档里的示例
              // 邮箱/示例 token 属合法内容，基础门会整类误杀（见 skills-scan.mjs）。
              const privacy = scanSharedRefContent(text)
              if (!privacy.ok) throw new Error(`ref privacy reject: ${privacy.hits.join(',')}`)
            }
          }
          await fs.mkdir(path.dirname(file), { recursive: true })
          const tmp = `${file}.tmp.${process.pid}`
          await fs.writeFile(tmp, buf)
          await fs.rename(tmp, file)
          log('skill ref installed', meta.key, ref.path)
        } catch (e) {
          failed += 1
          log('skill ref fail', meta.key, ref.path, String(e.message || e).slice(0, 100))
          continue
        }
      }
      newTracked[ref.path] = ref.sha256
    }

    // 远端已不存在的**跟踪**路径 → 删除（只动我们装过的，手放文件不在 tracked 里）
    for (const rel of Object.keys(tracked)) {
      if (remoteSet.has(rel)) continue
      await fs.rm(path.join(entry.dir, rel), { force: true }).catch(() => {})
      log('skill ref removed', meta.key, rel)
    }

    if (Object.keys(newTracked).length) entry.refs = newTracked
    else delete entry.refs
    // 有失败时不落指纹 → 下一轮必重试；全成才记账
    entry.refsSha = failed === 0 ? refsShaOf(remote) : null
    return true
  }

  async function removeOne(key, entry) {
    // 只删 manifest 记录的、且落在我们三个根目录内的路径（双保险）
    const dir = entry?.dir || ''
    const inRoots =
      dir.startsWith(path.join(sharedRoot, 'skills') + path.sep) ||
      dir.startsWith(orgsRoot + path.sep) ||
      dir.startsWith(usersRoot + path.sep)
    if (dir && inRoots) {
      await fs.rm(dir, { recursive: true, force: true })
      log('skill removed', key, dir)
    }
  }

  /** 一轮同步。装/删失败单条记日志不中断其余。 */
  async function runOnce() {
    if (!client?.enabled) return
    let data
    try {
      data = await client.fetchSkills()
    } catch (e) {
      log('skills-sync fetch fail', String(e.message || e).slice(0, 100))
      return
    }
    if (!Array.isArray(data?.skills)) return
    const manifest = await loadManifest()
    const scopes = {
      userUids: resolvedScope(allowedUserUids),
      orgs: resolvedScope(allowedOrgs),
    }
    let changed = false
    const remote = new Map()
    // L2 fork 的附件来源索引：fork 名 → 同名 platform meta（见 syncRefsOne 注释）
    const platformByName = new Map()
    for (const meta of data.skills) {
      if (meta?.layer === 'platform' && validateSkillName(meta.name)) {
        platformByName.set(meta.name, { ...meta, key: meta.key || meta.name })
      }
    }
    for (const meta of data.skills) {
      if (!validateSkillName(meta.name)) continue // 不信任远端名字
      if (!layerAllowed(meta.layer, scopes)) continue
      const key = meta.key || meta.name
      meta.key = key
      remote.set(key, meta)
      const cur = manifest.installed[key]
      const contentFresh = cur && cur.sha256 === meta.sha256 && cur.layer === meta.layer
      if (!contentFresh) {
        try {
          if (cur && cur.layer !== meta.layer) await removeOne(key, cur) // 换层=搬家
          await installOne(meta, manifest)
          changed = true
        } catch (e) {
          log('skills-sync install fail', key, String(e.message || e).slice(0, 120))
          continue // SKILL.md 没装上，附件不追
        }
      }
      try {
        // L2 fork 的附件跟随**同名共享版**（控制面只给共享层存附件）；
        // 用户自装且无同名共享版时 refsSource=null → 不动它的目录。
        const lay = parseLayer(meta.layer)
        const refsSource = lay.ok && lay.kind === 'user' ? platformByName.get(meta.name) || null : meta
        if (await syncRefsOne(meta, manifest, refsSource)) changed = true
      } catch (e) {
        log('skills-sync refs fail', key, String(e.message || e).slice(0, 120))
      }
    }
    for (const [key, entry] of Object.entries(manifest.installed)) {
      if (!layerAllowed(entry?.layer, scopes)) continue
      if (remote.has(key)) continue
      try {
        await removeOne(key, entry)
        delete manifest.installed[key]
        changed = true
      } catch (e) {
        log('skills-sync remove fail', key, String(e.message || e).slice(0, 120))
      }
    }
    if (changed) await saveManifest(manifest)
  }

  return { runOnce }
}
