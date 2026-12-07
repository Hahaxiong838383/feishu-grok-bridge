// Run as the execution-site service user, after the operator has authorized an actual reset
// and two user-identity messages in this private chat. Keep raw Feishu IDs on the site.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { resolveSandboxSpec } from '../lib/sandbox.mjs'
import { stickyMapKey } from '../lib/session-key.mjs'
import { createTenantLarkCli } from '../lib/tenant-lark-cli.mjs'

const [uid, chatId, flag] = process.argv.slice(2)
const button = flag === '--wait-for-click-and-send'
assert.ok((button || flag === '--send-and-reset') && /^[\w.-]+$/.test(uid) && /^oc_\w+$/.test(chatId), '需指定本人席位、原私聊和 --send-and-reset')
const json = async file => JSON.parse(await readFile(file, 'utf8'))
const user = (await json('/srv/h-platform/users.json')).users.find(u => u.uid === uid && u.active &&
  u.executionSite === 'dev198' && u.engine === 'antigravity')
assert.ok(user?.appId && user.feishuOpenId)
const root = path.join('/srv/h-platform/users', uid), cwd = path.join(root, 'workspace')
const spec = await resolveSandboxSpec({kind:'user', uid, engine:user.engine, org:user.org, allowedRoots:[root], cwd})
const cli = createTenantLarkCli(spec)
const get = (api, params) => cli(['api','GET',api,'--as','user',...(params ? ['--params', JSON.stringify(params)] : [])])
const items = async () => (await get('/open-apis/im/v1/messages', {container_id_type:'chat',container_id:chatId,card_msg_content_type:'user_card_content',
  page_size:50,sort_type:'ByCreateTimeDesc'})).items.filter(m => m.chat_id === chatId)
const fromUser = m => m.sender?.sender_type === 'user' && m.sender?.id === user.feishuOpenId
const cardTitle = m => JSON.parse(m.body.content).header?.title?.content || ''
const fromBot = m => m.sender?.sender_type === 'app' && m.sender?.id === user.appId
assert.equal((await get('/open-apis/authen/v1/user_info')).open_id, user.feishuOpenId)
assert.equal((await get('/open-apis/im/v1/chats/'+chatId)).chat_mode, 'p2p')
const baseline = await items()
assert.ok(baseline.some(fromUser) && baseline.some(fromBot), '未核实本人的原私聊')
const seen = new Set(baseline.map(m => m.message_id))
const key = stickyMapKey({chatType:'p2p',openId:user.feishuOpenId,chatId,cwd})
const map = () => json(path.join(root,'.session-map.json'))
const old = (await map())[key]?.sessionId
const sha = value => createHash('sha256').update(value).digest('hex')
const nativeKey = id => 'antigravity:'+sha(JSON.stringify([uid,key,id]))
const run = randomUUID()
const send = async (text, step) => {
  const sent = await cli(['im','+messages-send','--as','user','--chat-id',chatId,'--text',text,'--idempotency-key',run+'-'+step])
  const mid = sent.message_id || sent.message?.message_id
  assert.match(mid || '', /^om_/)
  const m = (await get('/open-apis/im/v1/messages/'+mid)).items?.[0]
  assert.ok(m?.chat_id === chatId && m.message_id === mid && fromUser(m) && JSON.parse(m.body.content).text === text)
  return mid
}
const mark = (stage) => console.error('飞书验收 '+stage)
const wait = async (name, match, timeoutMs = 150000) => {
  const deadline = Date.now()+timeoutMs
  while (Date.now()<deadline) {
    const result = await match()
    if (result) return result
    await delay(1600)
  }
  throw new Error(name+'超时')
}
const since = new Date()
let startId
if (button) {
  mark('等待本人在原私聊点击新会话')
  await wait('本人按钮回调', async () => {
    const entry = (await map())[key]
    return entry?.sessionId !== old && entry?.reason === 'card_new_cli' && Date.parse(entry.rotatedAt) >= Number(since)-1000
  }, 600000)
} else {
  startId = await send('/new','reset')
  mark('本人 /new 已送达')
}
const init = await wait('新会话回执', async () => {
  const fresh = (await items()).filter(m => !seen.has(m.message_id) && fromBot(m) && Number(m.create_time)>=Number(since)-2000)
  assert.ok(!fresh.some(m => /新会话未开启|无法核实此次点击/.test(cardTitle(m))), '飞书返回新会话失败卡')
  return fresh.find(m => /新会话已就绪/.test(cardTitle(m)) && /已实际启动/.test(m.body.content))
})
const rotated = await map()
const sessionId = rotated[key]?.sessionId
assert.ok(sessionId && sessionId !== old && rotated[key].reason === (button ? 'card_new_cli' : 'user_new_cli'))
const nativeId = rotated[nativeKey(sessionId)]?.sessionId
assert.ok(nativeId && (!old || nativeId !== rotated[nativeKey(old)]?.sessionId))
const [first, second] = run.split('-')
const token = 'HOK-'+first+second
const follow = await send('飞书通道验收。请把 HOK-'+first+' 和 '+second+' 直接拼接，只回复拼接结果。无需工具。','turn')
mark('本人校验消息已送达')
const result = await wait('同一私聊的助手回复', async () => (await items()).find(m =>
  !seen.has(m.message_id) && fromBot(m) && /完成/.test(cardTitle(m)) && m.body?.content?.includes(token)))
const localDay = date => [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-')
const traceOk = await wait('本人席位的真实执行轨迹', async () => {
  const dates = [...new Set([localDay(since),localDay(new Date())])]
  const rows = (await Promise.all(dates.map(day => readFile(path.join(root,'traces',day,chatId+'.jsonl'),'utf8')
    .catch(err => { if (err.code === 'ENOENT') return ''; throw err })))).join('\n').split('\n').filter(Boolean).map(JSON.parse)
  const begin = rows.find(x => x.type==='task_begin' && x.uid===uid && x.engine==='antigravity' && x.sessionKey===key &&
    Date.parse(x.ts)>=Number(since)-2000 && x.prompt?.includes(first) && x.prompt?.includes(second))
  return begin && rows.some(x => x.taskId===begin.taskId && x.type==='task_end' && x.ok && x.reply?.includes(token))
})
const finalMap = await map()
assert.ok(finalMap[key]?.sessionId===sessionId && finalMap[nativeKey(sessionId)]?.sessionId===nativeId)
console.log(JSON.stringify({userReset:!button,buttonCallback:button,readyCard:true,newNativeSession:true,userFollowUp:true,
  realEngineTrace:traceOk,sameNativeSession:true,privateReply:true,observedAt:new Date().toISOString(),
  messageSha256:[startId,init.message_id,follow,result.message_id].filter(Boolean).map(sha)}))
