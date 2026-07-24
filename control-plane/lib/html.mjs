/**
 * h-control · server-rendered pages (zero framework, mobile-first — users
 * open these from the Feishu chat on a phone).
 */

const BASE_CSS = `
:root{color-scheme:light dark}
*{box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Noto Sans CJK SC",sans-serif;
 margin:0;background:#f5f6f8;color:#1f2329}
@media (prefers-color-scheme:dark){body{background:#111;color:#eee}}
.wrap{max-width:560px;margin:0 auto;padding:20px 16px 48px}
.card{background:#fff;border-radius:12px;padding:18px 16px;margin:14px 0;
 box-shadow:0 1px 3px rgba(0,0,0,.08)}
@media (prefers-color-scheme:dark){.card{background:#1d1e20}}
h1{font-size:20px;margin:10px 0 2px}
h2{font-size:15px;margin:0 0 10px;color:#646a73}
.row{display:flex;justify-content:space-between;align-items:center;padding:7px 0}
.muted{color:#8f959e;font-size:13px}
.ok{color:#0a8f4d;font-weight:600}
.warn{color:#d83931;font-weight:600}
.btn{display:inline-block;border:0;border-radius:8px;padding:9px 16px;font-size:14px;
 background:#3370ff;color:#fff;cursor:pointer;text-decoration:none}
.btn.ghost{background:transparent;color:#3370ff;border:1px solid #3370ff}
.btn.danger{background:transparent;color:#d83931;border:1px solid #d83931;padding:6px 12px;font-size:13px}
.btn[disabled]{opacity:.5;pointer-events:none}
.code{font-family:ui-monospace,Menlo,monospace;font-size:22px;letter-spacing:3px;
 background:#f0f1f3;border-radius:8px;padding:10px 14px;display:inline-block;user-select:all}
@media (prefers-color-scheme:dark){.code{background:#2a2b2e}}
.radio{display:flex;gap:10px;margin-top:8px}
.radio label{flex:1;border:1.5px solid #d0d3d6;border-radius:10px;padding:10px;
 text-align:center;cursor:pointer;font-size:14px}
.radio input{display:none}
.radio input:checked+span{color:#3370ff;font-weight:700}
.radio label:has(input:checked){border-color:#3370ff;background:rgba(51,112,255,.06)}
#modal{position:fixed;inset:0;background:rgba(0,0,0,.45);display:none;
 align-items:center;justify-content:center;padding:20px}
#modal .card{max-width:420px;width:100%;margin:0}
.spin{display:inline-block;width:14px;height:14px;border:2px solid #3370ff;
 border-top-color:transparent;border-radius:50%;animation:sp 1s linear infinite;vertical-align:-2px}
@keyframes sp{to{transform:rotate(360deg)}}
footer{margin-top:26px;text-align:center;font-size:12px;color:#8f959e}
`

export function page(title, body) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title><style>${BASE_CSS}</style></head>
<body><div class="wrap">${body}</div></body></html>`
}

export function escapeHtml(s) {
  return String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
}

export function landingPage() {
  return page(
    'H 平台',
    `<div class="card" style="margin-top:60px;text-align:center">
<h1>🤖 H 平台控制台</h1>
<p class="muted">请在你的飞书 Bot 对话里发送「<b>配置</b>」获取一次性登录链接。</p>
</div><footer>ai.kidshub.cn · 执行面不暴露公网</footer>`,
  )
}

export function errorPage(msg) {
  return page(
    '链接无效',
    `<div class="card" style="margin-top:60px;text-align:center">
<h1>⚠️ ${escapeHtml(msg)}</h1>
<p class="muted">登录链接为一次性且 10 分钟内有效。请回到飞书 Bot 重新发送「配置」。</p>
</div>`,
  )
}

function providerRow(key, label, info, extra = '') {
  const bound = Boolean(info?.bound)
  const needRebind = Boolean(info?.needRebind)
  const state = needRebind
    ? '<span class="warn">需重新绑定</span>'
    : bound
      ? '<span class="ok">已绑定</span>'
      : '<span class="muted">未绑定</span>'
  const btn = bound && !needRebind
    ? `<button class="btn danger" onclick="unbind('${key}')">解绑</button>`
    : `<button class="btn" onclick="bind('${key}')">绑定</button>`
  return `<div class="row"><div><b>${label}</b><div class="muted">${extra}${
    bound && info?.email ? ` · ${escapeHtml(info.email)}` : ''
  }</div></div><div>${state} &nbsp;${btn}</div></div>`
}

export function adminLoginPage(err) {
  return page(
    '管理员登录 · H 平台',
    `<div class="card" style="margin-top:80px;max-width:360px">
