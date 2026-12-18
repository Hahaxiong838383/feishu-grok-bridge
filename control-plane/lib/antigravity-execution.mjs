import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { validAgyTenantId } from './antigravity-tenant-id.mjs'

const root='/etc/h-platform/antigravity/execution'
const checks=['owner-routing','model','memory','harness','skills','permission','private-file','long-task','switch-back']
const sha=x=>/^[a-f0-9]{64}$/.test(x||'')
async function rootFile(file,max) {
  for(let p=path.dirname(file);p!=='/';p=path.dirname(p)) {
    const st=await lstat(p)
    if(!st.isDirectory() || st.uid!==0 || (st.mode&0o022)) throw new Error('untrusted release directory')
  }
  const fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const st=await fd.stat()
    if(!st.isFile() || st.uid!==0 || st.nlink!==1 || (st.mode&0o022) || st.size>max) throw new Error('invalid release file')
    return await fd.readFile()
  } finally {await fd.close()}
}
export async function canRunAntigravity(user,boundSeat,build,actualCli) {
  const seat=user?.uid
  if(!validAgyTenantId(seat) || boundSeat!==seat || user.active!==true || !user.appId || user.executionSite!=='dev198' ||
     !/^[a-f0-9]{40}$/.test(build||'')) return false
  try {
    const r=JSON.parse(await rootFile(path.join(root,seat+'.json'),8192))
    // New seats bind the organisation in the root-owned execution receipt.
    const org=seat==='rayman.chen'?'d-aea827':r.org
    if(org!==(user.org||null))return false
    if(r.schema!==1 || r.uid!==seat || r.appId!==user.appId || r.site!=='dev198' || r.commit!==build ||
       !sha(r.cliSha256) || (actualCli && actualCli!==r.cliSha256) || !sha(r.evidenceSha256)) return false
    const bytes=await rootFile(path.join(root,r.evidenceSha256+'.json'),160000)
    if(createHash('sha256').update(bytes).digest('hex')!==r.evidenceSha256) return false
    const data=JSON.parse(bytes)
    if(data.commit!==build || data.uid!==seat || data.appId!==r.appId || data.cliSha256!==r.cliSha256) return false
    for(const key of checks) {
      const hash=data.checks?.[key]?.receipt
      if(!sha(hash))return false
      const receipt=await rootFile(path.join(root,'evidence',hash+'.json'),120000)
      if(createHash('sha256').update(receipt).digest('hex')!==hash)return false
      const item=JSON.parse(receipt)
      if(item.check!==key || item.site!=='dev198' || item.seat!==seat || item.commit!==build || item.cliSha256!==r.cliSha256 ||
         !Number.isSafeInteger(item.checkedAt) || item.verified!==true || !item.observations || typeof item.observations!=='object')return false
    }
    return true
  } catch {return false}
}
