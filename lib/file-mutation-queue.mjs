import fs from 'node:fs/promises'
import path from 'node:path'

const queues = new Map()

async function canonical(file) {
  const absolute = path.resolve(String(file))
  try {
    return await fs.realpath(absolute)
  } catch {
    return absolute
  }
}

export async function enqueueFileMutation(file, mutation) {
  const key = await canonical(file)
  const previous = queues.get(key) || Promise.resolve()
  const run = previous.then(() => mutation(key))
  const tail = run.then(() => undefined, () => undefined)
  queues.set(key, tail)
  try {
    return await run
  } finally {
    if (queues.get(key) === tail) queues.delete(key)
  }
}

export async function atomicWriteFile(file, content, options = 'utf8') {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  await fs.writeFile(temp, content, options)
  await fs.rename(temp, file)
}

export function fileMutationQueueSnapshot() {
  return { files: queues.size }
}