<h1>🔐 管理员登录</h1>
${err ? `<p class="warn">${escapeHtml(err)}</p>` : ''}
<p><input id="pw" type="password" placeholder="管理员密码" style="width:100%;padding:10px;border:1px solid #d0d3d6;border-radius:8px;font-size:14px" onkeydown="if(event.key==='Enter')login()"></p>
<p><button class="btn" style="width:100%" onclick="login()">登录</button></p>
</div>
<script>
async function login(){
  const btn=document.querySelector('button.btn')
  const pw=(document.getElementById('pw').value||'').trim()
  if(!pw){alert('请输入密码');return}
  const old=btn.textContent; btn.disabled=true; btn.textContent='登录中…'
  try{
    const r=await fetch('/admin/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:pw})})
    if(r.ok){location.href='/admin';return}
    let msg='密码错误'
    try{const d=await r.json();msg=d.error||('登录失败 HTTP '+r.status)}catch{msg='登录失败 HTTP '+r.status}
    alert(msg)
  }catch(e){
    alert('登录请求失败：'+(e&&e.message||e)+'。请检查网络后重试。')
  }finally{
    btn.disabled=false; btn.textContent=old
  }
}
</script>`,
  )
}

function bindDot(info) {
  if (info?.needRebind) return '<span class="warn">需重绑</span>'
  return info?.bound ? '<span class="ok">✓</span>' : '<span class="muted">—</span>'
}

export function adminPage(data) {
  const rows = data.users
    .map((u) => {
      const active = u.active && u.appId
      return `<tr>
<td><b>${escapeHtml(u.uid)}</b><div class="muted">${escapeHtml(u.name || '')}</div></td>
<td class="mono">${u.appId ? escapeHtml(u.appId) : '<span class="muted">未关联</span>'}</td>
<td>
  <select onchange="op('${escapeHtml(u.uid)}','engine',this.value)">
    <option value="grok"${u.engine !== 'kimi' ? ' selected' : ''}>grok</option>
    <option value="kimi"${u.engine === 'kimi' ? ' selected' : ''}>kimi</option>
  </select>
</td>
<td>${bindDot(u.xai)}</td>
<td>${bindDot(u.kimi)}</td>
<td class="muted">${u.usageCount || 0} 次${u.lastActiveAt ? `<div style="font-size:11px">${escapeHtml(u.lastActiveAt.slice(5, 16).replace('T', ' '))}</div>` : ''}</td>
<td>${active ? '<span class="ok">● 在线</span>' : '<span class="muted">○ 停用</span>'}</td>
<td>
  ${u.appId ? (active
    ? `<button class="btn danger" onclick="op('${escapeHtml(u.uid)}','deactivate')">停用</button>`
    : `<button class="btn" onclick="op('${escapeHtml(u.uid)}','activate')">激活</button>`) : ''}
</td>
</tr>`
    })
    .join('')
  const skillRows = (data.skills || [])
    .map((s) => {
      const synced = s.installedSha === s.sha256
      return `<tr>
<td><b>${escapeHtml(s.name)}</b></td>
<td>${s.layer === 'platform' ? 'L0 平台' : `L1 ${escapeHtml(s.layer.slice(4))}`}</td>
<td class="muted">${(s.size / 1024).toFixed(1)}KB</td>
<td class="mono">${escapeHtml((s.sha256 || '').slice(0, 8))}</td>
<td>${synced ? '<span class="ok">✓ 已下发</span>' : '<span class="warn">⏳ 待同步</span>'}</td>
<td><button class="btn danger" onclick="rmSkill('${escapeHtml(s.name)}')">移除</button></td>
</tr>`
    })
    .join('')
  const unlinked = data.unlinkedBots
    .map(
      (b) => `<tr>
<td class="mono">${escapeHtml(b.appId)}</td>
<td class="muted">${escapeHtml((b.openId || '').slice(0, 20))}…</td>
<td><input id="uid_${escapeHtml(b.appId)}" placeholder="分配 uid（如 ryan）" style="padding:6px;border:1px solid #d0d3d6;border-radius:6px"></td>
<td><button class="btn" onclick="linkBot('${escapeHtml(b.appId)}')">关联并激活</button></td>
</tr>`,
    )
    .join('')
  const body = `
<h1>⚙️ H 平台管理台</h1>
<div style="margin:10px 0"><button class="btn" onclick="genLink()">＋ 生成注册链接</button>
<button class="btn ghost" onclick="location.reload()">刷新</button>
<a class="btn ghost" href="/admin/logout">登出</a>
<span id="linkOut" class="muted"></span></div>

<div class="card">
<b>用户（${data.users.length}）</b>
<div style="overflow-x:auto"><table>
<thead><tr><th>用户</th><th>Bot appId</th><th>引擎</th><th>xAI</th><th>Kimi</th><th>用量</th><th>状态</th><th>操作</th></tr></thead>
<tbody>${rows || '<tr><td colspan="8" class="muted">暂无用户</td></tr>'}</tbody>
</table></div>
</div>

${data.unlinkedBots.length ? `<div class="card">
<b>待关联 Bot（${data.unlinkedBots.length}）—— 已注册但未分配用户</b>
<div style="overflow-x:auto"><table>
<thead><tr><th>appId</th><th>openId</th><th>分配</th><th></th></tr></thead>
<tbody>${unlinked}</tbody>
</table></div>
</div>` : ''}

<div class="card">
<b>Skills 市场（${(data.skills || []).length}）—— 平台/组织层共享 skill</b>
<div style="overflow-x:auto"><table>
<thead><tr><th>名称</th><th>层</th><th>大小</th><th>sha256</th><th>下发</th><th>操作</th></tr></thead>
<tbody>${skillRows || '<tr><td colspan="6" class="muted">暂无 skill</td></tr>'}</tbody>
</table></div>
<div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
  <input id="skName" placeholder="名称（如 brand-guidelines）" style="padding:6px;border:1px solid #d0d3d6;border-radius:6px;width:180px">
  <input id="skUrl" placeholder="https://raw.githubusercontent.com/.../SKILL.md" style="padding:6px;border:1px solid #d0d3d6;border-radius:6px;flex:1;min-width:260px">
  <select id="skLayer"><option value="platform">平台层 L0</option><option value="org">组织层 L1</option></select>
  <input id="skOrg" placeholder="org 名" style="padding:6px;border:1px solid #d0d3d6;border-radius:6px;width:90px;display:none">
  <button class="btn" onclick="addSkill()">安装</button>
</div>
<div class="muted" style="margin-top:6px;font-size:12px">来源白名单：raw.githubusercontent.com · ≤100KB · 装前危险模式扫描 · 执行面 ≤60s 同步落盘</div>
</div>

<footer>H 平台管理台 · 会话 12h · 操作即时同步到执行面（≤5s 热加载）</footer>

<style>
table{width:100%;border-collapse:collapse;font-size:13px;margin-top:8px}
th,td{text-align:left;padding:8px 6px;border-bottom:1px solid rgba(128,128,128,.15)}
th{color:#8f959e;font-weight:600;font-size:12px}
.mono{font-family:ui-monospace,Menlo,monospace;font-size:11px}
select{padding:5px;border:1px solid #d0d3d6;border-radius:6px;background:transparent}
</style>
<script>
async function api(path,body){
  const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})})
  if(r.status===401){location.href='/admin';throw new Error('未登录')}
  return r.json()
}
async function op(uid,action,engine){
  const r=await api('/admin/api/user',{uid,action,engine})
  if(r.ok){if(action!=='engine')location.reload()}else alert(r.error||'失败')
}
async function linkBot(appId){
  const uid=document.getElementById('uid_'+appId).value.trim()
  if(!uid)return alert('填一个 uid')
  const r=await api('/admin/api/link',{uid,appId})
  if(r.ok)location.reload();else alert(r.error||'失败')
}
async function genLink(){
  const r=await api('/admin/api/register-link',{})
  if(r.ok){const el=document.getElementById('linkOut');el.innerHTML=' 复制发用户（30min）：<span class="code" style="font-size:12px;letter-spacing:0">'+r.url+'</span>'}
  else alert(r.error||'失败')
}
document.getElementById('skLayer').onchange=function(){
  document.getElementById('skOrg').style.display=this.value==='org'?'':'none'
}
async function addSkill(){
  const name=document.getElementById('skName').value.trim()
  const url=document.getElementById('skUrl').value.trim()
  let layer=document.getElementById('skLayer').value
  if(layer==='org'){
    const org=document.getElementById('skOrg').value.trim()
    if(!org)return alert('填 org 名')
    layer='org:'+org
  }
  if(!name||!url)return alert('名称和 URL 都要填')
  const r=await api('/admin/api/skill',{action:'add',name,url,layer})
  if(r.ok)location.reload();else alert(r.error||'安装失败')
}
async function rmSkill(name){
  if(!confirm('移除 skill「'+name+'」？执行面将在 ≤60s 内同步删除'))return
  const r=await api('/admin/api/skill',{action:'remove',name})
  if(r.ok)location.reload();else alert(r.error||'失败')
}
</script>`
  return page('管理台 · H 平台', body)
}

export function registerPage(token) {
  const body = `
