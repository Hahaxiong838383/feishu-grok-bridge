import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { PROFILE_PATHS, renderProfileRuntimeContext, stripManagedBlocks } from './profile-topology.mjs'

async function regularBytes(file, limit) {
  if (await realpath(file) !== file) throw new Error('unexpected link in Antigravity workspace sources')
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await fd.stat({ bigint: true })
    if (!before.isFile() || before.size > BigInt(limit)) throw new Error('invalid Antigravity workspace source')
    const bytes = await fd.readFile()
    const after = await fd.stat({ bigint: true })
    if (before.size !== after.size || before.ctimeNs !== after.ctimeNs) throw new Error('workspace source changed')
    return bytes
  } finally {
    await fd.close()
  }
}

async function optionalEntries(dir) {
  try {
    if (await realpath(dir) !== dir) throw new Error('unexpected skill directory link')
    return await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

// Write to a fresh, private task directory, then mount the projection read-only in the seat.
export async function projectAntigravityWorkspace({ userRoot, orgRoot, sharedRoot, destination }) {
  if (await realpath(destination) !== destination || !(await lstat(destination)).isDirectory()) {
    throw new Error('invalid Antigravity projection destination')
  }
  const sources = {}
  for (const [name, rel] of Object.entries(PROFILE_PATHS)) {
    try {
      const bytes = await regularBytes(path.join(userRoot, rel), 1024 * 1024)
      sources[name] = stripManagedBlocks(bytes.toString('utf8')).trim()
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  const context = renderProfileRuntimeContext({ soul: sources.soul, global: sources['agents-global'],
    workspace: sources['agents-workspace'], rules: sources.rules })
  await writeFile(path.join(destination, 'AGENTS.md'), context, { flag:'wx', mode:0o600 })
  const selected = new Map()
  const layers = [path.join(userRoot, '.grok/skills'), orgRoot && path.join(orgRoot, 'skills'), path.join(sharedRoot, 'skills')]
  const target = path.join(destination, '.agents/skills')
  await mkdir(target, { recursive: true, mode: 0o700 })
  for (const dir of layers.filter(Boolean)) {
    for (const item of await optionalEntries(dir)) {
      if (!item.isDirectory() || selected.has(item.name)) continue
      if (!/^[\p{L}\p{N}_.-]{1,100}$/u.test(item.name)) throw new Error('invalid skill name')
      const source = path.join(dir, item.name)
      const assets = await optionalEntries(source)
      if (!assets.some(file => file.name === 'SKILL.md' && file.isFile())) continue
      // Keep supporting scripts and reference files with their skill. The launcher mounts
      // each selected directory separately and read-only; no host path goes into the model prompt.
      if (await realpath(source) !== source) throw new Error('invalid skill source')
      const relative = path.join('.agents/skills', item.name)
      await mkdir(path.join(destination, relative), {mode:0o700})
      selected.set(item.name, {source, relative})
    }
  }
  return {skills:[...selected.values()]}
}
