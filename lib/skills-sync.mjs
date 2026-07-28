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
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import {
  parseLayer,
  scanSharedSkillContent,
  scanSkillContent,
  validateSkillName,
} from './skills-scan.mjs'

export function createSkillsSync({
  client,
  sharedRoot,
  orgsRoot,
  usersRoot,
  manifestFile,
  log = () => {},
}) {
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
    manifest.installed[meta.key] = { name: meta.name, layer: meta.layer, sha256: meta.sha256, dir }
    log('skill installed', meta.key, meta.sha256.slice(0, 8))
    await client.reportSkillInstalled(meta.key, meta.sha256).catch(() => {})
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
    let changed = false
    const remote = new Map()
    for (const meta of data.skills) {
      if (!validateSkillName(meta.name)) continue // 不信任远端名字
      const key = meta.key || meta.name
      meta.key = key
      remote.set(key, meta)
      const cur = manifest.installed[key]
      if (cur && cur.sha256 === meta.sha256 && cur.layer === meta.layer) continue
      try {
        if (cur && cur.layer !== meta.layer) await removeOne(key, cur) // 换层=搬家
        await installOne(meta, manifest)
        changed = true
      } catch (e) {
        log('skills-sync install fail', key, String(e.message || e).slice(0, 120))
      }
    }
    for (const [key, entry] of Object.entries(manifest.installed)) {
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
