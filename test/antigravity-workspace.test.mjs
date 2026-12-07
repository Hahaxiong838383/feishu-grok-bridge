import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { projectAntigravityWorkspace } from '../lib/antigravity-workspace.mjs'

test('project the H profile and choose personal, then organization, then platform skills', async t => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'agy-workspace-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const opts = Object.fromEntries(['destination','userRoot','orgRoot','sharedRoot'].map(key => [key,path.join(root,key)]))
  for (const p of Object.values(opts)) await mkdir(p)
  const skills = [path.join(opts.userRoot,'.grok/skills'),path.join(opts.orgRoot,'skills'),path.join(opts.sharedRoot,'skills')]
  for (const [i, dir] of skills.entries()) {
    for (const name of ['same', ...['personal','team','base'].slice(i)]) {
      const target = path.join(dir,name)
      await mkdir(target,{recursive:true})
      await writeFile(path.join(target,'SKILL.md'),String(i))
    }
  }
  const soul = path.join(opts.userRoot,'SOUL.md')
  await writeFile(soul,'seat-style')
  const first = await projectAntigravityWorkspace(opts)
  assert.match(await readFile(path.join(opts.destination,'AGENTS.md'),'utf8'), /seat-style/)
  assert.equal(first.skills.find(x=>x.relative.endsWith('/same')).source,path.join(skills[0],'same'))
  await rm(path.join(skills[0],'same'),{recursive:true})
  await writeFile(soul,'updated-seat-style')
  opts.destination = path.join(root,'updated')
  await mkdir(opts.destination)
  const second = await projectAntigravityWorkspace(opts)
  assert.equal(second.skills.find(x=>x.relative.endsWith('/same')).source,path.join(skills[1],'same'))
  assert.match(await readFile(path.join(opts.destination,'AGENTS.md'),'utf8'), /updated-seat-style/)
  assert.equal(await readFile(soul,'utf8'),'updated-seat-style')
  await rm(soul)
  await symlink(path.join(opts.sharedRoot,'skills/same/SKILL.md'),soul)
  opts.destination = path.join(root,'rejected')
  await mkdir(opts.destination)
  await assert.rejects(projectAntigravityWorkspace(opts), /unexpected link/)
})
