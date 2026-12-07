import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { workerDependencyTree } from '../../../scripts/worker-deps.mjs'

// Generate the inventory from the full source checkout. A walk of the staged
// directory alone cannot discover imports whose target was omitted from the package.
const [source, staged] = process.argv.slice(2)
if (!source || !staged || path.resolve(source) === path.resolve(staged)) {
  throw new Error('Provide the full source checkout and a separate staged release')
}
const entries = ['bridge.mjs', 'runner-worker.mjs']
const files = new Set(entries.flatMap(entry => workerDependencyTree(source, entry)))
const digest = createHash('sha256')
for (const name of [...files].sort()) {
  const actual = await readFile(path.join(staged, name))
  if (!actual.equals(await readFile(path.join(source, name)))) throw new Error('Release source mismatch: ' + name)
  digest.update(name).update('\0').update(createHash('sha256').update(actual).digest())
}
console.log(JSON.stringify({ entries, files: files.size, sha256: digest.digest('hex') }))
