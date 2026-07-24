/**
 * D2 skills 市场 · 执行面同步器。
 *
 * 控制面是 skills 的 source of truth（管理台装/删，安全门在那）。本模块定时
 * 拉 /internal/skills 元数据 → sha 有差异才拉正文 → **装前复扫**（纵深防御，
 * 不信任单端）→ 原子落盘：
 *   L0 platform  → <sharedRoot>/skills/<name>/SKILL.md   （沙箱 /shared/skills）
 *   L1 org:<org> → <orgsRoot>/<org>/skills/<name>/SKILL.md（沙箱 /org/skills）
 * 沙箱三层挂载 D1 已就绪，落盘即对所有 user 沙箱可见（ro）。
 *
 * manifest（.skills-manifest.json）记录本模块**自己装的** skill——删除只删
 * manifest 里有的目录，绝不动管理员手放的其它目录。
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { parseLayer, scanSkillContent, validateSkillName } from './skills-scan.mjs'

export function createSkillsSync({ client, sharedRoot, orgsRoot, manifestFile, log = () => {} }) {
  function targetDir(name, layer) {
    const lay = parseLayer(layer)
    if (!lay.ok) return null
    return lay.kind === 'org'
      ? path.join(orgsRoot, lay.org, 'skills', name)
      : path.join(sharedRoot, 'skills', name)
  }

  async function loadManifest() {
    try {
      const m = JSON.parse(await fs.readFile(manifestFile, 'utf8'))
      if (!m.installed || typeof m.installed !== 'object') return { installed: {} }
      return m
    } catch {
      return { installed: {} }
    }
  }

  async function saveManifest(m) {
    const tmp = `${manifestFile}.tmp.${process.pid}`
    await fs.writeFile(tmp, `${JSON.stringify(m, null, 2)}\n`)
    await fs.rename(tmp, manifestFile)
  }

  async function installOne(meta, manifest) {
    const data = await client.fetchSkillContent(meta.name)
    const skill = data?.skill
    if (!skill?.content) throw new Error('empty content')
    const buf = Buffer.from(skill.content, 'utf8')
    const sha = crypto.createHash('sha256').update(buf).digest('hex')
    if (sha !== meta.sha256) throw new Error(`sha mismatch ${sha.slice(0, 8)}≠${meta.sha256.slice(0, 8)}`)
    const scan = scanSkillContent(skill.content)
    if (!scan.ok) throw new Error(`local scan reject: ${scan.hits.join(',')}`)
    const dir = targetDir(meta.name, meta.layer)
    if (!dir) throw new Error(`bad layer ${meta.layer}`)
    await fs.mkdir(dir, { recursive: true })
    const file = path.join(dir, 'SKILL.md')
    const tmp = `${file}.tmp.${process.pid}`
    await fs.writeFile(tmp, buf)
    await fs.rename(tmp, file)
    manifest.installed[meta.name] = { layer: meta.layer, sha256: meta.sha256, dir }
    log('skill installed', meta.name, meta.layer, meta.sha256.slice(0, 8))
    await client.reportSkillInstalled(meta.name, meta.sha256).catch(() => {})
  }

  async function removeOne(name, entry) {
    // 只删 manifest 记录的、且落在我们两个根目录内的路径（双保险）
    const dir = entry?.dir || ''
    const inRoots = dir.startsWith(path.join(sharedRoot, 'skills') + path.sep)
      || dir.startsWith(orgsRoot + path.sep)
    if (dir && inRoots) {
      await fs.rm(dir, { recursive: true, force: true })
      log('skill removed', name, dir)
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
      remote.set(meta.name, meta)
      const cur = manifest.installed[meta.name]
      if (cur && cur.sha256 === meta.sha256 && cur.layer === meta.layer) continue
      try {
        if (cur && cur.layer !== meta.layer) await removeOne(meta.name, cur) // 换层=搬家
        await installOne(meta, manifest)
        changed = true
      } catch (e) {
        log('skills-sync install fail', meta.name, String(e.message || e).slice(0, 120))
      }
    }
    for (const [name, entry] of Object.entries(manifest.installed)) {
      if (remote.has(name)) continue
      try {
        await removeOne(name, entry)
        delete manifest.installed[name]
        changed = true
      } catch (e) {
        log('skills-sync remove fail', name, String(e.message || e).slice(0, 120))
      }
    }
    if (changed) await saveManifest(manifest)
  }

  return { runOnce }
}
