/** Serialize same-file mutations while allowing different files to proceed concurrently. */
import fs from 'node:fs/promises'
import path from 'node:path'

const queues = new Map()
let registration = Promise.resolve()

async function canonicalKey(file) {
  const absolute = path.resolve(file)
  try {
    return await fs.realpath(absolute)
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err
  }
  try {
    return path.join(await fs.realpath(path.dirname(absolute)), path.basename(absolute))
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err
    return absolute
  }
}

export async function withFileMutationQueue(file, fn) {
  const registered = registration.then(async () => {
    const key = await canonicalKey(file)
    const current = queues.get(key) || Promise.resolve()
    let release = () => {}
    const next = new Promise((resolve) => {
      release = resolve
    })
    const chained = current.then(() => next)
    queues.set(key, chained)
    return { key, current, chained, release }
  })
  registration = registered.then(() => undefined, () => undefined)
  const { key, current, chained, release } = await registered
  await current
  try {
    return await fn()
  } finally {
    release()
    if (queues.get(key) === chained) queues.delete(key)
  }
}

export async function atomicWriteJson(file, value, { mode = 0o600 } = {}) {
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  try {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(temp, JSON.stringify(value), { encoding: 'utf8', mode })
    await fs.rename(temp, file)
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {})
  }
}