<h1>🤖 创建你的专属 Agent Bot</h1>
<h2>用你自己的飞书扫码，一分钟建好</h2>

<div class="card">
<p class="muted" style="margin:0 0 10px">点「开始」生成二维码 → 用<b>你自己的飞书 App</b> 扫码 → 确认授权，即在你名下创建一个 PersonalAgent Bot。</p>
<p style="text-align:center"><button class="btn" id="startBtn" onclick="start()">开始创建</button></p>
<div id="qrbox" style="display:none;text-align:center">
  <img id="qrimg" alt="扫码授权" style="width:220px;height:220px;border-radius:10px;background:#fff;padding:8px"/>
  <p class="muted">手机飞书扫码，或 <a id="qrlink" href="#" target="_blank" rel="noopener">点此在飞书打开</a></p>
  <p id="rstate"><span class="spin"></span> 等待扫码授权…</p>
</div>
<div id="donebox" style="display:none;text-align:center">
  <p class="ok" style="font-size:16px">✅ Bot 创建成功！</p>
  <p class="muted">appId：<span class="code" id="appId" style="font-size:13px;letter-spacing:0">—</span></p>
  <p class="muted">已通知管理员激活。激活后你就能在飞书里找到这个 Bot，发「配置」绑定你的订阅开始用。</p>
