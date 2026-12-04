import https from 'node:https'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { handoffAudience } from '../../lib/antigravity-login-handoff.mjs'

export async function startLoginApplications(dir, owners) {
  const seats = Object.keys(owners)
  const records = seats.map((seat, index) => {
    const hostname = 'app-' + index + '.example.test'
    const keys = generateKeyPairSync('ed25519')
    const entry = index === 0 ? '/settings/agents?agent=antigravity' : '/login'
    const authority = index === 0 ? hostname + ':8443' : hostname
    return { seat, hostname, authority, entry, url: 'https://' + authority + entry, keys, session: randomUUID() }
  })
  const keyFile = path.join(dir, 'fixture-tls.key')
  const certFile = path.join(dir, 'fixture-tls.crt')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=example.test', '-addext', 'subjectAltName=' + records.map(record => 'DNS:' + record.hostname).join(','),
    '-keyout', keyFile, '-out', certFile], { stdio: 'pipe' })
  const cert = await readFile(certFile)
  const app = https.createServer({key:await readFile(keyFile),cert}, (req, res) => {
    const record = records.find(entry => entry.authority === req.headers.host && entry.hostname === req.socket.servername)
    if (!record || req.url !== record.entry) return res.writeHead(404).end()
    const cookie = req.headers.cookie
    res.writeHead(!cookie ? 401 : cookie === 'fixture_session=' + record.session ? 200 : 403).end()
  })
  await new Promise((resolve,reject) => app.once('error',reject).listen(0,'127.0.0.1',resolve))
  const get = (destination, seat) => new Promise((resolve,reject) => {
    const target = new URL(destination)
    const identity = records.find(record => record.seat === seat)
    const request = https.get({ host:'127.0.0.1',port:app.address().port,servername:target.hostname,
      ca:cert, path:target.pathname+target.search, agent:false,headers:{ Host:target.host,...(identity ? {Cookie:'fixture_session=' + identity.session} : {}) } },
      res => { res.resume(); resolve(res.statusCode) })
    request.on('error',reject)
  })
  async function attest(seat, overrides = {}, signer = seat) {
    const target = records.find(record => record.seat === seat)
    const foreign = records.find(record => record.seat !== seat)
    const [ownerStatus, anonymousStatus, foreignStatus] = await Promise.all(
      [seat, null, foreign.seat].map(identity => get(target.url, identity)))
    const payload = JSON.stringify({aud:handoffAudience, site:'dev198', seat, owner:owners[seat], url:target.url,
      checkedAt:Date.now(), ownerStatus, anonymousStatus, foreignStatus, ...overrides})
    const signature = sign(null,Buffer.from(payload),records.find(record => record.seat === signer).keys.privateKey).toString('base64url')
    await writeFile(path.join(dir,seat+'.json'),JSON.stringify({payload,signature}))
  }
  return {get,attest, close:() => new Promise(resolve => app.close(resolve)), registrations:records.map(({seat,url,keys}) =>
    ({seat,url,publicKey:keys.publicKey.export({type:'spki',format:'pem'})}))}
}
