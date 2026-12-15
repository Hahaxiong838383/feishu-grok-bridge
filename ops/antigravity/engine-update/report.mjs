// Runs as the bridge account. The privileged installer never parses a tenant
// environment file, receives a control token, or accepts a URL from the UI.
import {readFile} from 'node:fs/promises'
let raw=''
for await (const chunk of process.stdin) raw+=chunk
const input=JSON.parse(raw)
const host='https://ai.kidshub.cn'
if(process.env.H_CONTROL_URL?.replace(/\/$/,'')!==host || !process.env.H_CONTROL_TOKEN)throw Error('control configuration')
const data=JSON.parse(await readFile('/srv/h-platform/users.json','utf8'))
const user=data.users.find(x=>x.uid==='rayman.chen' && x.executionSite==='dev198' && x.active)
if(!user?.appId)throw Error('seat unavailable')
const response=await fetch(host+'/internal/antigravity/updates',{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
  headers:{'content-type':'application/json',authorization:'Bearer '+process.env.H_CONTROL_TOKEN},
  body:JSON.stringify({...input,uid:user.uid,appId:user.appId})
})
if(!response.ok)throw Error('control HTTP '+response.status)
const {ok,request}=await response.json()
if(!ok)throw Error('status rejected')
console.log(JSON.stringify(request ?? null))