</div>
</div>
<footer>H 平台 · 注册链接限时有效 · Bot 建成后需管理员激活上线</footer>

<script>
const TOKEN = ${JSON.stringify(token)}
let pollTimer = null
async function start() {
  document.getElementById('startBtn').disabled = true
  document.getElementById('startBtn').textContent = '生成中…'
  try {
    const res = await fetch('/register/api/start', {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ token: TOKEN }),
    })
    const r = await res.json()
    if (!r.ok) throw new Error(r.error || '发起失败')
    document.getElementById('startBtn').style.display = 'none'
    document.getElementById('qrbox').style.display = 'block'
    document.getElementById('qrimg').src = r.qrDataUri
    document.getElementById('qrlink').href = r.qrUrl
    poll(r.flowId)
  } catch (e) {
    document.getElementById('startBtn').disabled = false
    document.getElementById('startBtn').textContent = '重试'
    alert(e.message)
  }
}
function poll(flowId) {
  clearInterval(pollTimer)
  pollTimer = setInterval(async () => {
    try {
      const res = await fetch('/register/api/status?id=' + encodeURIComponent(flowId))
      const r = await res.json()
      if (r.status === 'pending') return
      clearInterval(pollTimer)
      if (r.status === 'done') {
        document.getElementById('qrbox').style.display = 'none'
        document.getElementById('donebox').style.display = 'block'
        document.getElementById('appId').textContent = r.appId || ''
      } else {
        const map = { expired:'二维码超时，请刷新页面重试', denied:'授权被拒绝', error:'出错：'+(r.error||'') }
        document.getElementById('rstate').innerHTML = '<span class="warn">'+(map[r.status]||r.status)+'</span>'
      }
    } catch {}
  }, 3000)
}
</script>`
  return page('创建 Agent Bot · H 平台', body)
}

export function dashboardPage(user) {
  const engine = user.engine === 'kimi' ? 'kimi' : 'grok'
  const body = `
<h1>⚙️ 我的 Agent 配置</h1>
<h2>uid: ${escapeHtml(user.uid)}${user.name && user.name !== user.uid ? ` · ${escapeHtml(user.name)}` : ''}</h2>

