import assert from 'node:assert/strict'
import test from 'node:test'
import net from 'node:net'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { lstat, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createSessions } from '../lib/session.mjs'
import { startLoginApplications } from './fixtures/antigravity-handoff.mjs'
import { createLoginHandoff, handoffAudience } from '../lib/antigravity-login-handoff.mjs'

test('独立入口只接受规范的 HTTPS 443 或固定 8443；不能靠端口分隔不同租户', async () => {
  const base = 'https://h.example.test'
  const site = 'dev198'
  const seat = 'u-fixture'
  const user = {uid:seat, appId:'cli_fixture'}
  const target = 'https://seat.example.test:8443/login'
  const keys = generateKeyPairSync('ed25519')
  const pem = pair => pair.publicKey.export({type:'spki', format:'pem'})
  const record = {seat, url:target, publicKey:pem(keys)}
  let reads = 0
  const check = async (rows, proofUrl = target) => createLoginHandoff(JSON.stringify(rows), base, async () => {
    reads++
    const payload = JSON.stringify({aud:handoffAudience, owner:'agent:'+seat+':'+user.appId, seat, site,
      url:proofUrl, checkedAt:Date.now(), ownerStatus:200, anonymousStatus:401, foreignStatus:403})
    return {payload, signature:sign(null,Buffer.from(payload),keys.privateKey).toString('base64url')}
  })(user,seat)
  assert.equal(await check([record]),target)
  assert.equal(await check([record],'https://seat.example.test/login'),null,'443 proof must not enable 8443')
  const validReads = reads
  for (const url of ['http://seat.example.test:8443/login','https://seat.example.test:9443/login',
    'https://seat.example.test:08443/login','https://seat.example.test:443/login','https://h.example.test:8443/login',
    'https://sub.h.example.test:8443/login','https://user@seat.example.test:8443/login',target+'?next=/',
    target+'#fragment','https://127.0.0.1:8443/login']) {
    assert.equal(await check([{...record,url}],url),null,url)
  }
  assert.equal(await check([record,{seat:'u-other',url:'https://seat.example.test/login',
    publicKey:pem(generateKeyPairSync('ed25519'))}]),null)
  assert.equal(reads,validReads,'invalid registrations must not open the receipt store')
})

