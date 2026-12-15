import { constants } from 'node:fs'
import { chmod, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const extractor = fileURLToPath(new URL('../ops/antigravity/seat-runtime/docx_text.py', import.meta.url))

async function wordPreview(source, folder, relative) {
  const name = 'word-' + createHash('sha256').update(relative).digest('hex').slice(0, 24) + '.txt'
  // Inbound filenames have an ordinal prefix. Use a separate reserved name for the derived text.
  const temp = path.join(folder, '.' + randomUUID())
  try {
    const { stdout } = await execute('/usr/bin/python3', ['-IB', extractor, source], {maxBuffer:256 * 1024 + 16, timeout:8000})
    await writeFile(temp, stdout, {flag:'wx', mode:0o640})
    await chmod(temp, 0o640)
    await rename(temp, path.join(folder, name))
    return {file:relative, text:'./inputs/' + path.join(path.dirname(relative), name)}
  } catch (error) {
    if (error.code !== 2) throw error
    await rm(path.join(folder, name), {force:true})
    return {file:relative, error:'此 Word 正文为空、超限、已加密或文件无效'}
  } finally {
    await rm(temp, {force:true})
  }
}

// The bridge stores received files under the H worker's uid with mode 0600.
// Copy only files from the trusted inbound message batch into the seat's read-only inputs.
export async function projectInboundFiles(inputs, messageIds, workspace, jobRoot) {
  const previews = []
  const inbox = path.join(workspace, '.inbound-media')
  for (const item of inputs || []) {
    const relative = path.relative(inbox, item.path)
    const [day, message, name, ...extra] = relative.split(path.sep)
    if (extra.length || !/^\d{4}-?\d{2}-?\d{2}$/.test(day) || !messageIds.includes(message) ||
        !/^om_[\w-]+$/.test(message) || !name || name === '..' || !Number.isSafeInteger(item.bytes) || item.bytes < 1 ||
        path.join(inbox, relative) !== item.path || await realpath(item.path) !== item.path) {
      throw new Error('无法核对本次飞书附件')
    }
    const folder = path.join(jobRoot, 'inputs', day, message)
    await mkdir(folder, {recursive:true, mode:0o750})
    for (const dir of [path.join(jobRoot,'inputs'),path.dirname(folder),folder]) await chmod(dir,0o750)
    const source = await open(item.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const temp = path.join(folder, '.' + randomUUID())
    try {
      const st = await source.stat({bigint:true})
      if (!st.isFile() || st.nlink !== 1n || st.size !== BigInt(item.bytes)) throw new Error('附件已变化')
      const out = await open(temp, 'wx', 0o640)
      try {
        // Stream from the verified descriptor. Finish the stream before replacing a prior projection.
        await pipeline(source.createReadStream({start:0,end:item.bytes-1}), out.createWriteStream())
        await chmod(temp,0o640)
        const confirmed = await open(item.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        try {
          const after = await confirmed.stat({bigint:true})
          if (after.ino !== st.ino || after.dev !== st.dev || after.ctimeNs !== st.ctimeNs || after.size !== st.size) throw new Error('附件已变化')
        } finally {await confirmed.close()}
        const target = path.join(folder,name)
        await rename(temp,target)
        if (/\.docx$/i.test(name)) previews.push(await wordPreview(target, folder, relative))
      } finally {await out.close()}
    } finally {await source.close();await rm(temp,{force:true})}
  }
  return previews
}