<div class="card">
<b>订阅绑定（BYOS）</b>
<p class="muted" style="margin:4px 0 6px">绑定你自己的订阅账号，Agent 用你的额度对话。平台不接触你的密码，令牌加密存储。</p>
${providerRow('xai', 'xAI SuperGrok', user.xai, 'grok 引擎使用')}
${providerRow('kimi', 'Kimi Code', user.kimi, 'kimi 引擎使用 · 国内直连')}
</div>

<div class="card">
<b>对话引擎</b>
<p class="muted" style="margin:4px 0 0">选择你的飞书 Bot 背后使用哪个引擎（需已绑定对应订阅）。</p>
<div class="radio">
<label><input type="radio" name="engine" value="grok" ${engine === 'grok' ? 'checked' : ''} onchange="setEngine('grok')"><span>Grok</span></label>
<label><input type="radio" name="engine" value="kimi" ${engine === 'kimi' ? 'checked' : ''} onchange="setEngine('kimi')"><span>Kimi</span></label>
</div>
<div class="muted" id="engineMsg" style="margin-top:6px"></div>
</div>

<footer>H 平台 · 会话 24 小时有效 · 遇到问题回飞书 Bot 反馈</footer>

<div id="modal"><div class="card">
<h1 id="mTitle" style="font-size:17px">绑定中…</h1>
<p class="muted">1. 打开下方链接（会跳到官方登录页）<br>2. 用<b>你自己的账号</b>登录并确认授权<br>3. 核对页面显示的代码与下方一致</p>
<p style="text-align:center"><span class="code" id="mCode">------</span></p>
<p style="text-align:center"><a class="btn" id="mLink" href="#" target="_blank" rel="noopener">打开授权页面</a></p>
<p class="muted" id="mState" style="text-align:center"><span class="spin"></span> 等待授权完成…</p>
<p style="text-align:center"><button class="btn ghost" onclick="closeModal()">关闭</button></p>
</div></div>

<script>
let pollTimer = null
async function api(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  })
  if (res.status === 401) { location.href = '/'; throw new Error('未登录') }
  return res.json()
}
async function setEngine(engine) {
  const el = document.getElementById('engineMsg')
  try {
    const r = await api('/api/engine', { engine })
    el.textContent = r.ok ? '已切换为 ' + (engine === 'kimi' ? 'Kimi（直连）' : 'Grok') : (r.error || '失败')
  } catch (e) { el.textContent = '网络错误：' + e.message }
}
async function bind(provider) {
  document.getElementById('modal').style.display = 'flex'
  document.getElementById('mTitle').textContent = provider === 'xai' ? '绑定 xAI SuperGrok' : '绑定 Kimi Code'
  document.getElementById('mState').innerHTML = '<span class="spin"></span> 正在发起授权…'
  try {
    const r = await api('/api/oauth/start', { provider })
    if (!r.ok) throw new Error(r.error || '发起失败')
    document.getElementById('mCode').textContent = r.userCode
    const link = document.getElementById('mLink')
    link.href = r.verificationUriComplete || r.verificationUri
    document.getElementById('mState').innerHTML = '<span class="spin"></span> 等待你在官方页面完成授权…'
    poll(r.flowId)
  } catch (e) {
    document.getElementById('mState').innerHTML = '<span class="warn">' + e.message + '</span>'
  }
}
function poll(flowId) {
  clearInterval(pollTimer)
  pollTimer = setInterval(async () => {
    try {
      const res = await fetch('/api/oauth/status?id=' + encodeURIComponent(flowId))
      const r = await res.json()
      if (r.status === 'pending') return
      clearInterval(pollTimer)
      if (r.status === 'done') {
        document.getElementById('mState').innerHTML = '<span class="ok">✅ 绑定成功</span>'
        setTimeout(() => location.reload(), 900)
      } else {
        const map = { expired: '授权超时，请重试', denied: '授权被拒绝', error: '出错：' + (r.error || '') }
        document.getElementById('mState').innerHTML = '<span class="warn">' + (map[r.status] || r.status) + '</span>'
      }
    } catch { /* keep polling */ }
  }, 3000)
}
function closeModal() {
  clearInterval(pollTimer)
  document.getElementById('modal').style.display = 'none'
}
async function unbind(provider) {
  if (!confirm('确认解绑？解绑后该引擎将无法使用，需重新授权。')) return
  const r = await api('/api/oauth/unbind', { provider })
  if (r.ok) location.reload()
  else alert(r.error || '解绑失败')
}
</script>`
  return page('我的 Agent 配置 · H 平台', body)
}