for (const mode of ['verify','signed','trial','expired']) test(
  mode==='trial' || mode==='expired' ? '单席官方 CLI 入口 '+mode : mode==='verify' ? '本人首次验证与 Google 授权分别鉴权' : '正式绑定只将已就绪租户重定向至本人应用',
  {timeout:30000}, async () => {
  const verifyOnly = mode !== 'signed'
  for (const file of ['/srv/h-control/.env',new URL('../.env',import.meta.url)]) {
    await assert.rejects(lstat(file), {code:'ENOENT'}, '必须在屏蔽真实控制面配置的隔离目录运行')
  }
  const scratch = await mkdtemp(path.join(tmpdir(), 'h-portal-release-'))
  let apps, child
  try {
    const ids = ['rayman.chen','u-fixture-two','u-fixture-unenrolled']
    const users = Object.fromEntries(ids.map((uid, index) => [
      uid, {uid, active:true, name:'同名', engine:'xai', appId:'cli_fixture'+index},
    ]))
    await writeFile(path.join(scratch, 'users.json'), JSON.stringify({users}))
    apps = await startLoginApplications(scratch, Object.fromEntries(ids.slice(0,2).map(uid => [
      uid, 'agent:'+uid+':'+users[uid].appId,
    ])))
    const real = new URL('../lib/antigravity-login-handoff.mjs', import.meta.url).href
    const fixture = pathToFileURL(path.join(scratch, 'receipt.mjs')).href
    await writeFile(fileURLToPath(fixture), `
      import {readFile} from 'node:fs/promises'
      import {join} from 'node:path'
      import {createLoginHandoff as real} from ${JSON.stringify(real)}
      export const createLoginHandoff=(rows,base)=>real(rows,base,async seat=>JSON.parse(await readFile(join(${JSON.stringify(scratch)},seat+'.json'),'utf8')))
    `)
    const catalogKeys = generateKeyPairSync('ed25519')
    const catalogFixture = pathToFileURL(path.join(scratch, 'catalog.mjs')).href
    const catalogLib = new URL('../lib/antigravity-catalog.mjs', import.meta.url).href
    await writeFile(fileURLToPath(catalogFixture), `
      import { readSeatCatalog as read,acceptCatalogReadback as accept } from ${JSON.stringify(catalogLib)}
      const base = {
        readbackKey:${JSON.stringify(catalogKeys.publicKey.export({format:'pem',type:'spki'}))},
        schema:1,site:'dev198',seat:'rayman.chen',owner:'agent:rayman.chen:cli_fixture0',
        accountStatus:'SUCCESS',checkedAt:Date.now()-60000,models:[{id:'model-test',label:'Model Test'}],
        quota:[{label:'Gemini Models',buckets:[{label:'Weekly Limit Remaining',remaining:0.75,resetAt:null}]}],
      }
      export const readSeatCatalog = (u,s)=>read(u,s,async()=>base)
      export const acceptCatalogReadback = (store,u,s,body)=>accept(store,u,s,body,async()=>base)
    `)
    const hook = path.join(scratch,'resolve.mjs')
    await writeFile(hook,`export function resolve(s,c,next){
      if(s==='./lib/antigravity-catalog.mjs' && c.parentURL.endsWith('/server.mjs') && ${mode==='trial'})return {url:${JSON.stringify(catalogFixture)},shortCircuit:true}
      if(s==='qrcode')return {url:'data:text/javascript,export default {}',shortCircuit:true}
      if(s==='./lib/antigravity-login-handoff.mjs' && c.parentURL.endsWith('/server.mjs'))return {url:${JSON.stringify(fixture)},shortCircuit:true}
      return next(s,c)
    }`)
    const loader = path.join(scratch,'loader.mjs')
    await writeFile(loader,`import {register} from 'node:module';register(${JSON.stringify(pathToFileURL(hook).href)})`)
    const portProbe = net.createServer()
    await new Promise((resolve,reject) => portProbe.once('error',reject).listen(0,'127.0.0.1',resolve))
    const port = portProbe.address().port
    await new Promise(resolve => portProbe.close(resolve))
    const base = 'http://127.0.0.1:'+port
    const secret = () => randomBytes(32).toString('base64url')
    const sessionSecret = secret()
    const admissionToken = secret()
    const appPath = fileURLToPath(new URL('../server.mjs', import.meta.url))
    child = spawn(process.execPath,['--import',loader,appPath],{cwd:scratch,stdio:'ignore',env:{
      HOME:scratch, PATH:path.dirname(process.execPath), HOST:'127.0.0.1',PORT:String(port),BASE_URL:base,
      DATA_DIR:scratch, VAULT_KEY_FILE:path.join(scratch,'vault'), SERVICE_TOKEN:secret(), ADMIN_PASSWORD:secret(),
      SESSION_SECRET:sessionSecret, H_AGY_ADMISSION_TOKEN:admissionToken,
      H_AGY_SEAT01_CLI_TRIAL_UNTIL: ['trial','expired'].includes(mode) ? String(Math.floor(Date.now()/1000)+(mode==='trial'?3600:-60)) : '',
      H_AGY_SEAT01_VERIFY: verifyOnly ? '1' : '0',
      H_AGY_LOGIN_SEATS:JSON.stringify(ids.slice(0,2).map(uid=>({site:'dev198',owner:'agent:'+uid,seat:uid,appId:users[uid].appId}))),
      H_AGY_LOGIN_APPLICATIONS:JSON.stringify(apps.registrations),
    }})
    const sessions = createSessions({secret:sessionSecret,baseUrl:base})
    const request = (route,uid,headers={}) => fetch(base+route,{redirect:'manual',
      headers:{...(uid?{Cookie:sessions.issueCookie(uid).split(';')[0]}:{}),...headers},signal:AbortSignal.timeout(2500)})
    let ready = false
    for (let attempt=0; attempt<75 && child.exitCode===null; attempt++) {
      try { if ((await request('/healthz')).ok) {ready=true;break} } catch {}
      await delay(80)
    }
    assert.ok(ready,'isolated control plane did not start')
    const entry='/antigravity/personal-login'
    const row='data-provider="antigravity"'
    const auth={Authorization:'Bearer '+admissionToken}
    for (const [index,uid] of ids.slice(0,2).entries()) {
      const other=ids[1-index]
      const admission='/internal/antigravity/seat-admission/'+uid
      assert.equal((await request(admission,uid)).status,404)
      assert.equal((await request(admission,null,auth)).status,401)
      assert.equal((await request(admission,other,auth)).status,403)
      const admitted=await request(admission,uid,auth)
      assert.equal(admitted.status,204)
      assert.equal(admitted.headers.get('x-h-agy-group'),'h-agy:'+uid)
      assert.equal((await request(entry,uid)).status,503)
      assert.ok(!(await (await request('/dashboard',uid)).text()).includes(row))
      const verification = '/antigravity/verify-seat'
      const inPilot = verifyOnly && index === 0
      const before = await (await request('/dashboard',uid)).text()
      assert.equal(before.includes('href="'+verification+'"'),inPilot && mode!=='trial')
      assert.equal(before.includes('href="https://agy-seat-01.kidshub.cn:8443/cli-login/"'),inPilot && mode==='trial')
      if (mode === 'trial') {
        const save = (who,body,origin=base) => fetch(base+'/api/antigravity/model-preference',{
          method:'POST',headers:{Origin:origin,'Content-Type':'application/json',
            ...(who ? {Cookie:sessions.issueCookie(who).split(';')[0]} : {})},body:JSON.stringify(body)})
        assert.equal(before.includes('data-provider="antigravity-catalog"'),inPilot)
        if (inPilot) {
          assert.match(before, /value="antigravity" disabled/)
          assert.match(before, /剩余 75%/)
          assert.match(before, /data-provider="antigravity-catalog"/)
          for (const script of before.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(script[1])
          assert.equal((await save(null,{model:'model-test'})).status,401)
          assert.equal((await save(uid,{model:'model-test'},'https://invalid.example')).status,403)
          assert.equal((await save(uid,{model:'not-a-model'})).status,409)
          assert.equal((await save(uid,{uid:other,model:'model-test'})).status,400)
          assert.equal((await save(uid,{model:'model-test'})).status,200)
          const refreshed = await (await request('/dashboard',uid)).text()
          assert.match(refreshed,/value="model-test" selected/)
          assert.match(refreshed,/value="xai" checked/)
          assert.equal((await save(uid,{model:''})).status,200)
          const payload = Buffer.from(JSON.stringify({aud:'h-seat-catalog-v1',seat:uid,op:'models',at:Date.now(),
            result:[{id:'updated-model',label:'Updated model'}]}))
          const signed = {body:payload.toString('base64url'),signature:sign(null,payload,catalogKeys.privateKey).toString('base64url')}
          const push = (who,body) => fetch(base+'/api/antigravity/catalog-readback',{method:'POST',headers:{
            Origin:base,'Content-Type':'application/json',Cookie:sessions.issueCookie(who).split(';')[0]},body:JSON.stringify(body)})
          assert.equal((await push(other,signed)).status,403)
          assert.equal((await push(uid,{...signed,body:signed.body.slice(0,-4)})).status,409)
          assert.equal((await push(uid,signed)).status,200)
          const updated = await (await request('/dashboard',uid)).text()
          assert.ok(updated.includes('Updated model') && updated.includes('剩余 75%'))
          assert.equal((await save(uid,{model:'model-test'})).status,409)
          assert.equal((await save(uid,{model:'updated-model'})).status,200)
          assert.match(updated,/value="xai" checked/)

        } else {
          assert.equal((await save(uid,{model:'model-test'})).status,403)
          assert.ok(!before.includes('Model Test'))
        }
      }
      const verify = await request(verification,uid)
      assert.equal(verify.status,inPilot?303:403)
      assert.equal(verify.headers.get('location'),inPilot?'https://agy-seat-01.kidshub.cn:8443/verify-seat':null)
      assert.equal((await request(verification+'?seat=rayman.chen',uid)).status,403)
      await apps.attest(uid)
      if (inPilot) {
        assert.equal((await request(entry,uid)).status,503)
        assert.ok(!(await (await request('/dashboard',uid)).text()).includes('href="'+entry+'"'))
        continue
      }
      const html=await (await request('/dashboard',uid)).text()
      assert.ok(html.indexOf(row)>html.indexOf('订阅绑定') && html.indexOf(row)<html.indexOf(' 对话引擎</div>'))
      assert.ok(html.slice(html.indexOf(row),html.indexOf(row)+800).includes('href="'+entry+'"'))
      const redirect=await request(entry,uid)
      assert.equal(redirect.status,303)
      assert.equal(redirect.headers.get('referrer-policy'),'no-referrer')
      const destination=redirect.headers.get('location')
      assert.equal(destination,apps.registrations[index].url)
      assert.equal(new URL(destination).port,index===0?'8443':'')
      assert.equal(await apps.get(destination,uid),200)
      assert.equal(await apps.get(destination,other),403)
      assert.equal(await apps.get(destination,null),401)
      await apps.attest(uid,{checkedAt:Date.now()-301000})
      assert.equal((await request(entry,uid)).status,503)
    }
    for (const uid of [null,ids[2]]) {
      assert.equal((await request('/antigravity/verify-seat',uid)).status,403)
      const denied=await request(entry,uid)
      assert.equal(denied.status,403)
      assert.equal(denied.headers.get('location'),null)
    }
  } finally {
    if (child?.pid && child.exitCode===null && child.signalCode===null) {
      const closed=once(child,'exit')
      child.kill('SIGTERM')
      const timer=setTimeout(()=>child.kill('SIGKILL'),2000)
      try { await closed } finally { clearTimeout(timer) }
    }
    if (apps) await apps.close()
    await rm(scratch,{recursive:true,force:true})
  }
})

test('模型目录只描述对应所有者的最近 CLI 回读，过期目录不能保存新选择', async () => {
  const {catalogFor} = await import('../lib/antigravity-catalog.mjs')
  const user = {uid:'a',personId:'p-example',active:true}
  const record = {schema:1,seat:'rayman.chen',owner:'person:p-example',site:'dev198',checkedAt:1000,accountStatus:'SUCCESS',
    models:[{id:'model-a',label:'Test model'}],quota:[{label:'Gemini',buckets:[{label:'Week',remaining:1,resetAt:null}]}]}
  assert.equal(catalogFor(record,user,record.seat,1000).stale,false)
  assert.equal(catalogFor(record,user,record.seat,86401000).stale,true)
  assert.equal(catalogFor(record,{...user,personId:'different'},record.seat,1000),null)
  assert.equal(catalogFor(record,user,'wrong-seat',1000),null)
  assert.equal(catalogFor({...record,accountStatus:'ERROR'},user,record.seat,1000),null)
  assert.equal(catalogFor({...record,models:[...record.models,...record.models]},user,record.seat,1000),null)
  assert.equal(catalogFor({...record,quota:[{label:'<html>',buckets:[]}]},user,record.seat,1000),null)
})
