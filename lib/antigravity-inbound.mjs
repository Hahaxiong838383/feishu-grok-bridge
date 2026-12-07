import { constants } from 'node:fs'
import { chmod, mkdir, open, realpath, rename, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

// The bridge stores received files under the H worker's uid with mode 0600.
// Copy only files from the trusted inbound message batch into the seat's read-only inputs.
export async function projectInboundFiles(inputs, messageIds, workspace, jobRoot) {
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
        await rename(temp,path.join(folder,name))
      } finally {await out.close()}
    } finally {await source.close();await rm(temp,{force:true})}
  }
}
