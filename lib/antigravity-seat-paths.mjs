import { createHash } from 'node:crypto'
import { validAgyTenantId } from '../control-plane/lib/antigravity-tenant-id.mjs'

// The original seat keeps its existing mounts. Short names keep file socket
// paths below Linux's limit. Never fall back to another seat's runtime.
export function seatPaths(uid) {
  if (!validAgyTenantId(uid)) throw Error('无效的 Antigravity 席位')
  const key=uid==='rayman.chen'?'rayman':createHash('sha256').update(uid).digest('hex').slice(0,32)
  const run='/run/h-agy-'+key
  return {key,work:'/var/lib/h-agy-'+key+'-runtime/work',socket:run+'-exec/cli.sock',
    files:run+'-exec-files',scope:run+'-scope-card.sock',review:run+'-review',
    pending:run+'-review/requests',decisions:run+'-review/decisions'}
}
