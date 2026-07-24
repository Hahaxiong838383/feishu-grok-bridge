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
