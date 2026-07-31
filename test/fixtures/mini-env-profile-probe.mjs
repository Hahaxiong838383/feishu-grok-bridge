import fs from 'node:fs/promises'
import path from 'node:path'

import { ensureProfileScaffold } from '../../lib/profile-files.mjs'

const uid = 'mini-env-probe'
await ensureProfileScaffold(uid)
const soul = path.join(process.env.H_USERS_ROOT, uid, 'SOUL.md')
await fs.access(soul)
console.log(JSON.stringify({ ok: true, root: process.env.H_USERS_ROOT }))
