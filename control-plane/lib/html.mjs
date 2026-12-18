/**
 * h-control · server-rendered pages (zero framework, zero external deps).
 *
 * 设计系统（taste + minimalist skill 定稿，2026-07-24）：
 *  - warm monochrome：米白画布 + 纯白面板 + 1px 边线，无重阴影
 *  - 单一墨色主按钮；状态一律淡彩 badge（绿/红/黄/蓝）
 *  - 数据（appId/sha/数字）全部等宽字体；系统字体栈（含 PingFang）
 *  - 深浅色自适应（prefers-color-scheme）；图标全部内联 SVG，无 emoji
 *  - 动效仅 CSS：级联淡入 + :active 按压 + hover 边线过渡
 *  - 用户侧页面移动优先（飞书手机打开）；管理台桌面双栏、移动塌缩单列
 */
import { createHash } from 'node:crypto'

import { PROVIDERS, sanitizeEngine } from './providers.mjs'
import { H_RELEASED_AT, H_VERSION } from './version.mjs'

const BASE_CSS = `
:root{color-scheme:light dark;
 --bg:#FBFBFA;--surface:#FFFFFF;--line:#EAEAEA;--line-2:#DDDBD7;
 --text:#1F2328;--text-2:#787774;--text-3:#A8A5A0;
 --ink:#141414;--ink-2:#2D2D2D;--on-ink:#FFFFFF;
 --accent:#2F5FD0;
 --ok-bg:#EDF3EC;--ok-fg:#346538;
 --warn-bg:#FDEBEC;--warn-fg:#9F2F2D;
 --pend-bg:#FBF3DB;--pend-fg:#956400;
 --info-bg:#E1F3FE;--info-fg:#1F6C9F;
 --r:10px}
@media (prefers-color-scheme:dark){:root{
 --bg:#151514;--surface:#1D1D1C;--line:#2B2B29;--line-2:#3A3A37;
 --text:#E8E6E3;--text-2:#9B9892;--text-3:#6B6963;
 --ink:#E8E6E3;--ink-2:#CFCDC9;--on-ink:#161616;
 --accent:#7A9BEC;
 --ok-bg:rgba(52,101,56,.22);--ok-fg:#8FC796;
 --warn-bg:rgba(159,47,45,.2);--warn-fg:#E89693;
 --pend-bg:rgba(149,100,0,.2);--pend-fg:#D9B36A;
 --info-bg:rgba(31,108,159,.22);--info-fg:#7FBFE8}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font-size:14px;line-height:1.6;
 font-family:-apple-system,"SF Pro Text",BlinkMacSystemFont,"PingFang SC","Noto Sans CJK SC","Helvetica Neue",sans-serif;
 -webkit-font-smoothing:antialiased}
.mono{font-family:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace}
a{color:var(--accent);text-decoration:none}
h1{font-size:19px;font-weight:650;letter-spacing:-.01em;margin:0}
.wrap{max-width:560px;margin:0 auto;padding:20px 16px 56px}
.panel{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);
 padding:20px;margin:0 0 16px;transition:border-color .2s}
.panel:hover{border-color:var(--line-2)}
.ptitle{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:650;
 letter-spacing:.04em;color:var(--text-2);margin:0 0 14px}
.ptitle svg{flex:none;opacity:.75}
.row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:9px 0}
.row+.row{border-top:1px solid var(--line)}
.muted{color:var(--text-2);font-size:13px}
.tiny{color:var(--text-3);font-size:12px}
.badge{display:inline-block;padding:2px 9px;border-radius:999px;font-size:11.5px;
 font-weight:600;letter-spacing:.03em;white-space:nowrap}
.b-ok{background:var(--ok-bg);color:var(--ok-fg)}
.b-warn{background:var(--warn-bg);color:var(--warn-fg)}
.b-pend{background:var(--pend-bg);color:var(--pend-fg)}
.b-info{background:var(--info-bg);color:var(--info-fg)}
.b-mute{background:var(--line);color:var(--text-2)}
.btn{display:inline-flex;align-items:center;gap:6px;border:0;border-radius:7px;
 padding:8px 14px;font-size:13.5px;font-weight:600;background:var(--ink);color:var(--on-ink);
 cursor:pointer;text-decoration:none;transition:background .15s,transform .1s;font-family:inherit}
.btn:hover{background:var(--ink-2)}
.btn:active{transform:scale(.98)}
.btn.ghost{background:transparent;color:var(--text);border:1px solid var(--line-2)}
.btn.ghost:hover{background:var(--surface);border-color:var(--text-3)}
.btn.danger{background:transparent;color:var(--warn-fg);border:1px solid transparent;padding:5px 9px}
.btn.danger:hover{background:var(--warn-bg)}
.btn.sm{padding:5px 10px;font-size:12.5px;border-radius:6px}
.btn[disabled]{opacity:.45;pointer-events:none}
input,select{font-family:inherit;font-size:13.5px;color:var(--text);background:var(--surface);
 border:1px solid var(--line-2);border-radius:7px;padding:8px 10px;outline:none;
 transition:border-color .15s}
input:focus,select:focus{border-color:var(--accent)}
input::placeholder{color:var(--text-3)}
.kbd{font-family:ui-monospace,Menlo,monospace;font-size:18px;letter-spacing:2.5px;
 background:var(--bg);border:1px solid var(--line-2);border-radius:8px;
 padding:9px 14px;display:inline-block;user-select:all}
.radio{display:flex;gap:10px;margin-top:10px}
.radio label{flex:1;border:1.5px solid var(--line-2);border-radius:9px;padding:10px;
 text-align:center;cursor:pointer;font-size:14px;transition:border-color .15s,background .15s}
.radio input{display:none}
.radio input:checked+span{color:var(--accent);font-weight:700}
.radio label:has(input:checked){border-color:var(--accent);background:color-mix(in srgb,var(--accent) 7%,transparent)}
#modal{position:fixed;inset:0;background:rgba(20,20,20,.5);display:none;z-index:50;
 align-items:center;justify-content:center;padding:20px}
#modal .panel{max-width:420px;width:100%;margin:0}
.spin{display:inline-block;width:13px;height:13px;border:2px solid var(--accent);
 border-top-color:transparent;border-radius:50%;animation:sp 1s linear infinite;vertical-align:-2px}
@keyframes sp{to{transform:rotate(360deg)}}
.fade{animation:fadeUp .5s cubic-bezier(.16,1,.3,1) both;animation-delay:calc(var(--i,0)*70ms)}
@keyframes fadeUp{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.fade{animation:none}}
footer{margin-top:28px;text-align:center;font-size:12px;color:var(--text-3)}
.ok{color:var(--ok-fg);font-weight:600}
.warn{color:var(--warn-fg);font-weight:600}
`

/* ── 内联图标（stroke=currentColor, 无 emoji）───────────────── */
const I = {
  mark: (s = 20) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M12 2.5 21 7v10l-9 4.5L3 17V7l9-4.5Z"/><path d="M12 11.5 21 7M12 11.5 3 7M12 11.5V21.5" stroke-linecap="round"/></svg>`,
  users: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.4"/><path d="M2.8 20c.7-3.4 3.2-5.2 6.2-5.2s5.5 1.8 6.2 5.2"/><path d="M16 5.4a3.4 3.4 0 0 1 0 5.9M18.4 15.4c1.7.8 2.7 2.3 3 4.3"/></svg>`,
  box: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M12 3 21 7.5v9L12 21l-9-4.5v-9L12 3Z"/><path d="M12 12 21 7.5M12 12 3 7.5M12 12v9" stroke-linecap="round"/></svg>`,
  org: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 21V5.5L12 3v18M12 21l8-2.5V8l-8-2"/><path d="M7.5 8.5h1M7.5 12h1M7.5 15.5h1M15.5 10.5h1M15.5 14h1"/></svg>`,
  search: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.2"/><path d="m20 20-4.8-4.8"/></svg>`,
  plus: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`,
  refresh: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 5v6h-6"/></svg>`,
  out: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h-8v16h8M10 12h11M18 8.5 21.5 12 18 15.5"/></svg>`,
  x: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>`,
  check: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m4.5 12.5 5 5L19.5 7"/></svg>`,
  bolt: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12L13 2Z"/></svg>`,
  key: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4.2"/><path d="m11.2 12 8.3-8.3M17 6.5l3 3M14 9.5l2.2 2.2"/></svg>`,
  chart: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 20V9M10 20V4M16 20v-7M21 20H3.5"/></svg>`,
  lock: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg>`,
  brain: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5.5a3 3 0 0 0-5.9-.7A2.8 2.8 0 0 0 4 9.4a2.9 2.9 0 0 0 .5 4.5A2.8 2.8 0 0 0 7 18.5a2.9 2.9 0 0 0 5 .8z"/><path d="M12 5.5a3 3 0 0 1 5.9-.7A2.8 2.8 0 0 1 20 9.4a2.9 2.9 0 0 1-.5 4.5A2.8 2.8 0 0 1 17 18.5a2.9 2.9 0 0 1-5 .8z"/><path d="M12 5.5v13.8"/></svg>`,
  bot: (s = 15) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 8V4.5M9 4.5h6"/><circle cx="9" cy="13" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="13" r="1" fill="currentColor" stroke="none"/><path d="M9.5 16.2h5"/></svg>`,
  grid: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7.5" height="7.5" rx="2"/><rect x="13" y="3.5" width="7.5" height="4.5" rx="2"/><rect x="3.5" y="13" width="7.5" height="7.5" rx="2"/><rect x="13" y="10" width="7.5" height="10.5" rx="2"/></svg>`,
  sliders: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M5 4v6M5 14v6M12 4v3M12 11v9M19 4v10M19 18v2"/><circle cx="5" cy="12" r="2"/><circle cx="12" cy="9" r="2"/><circle cx="19" cy="16" r="2"/></svg>`,
  shield: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M12 3.2 5 6v6c0 4 2.9 7.2 7 8.8 4.1-1.6 7-4.8 7-8.8V6l-7-2.8Z"/></svg>`,
  pin: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 3.5 20.5 8.5M14 5 9.5 8 5 9.5l9.5 9.5L16 14.5 19 10M8 16l-4 4"/></svg>`,
}

/**
 * 顶栏版本徽章（控制台 / 用户界面共用）。放在标题右侧、`margin-right:auto`
 * 挪到它身上——这样版本号贴着标题留在**左上角**，右侧按钮组不受影响。
 */
function verBadge() {
  return `<span class="badge b-mute mono" style="margin-right:auto;letter-spacing:.2px" title="H 平台 ${escapeHtml(H_VERSION)} · 发布于 ${escapeHtml(H_RELEASED_AT)}">${escapeHtml(H_VERSION)}</span>`
}

export function page(title, body, { wide = false, shell = false } = {}) {
  // shell=true：应用外壳（左导航 + 右内容），自己管容器宽度，不套 .wrap
  const inner = shell
    ? `<div class="shell">${body}</div>`
    : `<div class="wrap"${wide ? ' style="max-width:1180px"' : ''}>${body}</div>`
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title><style>${BASE_CSS}${shell ? SHELL_CSS : ''}</style></head>
<body>${inner}</body></html>`
}

/**
 * 应用外壳：左侧竖排导航 + 右侧对应内容（川哥 2026-07-26 指定，参照 multica
 * `/[workspaceSlug]/(dashboard)` 的 AppSidebar 布局）。
 *
 * 度量直接对齐 multica 开源实现（packages/ui/components/ui/sidebar.tsx）：
 * 侧栏 256px（我们收到 236px，因内容区列更少）、菜单项 h-8 / radius 6-7px /
 * 13.5px 文字 / 16px 图标 / gap 8px；选中态是**淡底 + 中等字重**，不是彩色竖条
 * ——竖条那种是 AI 生成 UI 的老套路，multica 自己也没用。右侧计数用等宽数字。
 *
 * 关键约束：tab 用 `location.hash` 路由。
 *  1. 飞书卡片深链 `/go/<token>?to=memory` → `/dashboard#memory` 必须直接落到
 *     记忆 tab（GO_SECTIONS 是封闭白名单，值就是这里的 tab id）。
 *  2. 页面里大量操作走 `location.reload()`，hash 在 URL 上 → 刷新后还在原 tab。
 * 因此面板 id 用 `pane-<tab>` 而不是 `<tab>`：避免浏览器再按锚点滚一次。
 */
const SHELL_CSS = `
.shell{max-width:1320px;margin:0 auto;padding:0 22px 64px}
.topbar{position:sticky;top:0;z-index:30;display:flex;align-items:center;gap:10px;flex-wrap:wrap;
 padding:14px 0 12px;background:var(--bg);border-bottom:1px solid var(--line)}
.topbar .brand{display:flex;align-items:center;gap:9px;color:var(--text)}
.topbar .brand svg{color:var(--text-2)}
.cols{display:grid;grid-template-columns:236px minmax(0,1fr);gap:26px;align-items:start;padding-top:20px}
/* 内容列必须能收缩：grid item 默认 min-width:auto，宽表格会把整页顶出横向滚动 */
.panes{min-width:0}
.rail{position:sticky;top:66px;display:flex;flex-direction:column}
.railtabs{display:flex;flex-direction:column;gap:1px}
.railcap{font-size:11px;font-weight:600;letter-spacing:.08em;color:var(--text-3);
 padding:6px 10px;margin-top:14px}
.railcap:first-child{margin-top:0}
.navi{display:flex;align-items:center;gap:8px;width:100%;height:32px;padding:0 9px;
 border:1px solid transparent;border-radius:7px;background:transparent;color:var(--text-2);
 font-family:inherit;font-size:13.5px;line-height:1;cursor:pointer;text-align:left;
 transition:background .15s,color .15s,border-color .15s}
.navi:hover{color:var(--text);background:color-mix(in srgb,var(--line) 45%,transparent)}
.navi .ico{display:flex;flex:none;opacity:.65;transition:opacity .15s}
.navi .lb{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.navi .n{flex:none;font-style:normal;font-size:11.5px;color:var(--text-3);
 font-family:ui-monospace,Menlo,monospace;font-variant-numeric:tabular-nums}
.navi.on{background:var(--surface);border-color:var(--line);color:var(--text);font-weight:650}
.navi.on .ico{opacity:1}
.navi.on .n{color:var(--text-2)}
.navi .dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--pend-fg)}
.railfoot{margin-top:18px;padding-top:12px;border-top:1px solid var(--line);
 display:flex;flex-direction:column;gap:1px}
/* 次要列的两档收窄：md 用于表格拥挤的笔记本宽度，sm 见 SKILLS_TABLE_CSS */
@media (max-width:1180px){.col-md-hide,td.col-md-hide,th.col-md-hide{display:none}}
.pane{display:none}
/* fill 不能用 both/forwards：会把 to 帧的 transform 永久固化在 pane 上（哪怕值是
 * 恒等矩阵），从而劫持后代 position:fixed 的包含块——记忆页手机端弹层因此定位
 * 到 pane 内而不是视口（v1.37.0 真机抓到）。to 帧就是自然状态，不固化零视觉差。 */
.pane.on{display:block;animation:paneIn .34s cubic-bezier(.16,1,.3,1)}
@keyframes paneIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.pane.on{animation:none}}
.phead{display:flex;align-items:flex-start;gap:12px;flex-wrap:wrap;margin:0 0 16px}
.phead h2{font-size:17px;font-weight:650;letter-spacing:-.015em;margin:0}
.phead .ph-d{margin:5px 0 0;max-width:64ch;line-height:1.7}
.phead .ph-a{margin-left:auto;display:flex;gap:7px;align-items:center;flex-wrap:wrap;flex:none}
/* 面板内不再套二级卡片：分区用 1px 细线切，避免"什么都装白盒子"的观感 */
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);padding:20px}
.card+.card{margin-top:14px}
.sect{padding:18px 0;border-top:1px solid var(--line)}
.sect:first-child{padding-top:0;border-top:0}
.sect-t{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:650;
 letter-spacing:.02em;color:var(--text);margin:0 0 3px}
.sect-t svg{flex:none;opacity:.7;color:var(--text-2)}
.sect-d{margin:0 0 12px;line-height:1.7}
@media (max-width:880px){
  .shell{padding:0 16px 56px}
  .cols{grid-template-columns:minmax(0,1fr);gap:16px;padding-top:0}
  .rail{position:sticky;top:53px;z-index:20;overflow-x:auto;
   background:var(--bg);border-bottom:1px solid var(--line);
   margin:0 -16px;padding:9px 16px;scrollbar-width:none}
  .rail::-webkit-scrollbar{display:none}
  .railtabs{flex-direction:row;gap:6px}
  .railcap,.railfoot{display:none}
  .navi{width:auto;flex:none;padding:0 12px;border-radius:999px;border-color:var(--line)}
  .navi .lb{flex:none}
}
`

const FEISHU_DEV_DOCS_URL = 'https://open.feishu.cn/document/home/index'

/** 顶栏：品牌 + 标题 + 版本 + 主操作。次要操作放左栏底部，别挤顶栏。 */
function shellTop(icon, title, actions = '') {
  return `<header class="topbar">
  <span class="brand">${icon}<h1>${escapeHtml(title)}</h1></span>
  ${verBadge()}
  ${actions}
</header>`
}

/**
 * 左栏。items: {id,label,icon,n?,dot?} —— `caption` 项渲染成分组小标题。
 * @param {Array} items
 * @param {string} footer 底部次要操作区 HTML
 */
function shellRail(items, footer = '') {
  const body = items
    .map((it) => {
      if (it.caption) return `<div class="railcap">${escapeHtml(it.caption)}</div>`
      const n = it.n == null || it.n === '' ? '' : `<i class="n">${escapeHtml(String(it.n))}</i>`
      const dot = it.dot ? '<span class="dot" title="有待处理项"></span>' : ''
      return `<button class="navi" role="tab" id="tab-${it.id}" aria-controls="pane-${it.id}" aria-selected="false" data-tab="${it.id}" onclick="hTab('${it.id}',1)">
  <span class="ico">${it.icon}</span><span class="lb">${escapeHtml(it.label)}</span>${dot}${n}</button>`
    })
    .join('')
  // role=tablist 只能包 tab 本身：底部的「退出登录」是普通链接，放进去会让
  // 读屏软件把它念成一个 tab
  return `<nav class="rail" aria-label="面板导航"><div class="railtabs" role="tablist">${body}</div>${
    footer ? `<div class="railfoot">${footer}</div>` : ''
  }</nav>`
}

/** 单个内容面板。默认隐藏，由 hTab 按 hash 点亮。 */
function shellPane(id, { title, desc = '', actions = '', body }) {
  return `<section class="pane" id="pane-${id}" role="tabpanel" aria-labelledby="tab-${id}">
<div class="phead"><div><h2>${title}</h2>${desc ? `<p class="tiny ph-d">${desc}</p>` : ''}</div>${
    actions ? `<div class="ph-a">${actions}</div>` : ''
  }</div>
${body}</section>`
}

/** hash ↔ tab 路由。写在每页 <script> 里（tabs 顺序即默认 tab）。 */
function shellTabJs(tabs) {
  return `
const H_TABS=${JSON.stringify(tabs)}
function hTab(id,fromClick){
  if(H_TABS.indexOf(id)<0)id=H_TABS[0]
  H_TABS.forEach(function(t){
    var p=document.getElementById('pane-'+t)
    if(p)p.classList.toggle('on',t===id)
    document.querySelectorAll('.navi[data-tab="'+t+'"]').forEach(function(b){
      b.classList.toggle('on',t===id)
      b.setAttribute('aria-selected',t===id?'true':'false')
    })
  })
  // hash 留在 URL 上：页面里的 location.reload() 刷新后仍回到当前 tab
  if('#'+id!==location.hash)history.replaceState(null,'','#'+id)
  if(fromClick)window.scrollTo({top:0,behavior:'instant'})
  var on=document.querySelector('.navi.on')
  if(on&&on.scrollIntoView)on.scrollIntoView({block:'nearest',inline:'nearest'})
  window.dispatchEvent(new CustomEvent('h:tabchange',{detail:{id:id}}))
}
window.addEventListener('hashchange',function(){hTab(location.hash.slice(1))})
hTab(location.hash.slice(1))
`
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
    `<div class="panel fade" style="margin-top:64px;text-align:center;padding:36px 24px">
<div style="color:var(--text-2)">${I.mark(30)}</div>
<h1 style="margin-top:10px">H 平台控制台</h1>
<p class="muted" style="margin:10px 0 0">在你的飞书 Bot 对话里发送「<b>配置</b>」<br>获取一次性登录链接。</p>
</div><footer>ai.kidshub.cn · 执行面不暴露公网</footer>`,
  )
}

export function errorPage(msg) {
  return page(
    '链接无效',
    `<div class="panel fade" style="margin-top:64px;text-align:center;padding:32px 24px">
<h1>${escapeHtml(msg)}</h1>
<p class="muted" style="margin:10px 0 0">登录链接为一次性且 10 分钟内有效。<br>请回到飞书 Bot 重新发送「配置」。</p>
</div>`,
  )
}

/**
 * 权限批量导入助手页（2026-08-11）。
 *
 * 引导卡按钮的落点：完整导入 JSON + 浏览器一键复制 + 直达飞书权限页。
 * 存在的理由：JSON 走飞书消息复制不可靠（sendText 3500 切块 / 卡片框选 /
 * 文件下载摩擦），网页 clipboard 是唯一 100% 可控的复制通道。
 * 免登录：不可猜 id 即 capability；内容只有 scope 名清单，无敏感载荷。
 *
 * ⚠️ 内联 script 禁写 `\n` 字面量（模板字符串会先解析成真实换行，输出的
 * JS 字符串字面量断行 → 整个 script 静默不执行）。复制逻辑全程 textContent
 * + Range 选区，不拼含换行的字符串。
 */
export function scopeImportHelperPage(entry) {
  // 与川哥亲测可导入的参考文件（飞书全量权限-lark-import-full-safe.json）
  // **逐字节同构**：2 空格缩进美化 + 尾换行。2026-08-11 教训：曾凭
  // 「字节数÷项数」心算推断参考文件是紧凑单行并改成紧凑——看原始字节后
  // 发现参考文件就是美化多行，紧凑反而制造不一致。格式判断只认原始字节，
  // 不认派生数字。展示与复制必须同一份：fallback 选区复制走 DOM。
  const json = `${JSON.stringify(entry.importJson, null, 2)}\n`
  const count = entry.missingCount || entry.importJson.scopes.user.length
  const consoleBtn = entry.consoleUrl
    ? `<a class="btn ghost" href="${escapeHtml(entry.consoleUrl)}" target="_blank" rel="noopener">打开飞书权限页 ↗</a>`
    : ''
  return page(
    '权限批量导入助手',
    `<div class="panel fade" style="margin-top:28px">
<h1>权限批量导入助手</h1>
<p class="muted" style="margin:8px 0 0">应用 <span class="mono">${escapeHtml(entry.appId || '?')}</span> 缺 <b>${count}</b> 项权限${entry.summary ? `：${escapeHtml(entry.summary)}` : ''}</p>
<ol class="muted" style="margin:14px 0 0;padding-left:20px;line-height:1.9">
<li>点「打开飞书权限页」（需要用<b>创建这个应用的飞书账号</b>登录）</li>
<li>页面右上角 → 批量导入/导出权限 → <b>导出</b>，先留一份现状备份</li>
<li>点「<b>导入</b>」→ 回本页点「一键复制 JSON」→ 粘贴进导入框 → 下一步；若粘贴仍提示格式问题，改点「下载 .json 文件」用导入框的<b>选择文件</b>方式上传</li>
<li>提交后等企业管理员审批通过，回到飞书对 Bot 说一声，它会重新试</li>
</ol>
<div style="display:flex;gap:10px;flex-wrap:wrap;margin:16px 0 0">
<button class="btn" id="cpb" onclick="cpj()">一键复制 JSON</button>
<button class="btn ghost" id="dlb" onclick="dlj()">下载 .json 文件</button>
${consoleBtn}
</div>
<pre id="sj" class="mono" style="margin:14px 0 0;padding:14px;background:var(--bg);border:1px solid var(--line-2);border-radius:9px;font-size:12px;line-height:1.55;white-space:pre;overflow:auto;max-height:440px">${escapeHtml(json)}</pre>
<p class="tiny" style="margin:12px 0 0">格式与飞书官方批量导入模板一致（标准缩进 JSON），复制或下载后请勿改动。清单已排除人事、薪酬、考勤、门禁等不该给的权限——<b>别在后台用「全选」</b>。本页链接 7 天内有效，可重复打开。</p>
</div>
<script>
function cpj(){
  var t=document.getElementById('sj').textContent
  var b=document.getElementById('cpb')
  function ok(){b.textContent='已复制 ✓';setTimeout(function(){b.textContent='一键复制 JSON'},2200)}
  function fb(){
    var r=document.createRange();r.selectNodeContents(document.getElementById('sj'))
    var s=getSelection();s.removeAllRanges();s.addRange(r)
    try{document.execCommand('copy');ok()}catch(e){b.textContent='复制失败，请长按/全选手动复制'}
    s.removeAllRanges()
  }
  if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(ok,fb)}else{fb()}
}
function dlj(){
  var t=document.getElementById('sj').textContent
  var a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([t],{type:'application/json'}))
  a.download='lark-import-${escapeHtml(String(entry.appId || 'scopes'))}.json'
  document.body.appendChild(a);a.click();a.remove()
  setTimeout(function(){URL.revokeObjectURL(a.href)},4000)
}
</script>`,
  )
}

export function adminLoginPage(err) {
  return page(
    '管理员登录 · H 平台',
    `<div class="panel fade" style="margin-top:88px;max-width:360px;margin-left:auto;margin-right:auto;padding:26px 22px">
<div class="ptitle">${I.lock} 管理员登录</div>
${err ? `<p class="warn" style="margin:0 0 10px">${escapeHtml(err)}</p>` : ''}
<input id="pw" type="password" placeholder="管理员密码" style="width:100%" onkeydown="if(event.key==='Enter')login()">
<button class="btn" style="width:100%;justify-content:center;margin-top:12px" onclick="login()">登录</button>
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

export function companyOntologyLoginPage(err) {
  return page(
    '公司 AI Ontology 登录',
    `<div class="panel fade" style="margin-top:88px;max-width:390px;margin-left:auto;margin-right:auto;padding:26px 22px">
<div class="ptitle">${I.lock} 公司 AI Ontology</div>
<p class="muted" style="margin:-4px 0 16px">输入 Ontology 独立访问密码。此密码不能进入 H 平台管理控制台。</p>
${err ? `<p class="warn" style="margin:0 0 10px">${escapeHtml(err)}</p>` : ''}
<input id="pw" type="password" placeholder="Ontology 访问密码" style="width:100%" onkeydown="if(event.key==='Enter')login()">
<button class="btn" style="width:100%;justify-content:center;margin-top:12px" onclick="login()">进入 Ontology</button>
</div>
<script>
async function login(){
  const btn=document.querySelector('button.btn')
  const pw=(document.getElementById('pw').value||'').trim()
  if(!pw){alert('请输入密码');return}
  const old=btn.textContent;btn.disabled=true;btn.textContent='验证中…'
  try{
    const r=await fetch('/admin/company-ontology/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:pw})})
    if(r.ok){location.href='/admin/company-ontology#architecture';return}
    let msg='密码错误'
    try{const d=await r.json();msg=d.error||('登录失败 HTTP '+r.status)}catch{msg='登录失败 HTTP '+r.status}
    alert(msg)
  }catch(e){
    alert('登录请求失败：'+(e&&e.message||e)+'。请检查网络后重试。')
  }finally{
    btn.disabled=false;btn.textContent=old
  }
}
</script>`,
  )
}

function bindDot(info) {
  if (info?.needRebind) return '<span class="badge b-warn">需重绑</span>'
  return info?.bound
    ? '<span class="badge b-ok">已绑</span>'
    : '<span class="tiny">—</span>'
}

/** 来源标签（multica origin 模式：Skill 从哪来一眼可见）。 */
function originLabel(origin) {
  const map = {
    skills_sh: 'Skills.sh',
    claudeskills: 'ClaudeSkills',
    github: 'GitHub',
    raw: '直链',
    fork: '复制',
    'bot-assisted': 'Bot 创建',
    'bot-assisted-fork': 'Bot 复制优化',
    'manual-update': '后台编辑',
    rollback: '版本恢复',
    file: '本地文件',
    manual: '手写',
  }
  return origin?.type && map[origin.type] ? map[origin.type] : '手写'
}

/** 层展示名（2026-07-25 川哥拍板：L0=系统全局层 / L1=公司部门层 / L2=个人层）。 */
function layerName(layer, { short = false } = {}) {
  if (layer === 'platform') return short ? '系统全局' : '系统全局层'
  if (layer.startsWith('org:')) return `${short ? '部门' : '公司部门层'}·${layer.slice(4)}`
  return `${short ? '个人' : '个人层'}·${layer.slice(5)}`
}

function layerBadgeHtml(layer) {
  const cls = layer === 'platform' ? 'b-mute' : layer.startsWith('org:') ? 'b-info' : 'b-pend'
  return `<span class="badge ${cls}">${escapeHtml(layerName(layer, { short: true }))}</span>`
}

/** 市场弹层壳（multica CreateSkillDialog 模式：列表页只留「+ 添加」按钮）。 */
function marketModal({ title, apiBase, layerPickerHtml = '', pickLayerJs = 'return undefined' }) {
  return `<div id="mkModal" class="mkmodal">
<div class="panel" style="max-width:460px;width:100%;margin:0;max-height:85svh;overflow-y:auto">
<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
  <b style="font-size:15px">${title}</b>
  <button class="btn ghost sm" onclick="mkClose()" style="padding:4px 8px">${I.x}</button>
</div>
${marketWidget({ apiBase, layerPickerHtml, pickLayerJs })}
</div></div>
<script>
function mkOpen(){document.getElementById('mkModal').style.display='flex'}
function mkClose(){document.getElementById('mkModal').style.display='none'}
document.getElementById('mkModal').addEventListener('click',function(e){if(e.target===this)mkClose()})
</script>`
}

/**
 * H-P4.1 · skill 正文查看器（只读），管理台与用户后台共用。
 *
 * 为什么要有：在此之前列表只给「名字 + 简介」，用户看得见装了什么，看不见它
 * 让助手怎么做事。记忆和人格规则早就是白盒（能读能改），skills 是最后一块黑盒
 * ——方法论落到 L0 层之后，这块不补，白盒就只做了一半。
 *
 * 只读没有编辑：platform / org 层本来就不归用户管，个人层要改走「移除后重装」，
 * 在这里塞个编辑器等于开第二条写入路径，绕过 addContent 的安全扫描。
 */
function skillViewModal(apiBase) {
  return `<div id="svModal" class="mkmodal">
<div class="panel sv-panel">
<div class="sv-head">
  <div style="min-width:0">
    <b id="svName" style="font-size:15px"></b>
    <div class="tiny mono" id="svMeta" style="color:var(--text-3);margin-top:2px"></div>
  </div>
  <div style="display:flex;gap:6px;flex:none">
    <button class="btn ghost sm" id="svHistoryBtn" onclick="svHistory()" style="display:none">版本</button>
    <button class="btn sm" id="svEditBtn" onclick="svEdit()" style="display:none">编辑</button>
    <button class="btn ghost sm" onclick="svClose()" style="padding:4px 8px">${I.x}</button>
  </div>
</div>
<div id="svBody" class="sv-body"></div>
<div id="svEditPane" style="display:none;padding:14px 18px 18px">
  <textarea id="svEditor" class="mono" style="width:100%;min-height:340px;font-size:12px;line-height:1.65"></textarea>
  <div id="svEditErr" class="skerr" style="text-align:left;max-width:none;margin-top:6px"></div>
  <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px">
    <button class="btn ghost sm" onclick="svEditCancel()">取消</button>
    <button class="btn sm" id="svSaveBtn" onclick="svSave()">保存更新</button>
  </div>
</div>
<div id="svHistoryPane" style="display:none;padding:14px 18px 18px"></div>
</div></div>
<script>
var SV_KEY='',SV_NAME='',SV_SHA='',SV_SUMMARY='',SV_CONTENT='',SV_EDITABLE=false
function svClose(){document.getElementById('svModal').style.display='none'}
async function svOpen(key,name){
  SV_KEY=key;SV_NAME=name||key;SV_SHA='';SV_SUMMARY='';SV_CONTENT='';SV_EDITABLE=false
  document.getElementById('svName').textContent = name || key
  document.getElementById('svMeta').textContent = '加载中…'
  document.getElementById('svBody').textContent = ''
  document.getElementById('svBody').style.display='block'
  document.getElementById('svEditPane').style.display='none'
  document.getElementById('svHistoryPane').style.display='none'
  document.getElementById('svEditBtn').style.display='none'
  document.getElementById('svHistoryBtn').style.display='none'
  document.getElementById('svModal').style.display='flex'
  try{
    const r = await fetch(${JSON.stringify(apiBase)}+'/skill-content?key='+encodeURIComponent(key))
    const d = await r.json().catch(function(){return null})
    if(!d || !d.ok){
      document.getElementById('svMeta').textContent = ''
      document.getElementById('svBody').textContent = (d && d.error) || '读取失败'
      return
    }
    const layer = d.layer==='platform' ? '系统全局 · 平台维护，只读'
      : (String(d.layer||'').indexOf('org:')===0 ? '公司部门层 · 部门负责人维护' : '我的个人层')
    document.getElementById('svMeta').textContent = layer + ' · ' + (d.size/1024).toFixed(1) + 'KB'
    // textContent 而非 innerHTML：正文是任意 markdown，可能含 <script>
    SV_SHA=String(d.sha256||'');SV_SUMMARY=String(d.summaryZh||'');SV_CONTENT=String(d.content||'');SV_EDITABLE=Boolean(d.editable)
    document.getElementById('svBody').textContent = SV_CONTENT
    if(SV_EDITABLE){
      document.getElementById('svEditBtn').style.display='inline-block'
      document.getElementById('svHistoryBtn').style.display='inline-block'
    }
  }catch(e){
    document.getElementById('svMeta').textContent = ''
    document.getElementById('svBody').textContent = '读取失败：' + (e.message||e)
  }
}
function svEdit(){
  if(!SV_EDITABLE)return
  document.getElementById('svBody').style.display='none'
  document.getElementById('svHistoryPane').style.display='none'
  document.getElementById('svEditPane').style.display='block'
  document.getElementById('svEditor').value=SV_CONTENT
  document.getElementById('svEditErr').textContent=''
}
function svEditCancel(){
  document.getElementById('svEditPane').style.display='none'
  document.getElementById('svBody').style.display='block'
}
async function svSave(){
  const content=document.getElementById('svEditor').value
  const btn=document.getElementById('svSaveBtn');const err=document.getElementById('svEditErr')
  err.textContent='';btn.disabled=true;btn.textContent='保存中…'
  try{
    const r=await fetch(${JSON.stringify(apiBase)}+'/skill',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'upsert-content',name:SV_NAME,content,summaryZh:SV_SUMMARY,expectedSha:SV_SHA,reason:'dashboard-edit'})})
    const d=await r.json().catch(function(){return null})
    if(!r.ok||!d||!d.ok)throw new Error((d&&d.error)||'保存失败')
    location.reload()
  }catch(e){err.textContent=e.message||String(e);btn.disabled=false;btn.textContent='保存更新'}
}
async function svHistory(){
  if(!SV_EDITABLE)return
  const pane=document.getElementById('svHistoryPane');pane.replaceChildren();pane.style.display='block'
  document.getElementById('svBody').style.display='none';document.getElementById('svEditPane').style.display='none'
  pane.textContent='加载版本…'
  try{
    const r=await fetch(${JSON.stringify(apiBase)}+'/skill-revisions?key='+encodeURIComponent(SV_KEY))
    const d=await r.json().catch(function(){return null})
    if(!r.ok||!d||!d.ok)throw new Error((d&&d.error)||'读取失败')
    pane.replaceChildren()
    if(!d.revisions.length){pane.textContent='还没有历史版本。第一次更新后会自动保留旧版。';return}
    d.revisions.forEach(function(v){
      const row=document.createElement('div');row.className='row';row.style.marginBottom='8px'
      const info=document.createElement('div');info.style.flex='1'
      const title=document.createElement('b');title.textContent=String(v.sha256||'').slice(0,12)
      const meta=document.createElement('div');meta.className='tiny';meta.textContent=String(v.capturedAt||'').slice(0,16).replace('T',' ')+' · '+String(v.reason||'更新前')
      info.appendChild(title);info.appendChild(meta)
      const button=document.createElement('button');button.className='btn ghost sm';button.textContent='恢复此版'
      button.addEventListener('click',function(){svRollback(v.id)})
      row.appendChild(info);row.appendChild(button);pane.appendChild(row)
    })
  }catch(e){pane.textContent='版本读取失败：'+(e.message||e)}
}
async function svRollback(revisionId){
  if(!confirm('确认恢复到这个版本？当前正文会自动保存为新历史版本。'))return
  const r=await fetch(${JSON.stringify(apiBase)}+'/skill',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'rollback',key:SV_KEY,revisionId,expectedSha:SV_SHA})})
  const d=await r.json().catch(function(){return null})
  if(r.ok&&d&&d.ok)location.reload();else alert((d&&d.error)||'恢复失败')
}
document.getElementById('svModal').addEventListener('click',function(e){if(e.target===this)svClose()})
document.addEventListener('keydown',function(e){if(e.key==='Escape')svClose()})
</script>`
}

const SKILL_VIEW_CSS = `
.sv-panel{max-width:760px;width:100%;margin:0;max-height:85svh;display:flex;flex-direction:column;padding:0}
.sv-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;
 padding:14px 18px;border-bottom:1px solid var(--line)}
.sv-body{flex:1;min-height:0;overflow:auto;padding:14px 18px 18px;margin:0;
 font:12px/1.7 ui-monospace,"SF Mono",Menlo,monospace;color:var(--text-2);
 white-space:pre-wrap;word-break:break-word;-webkit-overflow-scrolling:touch}
@media (max-width:600px){.sv-head{padding:12px 14px}.sv-body{padding:12px 14px 16px;font-size:11.5px}}
`

/**
 * 共享「市场」组件：搜索 skills.sh + multica 式链接导入（来源卡实时高亮）。
 * 管理台与用户 dashboard 复用同一份 HTML+JS；差异只在 apiBase 与层选择器。
 * pickLayerJs：返回 layer 的 JS 表达式体；用户侧返回 undefined（服务端强制）。
 */
function marketWidget({ apiBase, layerPickerHtml = '', pickLayerJs = 'return undefined' }) {
  const html = `
<div class="mtabs">
  <button class="mtab active" id="mtab_search" onclick="mkTab('search')">搜索市场</button>
  <button class="mtab" id="mtab_url" onclick="mkTab('url')">链接导入</button>
  <button class="mtab" id="mtab_write" onclick="mkTab('write')">手动创建</button>
  <button class="mtab" id="mtab_file" onclick="mkTab('file')">本地导入</button>
</div>
${layerPickerHtml}
<div id="mpane_search">
  <div style="display:flex;gap:6px">
    <input id="skQ" placeholder="搜 ClaudeSkills + Skills.sh…" style="flex:1;min-width:0" onkeydown="if(event.key==='Enter')searchSkills()">
    <button class="btn sm" onclick="searchSkills()" style="padding:8px 11px">${I.search}</button>
  </div>
  <div id="skResults"></div>
</div>
<div id="mpane_url" style="display:none">
  <input id="impUrl" class="mono" placeholder="github.com/owner/repo 或 skills.sh/owner/repo/skill" style="width:100%;font-size:12.5px" oninput="impDetect()" onkeydown="if(event.key==='Enter')importUrl()">
  <div style="display:flex;gap:6px;align-items:center;margin-top:10px">
    <input id="impName" placeholder="名称（留空自动取）" style="width:150px;padding:6px 8px;font-size:12.5px">
    <button class="btn sm" id="impBtn" onclick="importUrl()">导入</button>
  </div>
  <div id="impErr" class="skerr" style="text-align:left;max-width:none;margin-top:6px"></div>
</div>
<div id="mpane_write" style="display:none">
  <div style="display:flex;flex-direction:column;gap:6px">
    <input id="wName" placeholder="名称（小写字母/数字/连字符，如 my-workflow）" style="width:100%">
    <input id="wSummary" placeholder="中文简介（一句话说清作用，会显示在列表里）" style="width:100%">
    <textarea id="wBody" rows="7" placeholder="直接写 SKILL.md 正文（Markdown）。不写 frontmatter 也行，系统会自动补上 name/description。&#10;&#10;例：&#10;# 周报助手&#10;当用户说「写周报」时，按 完成/进行中/风险 三段整理…" style="width:100%;font-family:ui-monospace,Menlo,monospace;font-size:12px;line-height:1.6;resize:vertical"></textarea>
    <div style="display:flex;gap:6px;align-items:center">
      <button class="btn sm" id="wBtn" onclick="createSkill()">创建</button>
      <span class="tiny">同样会做安全扫描 · 上限 100KB</span>
    </div>
    <div id="wErr" class="skerr" style="text-align:left;max-width:none"></div>
  </div>
</div>
<div id="mpane_file" style="display:none">
  <div style="display:flex;flex-direction:column;gap:8px">
    <label class="dropzone" id="dropZone">
      <input type="file" id="fInput" accept=".md,.markdown,.txt" style="display:none" onchange="onFilePick(this)">
      <b style="font-size:13px">选择 SKILL.md 文件</b>
      <span class="tiny">或把文件拖到这里 · 支持 .md / .txt · ≤100KB</span>
      <span class="tiny mono" id="fName"></span>
    </label>
    <input id="fSkillName" placeholder="名称（能认出时自动填）" style="width:100%;font-size:12.5px">
    <input id="fSummary" placeholder="中文简介（可留空）" style="width:100%;font-size:12.5px">
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <button class="btn sm" id="fBtn" onclick="uploadSkill()" style="flex:none">导入</button>
      <span class="tiny" style="flex:1;min-width:150px">文件只在浏览器读取后提交内容，不上传原文件</span>
    </div>
    <div id="fErr" class="skerr" style="text-align:left;max-width:none"></div>
  </div>
</div>
<div class="tiny" style="margin:12px 0 6px">可直接导入的来源（点卡片去逛，复制链接回「链接导入」）：</div>
<div class="srcGrid">
  <a class="srcCard" id="src_github" href="https://github.com" target="_blank" rel="noopener"><b>GitHub</b><span class="mono">github.com/owner/repo</span></a>
  <a class="srcCard" id="src_skills_sh" href="https://skills.sh" target="_blank" rel="noopener"><b>Skills.sh</b><span class="mono">skills.sh/o/repo/skill</span></a>
  <a class="srcCard" id="src_claudeskills" href="https://claudeskills.info" target="_blank" rel="noopener"><b>ClaudeSkills</b><span class="mono">精选榜 · 也可直接搜</span></a>
  <div class="srcCard" id="src_raw"><b>直链</b><span class="mono">raw.githubusercontent…</span></div>
</div>
<div class="tiny" style="margin:10px 0 6px">仅供浏览找灵感（链接不能直接导入，找到后回 GitHub 取源码链接）：</div>
<div class="srcGrid">
  <a class="srcCard" href="https://clawhub.ai" target="_blank" rel="noopener"><b>ClawHub</b><span class="mono">clawhub.ai · 逛</span></a>
  <a class="srcCard" href="https://lobehub.com/skills" target="_blank" rel="noopener"><b>LobeHub</b><span class="mono">lobehub.com · 逛</span></a>
</div>
<script>
const MK_API=${JSON.stringify(apiBase)}
const MK_PANES=['search','url','write','file']
function pickLayer(){${pickLayerJs}}
function mkTab(t){
  MK_PANES.forEach(function(p){
    document.getElementById('mpane_'+p).style.display=p===t?'':'none'
    document.getElementById('mtab_'+p).classList.toggle('active',p===t)
  })
}
function impDetect(){
  const v=(document.getElementById('impUrl').value||'').toLowerCase()
  const m={github:v.includes('github.com'),skills_sh:v.includes('skills.sh'),claudeskills:v.includes('claudeskills.info'),raw:v.includes('raw.githubusercontent.com')}
  for(const k of ['github','skills_sh','claudeskills','raw'])document.getElementById('src_'+k).classList.toggle('active',!!m[k])
}
function fmtN(n){return n>=1000?(n/1000).toFixed(1).replace(/\\.0$/,'')+'k':n}
async function mkApi(body){
  const r=await fetch(MK_API+'/skill',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  const d=await r.json().catch(()=>({ok:false,error:'HTTP '+r.status}))
  if(r.status===401)location.reload()
  return d
}
function elp(tag,props,txt){var e=document.createElement(tag);if(props)Object.assign(e,props);if(txt!=null)e.textContent=txt;return e}
async function searchSkills(){
  const q=document.getElementById('skQ').value.trim()
  const box=document.getElementById('skResults')
  box.textContent=''
  if(!q)return
  box.appendChild(elp('div',{className:'tiny',style:'padding:10px 0'},'搜索中…'))
  try{
    const r=await fetch(MK_API+'/skill-search?q='+encodeURIComponent(q)).then(x=>x.json())
    if(!r.ok)throw new Error(r.error||'搜索失败')
    box.textContent=''
    if(!r.results.length){box.appendChild(elp('div',{className:'tiny',style:'padding:10px 0'},'没搜到相关 skill'));return}
    if(r.partial&&r.partial.length)box.appendChild(elp('div',{className:'tiny',style:'padding:4px 0'},r.partial.join('、')+' 暂时不可达，只显示其余来源'))
    // 用 DOM API + textContent 构建，外部市场数据绝不进 innerHTML/onclick（防 XSS）
    r.results.forEach(function(s){
      const row=elp('div',{className:'skr'})
      const left=elp('div',{style:'min-width:0'})
      const t=elp('div',{style:'display:flex;align-items:center;gap:6px;min-width:0'})
      t.appendChild(elp('b',{style:'font-size:13px'},s.skillId))
      t.appendChild(elp('span',{className:'badge '+(s.hub==='ClaudeSkills'?'b-info':'b-mute'),style:'font-size:10px;padding:1px 6px'},s.hub))
      left.appendChild(t)
      if(s.summary)left.appendChild(elp('div',{className:'tiny',style:'overflow:hidden;text-overflow:ellipsis;white-space:nowrap'},s.summary))
      left.appendChild(elp('div',{className:'tiny mono',style:'overflow:hidden;text-overflow:ellipsis'},(s.source||s.repoUrl.replace('https://github.com/',''))+' · '+fmtN(s.metric)+' '+s.metricLabel))
      const right=elp('div')
      const btn=elp('button',{className:'btn ghost sm'},'安装')
      btn.dataset.skillId=s.skillId; btn.dataset.source=s.source||''; btn.dataset.repoUrl=s.repoUrl||''
      btn.addEventListener('click',function(){installMarket(this)})
      right.appendChild(btn); row.appendChild(left); row.appendChild(right); box.appendChild(row)
    })
  }catch(e){box.textContent='';box.appendChild(elp('div',{className:'warn',style:'font-size:12.5px;padding:8px 0'},e.message))}
}
async function installMarket(btn){
  const layer=pickLayer(); if(layer===null)return
  btn.disabled=true;btn.textContent='安装中…'
  const cell=btn.parentElement
  const old=cell.querySelector('.skerr'); if(old)old.remove()
  try{
    const r=await mkApi({action:'add-from-market',skillId:btn.dataset.skillId,source:btn.dataset.source,repoUrl:btn.dataset.repoUrl,layer})
    if(!r.ok)throw new Error(r.error||'安装失败')
    btn.textContent=r.status==='pending'?'待批准':'已装'
    setTimeout(()=>location.reload(),700)
  }catch(e){
    btn.disabled=false;btn.textContent='重试'
    const err=document.createElement('div')
    err.className='skerr';err.textContent=e.message
    cell.appendChild(err)
  }
}
async function createSkill(){
  const layer=pickLayer(); if(layer===null)return
  const name=document.getElementById('wName').value.trim()
  const content=document.getElementById('wBody').value
  const summaryZh=document.getElementById('wSummary').value.trim()
  const errEl=document.getElementById('wErr'); errEl.textContent=''
  if(!name){errEl.textContent='填一个名称';return}
  if(!content.trim()){errEl.textContent='正文不能为空';return}
  if(new Blob([content]).size>100*1024){errEl.textContent='正文超过 100KB，精简一下再创建';return}
  const btn=document.getElementById('wBtn'); btn.disabled=true; btn.textContent='创建中…'
  try{
    const r=await mkApi({action:'add-content',kind:'manual',name,content,summaryZh,layer})
    if(!r.ok)throw new Error(r.error||'创建失败')
    btn.textContent=r.status==='pending'?'待批准':'已创建'
    setTimeout(()=>location.reload(),700)
  }catch(e){btn.disabled=false;btn.textContent='创建';errEl.textContent=e.message}
}
let FILE_TEXT='',FILE_NAME=''
function readLocalFile(file){
  const errEl=document.getElementById('fErr'); errEl.textContent=''
  if(!file)return
  if(file.size>100*1024){errEl.textContent='文件超过 100KB';return}
  const rd=new FileReader()
  rd.onload=function(){
    FILE_TEXT=String(rd.result||''); FILE_NAME=file.name
    document.getElementById('fName').textContent=file.name+'（'+(file.size/1024).toFixed(1)+'KB）'
    const el=document.getElementById('fSkillName')
    if(!el.value.trim()){
      let base=file.name.replace(/\\.[^.]+$/,'').toLowerCase()
      // SKILL.md 这种通用文件名取不出信息 → 退回相对路径里的父目录名（选目录时有）
      if(base==='skill'){
        const segs=String(file.webkitRelativePath||'').split('/').filter(Boolean)
        base=segs.length>1?segs[segs.length-2].toLowerCase():''
      }
      el.value=base.replace(/[^a-z0-9-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,40)
      if(!el.value)el.placeholder='请填名称（从文件名认不出）'
    }
  }
  rd.onerror=function(){errEl.textContent='文件读取失败'}
  rd.readAsText(file)
}
function onFilePick(input){readLocalFile(input.files&&input.files[0])}
async function uploadSkill(){
  const layer=pickLayer(); if(layer===null)return
  const errEl=document.getElementById('fErr'); errEl.textContent=''
  if(!FILE_TEXT){errEl.textContent='先选一个文件';return}
  const name=document.getElementById('fSkillName').value.trim()
  if(!name){errEl.textContent='填一个名称';return}
  const btn=document.getElementById('fBtn'); btn.disabled=true; btn.textContent='导入中…'
  try{
    const r=await mkApi({action:'add-content',kind:'file',name,content:FILE_TEXT,filename:FILE_NAME,summaryZh:document.getElementById('fSummary').value.trim(),layer})
    if(!r.ok)throw new Error(r.error||'导入失败')
    btn.textContent=r.status==='pending'?'待批准':'已导入'
    setTimeout(()=>location.reload(),700)
  }catch(e){btn.disabled=false;btn.textContent='导入';errEl.textContent=e.message}
}
;(function(){
  const dz=document.getElementById('dropZone')
  if(!dz)return
  ;['dragenter','dragover'].forEach(function(ev){dz.addEventListener(ev,function(e){e.preventDefault();dz.classList.add('over')})})
  ;['dragleave','drop'].forEach(function(ev){dz.addEventListener(ev,function(e){e.preventDefault();dz.classList.remove('over')})})
  dz.addEventListener('drop',function(e){readLocalFile(e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files[0])})
})()
async function importUrl(){
  const layer=pickLayer(); if(layer===null)return
  const url=document.getElementById('impUrl').value.trim()
  const errEl=document.getElementById('impErr')
  errEl.textContent=''
  if(!url){errEl.textContent='贴一个来源链接';return}
  const btn=document.getElementById('impBtn')
  btn.disabled=true;btn.textContent='导入中…'
  try{
    const r=await mkApi({action:'add-url',url,name:document.getElementById('impName').value.trim(),layer})
    if(!r.ok)throw new Error(r.error||'导入失败')
    btn.textContent=r.status==='pending'?'待批准':'已导入 '+r.name
    setTimeout(()=>location.reload(),700)
  }catch(e){btn.disabled=false;btn.textContent='导入';errEl.textContent=e.message}
}
</script>`
  return html
}

const MARKET_CSS = `
.mtabs{display:flex;gap:2px;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:3px;margin-bottom:10px}
.mtab{flex:1;border:0;background:transparent;color:var(--text-2);font-family:inherit;font-size:12.5px;font-weight:600;padding:6px 0;border-radius:6px;cursor:pointer;white-space:nowrap}
.mtab.active{background:var(--surface);color:var(--text);box-shadow:0 1px 2px rgba(0,0,0,.06)}
.srcGrid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
@media (max-width:420px){.srcGrid{grid-template-columns:repeat(2,minmax(0,1fr))}}
textarea{font-family:inherit;font-size:13.5px;color:var(--text);background:var(--surface);border:1px solid var(--line-2);border-radius:7px;padding:8px 10px;outline:none;transition:border-color .15s}
textarea:focus{border-color:var(--accent)}
.dropzone{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;
 border:1.5px dashed var(--line-2);border-radius:9px;padding:18px 12px;cursor:pointer;text-align:center;transition:border-color .15s,background .15s}
.dropzone:hover,.dropzone.over{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 5%,transparent)}
.srcCard{display:flex;flex-direction:column;gap:2px;border:1px solid var(--line);border-radius:8px;padding:8px 9px;text-decoration:none;color:var(--text);transition:border-color .15s,background .15s;min-width:0}
.srcCard b{font-size:12px}
.srcCard span{font-size:10px;color:var(--text-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.srcCard.active{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 6%,transparent)}
.skr{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 0;border-bottom:1px dashed var(--line)}
.skr>div:last-child{display:flex;flex-direction:column;align-items:flex-end;gap:3px;flex:none}
.skerr{color:var(--warn-fg);font-size:11px;max-width:150px;text-align:right;line-height:1.4}
.mkmodal{position:fixed;inset:0;background:rgba(20,20,20,.5);display:none;z-index:60;align-items:center;justify-content:center;padding:16px}
`

/**
 * 中文功能简介：优先管理员写的 summaryZh，其次 frontmatter description（截断）。
 * 都没有就给一句兜底，不留空行——列表里每条都该有「这玩意干嘛的」。
 */
function skillSummary(s) {
  const zh = (s.summaryZh || '').trim()
  if (zh) return zh
  const d = (s.description || '').trim().replace(/\s+/g, ' ')
  if (d) return d.length > 96 ? `${d.slice(0, 96)}…` : d
  return '暂无简介'
}

/**
 * Skills 表组件（管理台 / 用户页共用，multica skill-list-toolbar 模式）：
 * 搜索 + 多维筛选（每维单选 chip，计数取自**未筛选全集**，故切一维不会让别维
 * 选项消失）+ 「n / total」收窄提示 + 清空 + 10 条/页分页。
 * 数据全在页面里，筛选/分页纯客户端 toggle display —— 零请求、零框架。
 *
 * @param {object} o
 * @param {string} o.id       组件实例 id 前缀（两页可共存）
 * @param {Array}  o.rows     [{cells:[html...], data:{dim:value}, search:'可搜文本'}]
 * @param {Array}  o.headers  表头文案
 * @param {Array}  o.dims     [{key,label,keepEmpty?,options:[{v,label}]}]
 *   keepEmpty：计数为 0 的选项也保留（置灰不可点）。默认隐藏零计数是为了不让
 *   「来源」这类枚举很多的维度堆一排空选项；但**二元维度必须常驻**——川哥在
 *   自己后台只看到「共享给我的」，就以为压根没有「我创建的」这个筛选（2026-07-26 实证）。
 * @param {string} o.emptyHtml 无数据时的整表空态
 */
function skillsTable({ id, rows, headers, dims, emptyHtml }) {
  const total = rows.length
  const body = rows
    .map(
      (r) =>
        `<tr class="skrow" data-search="${escapeHtml(r.search || '')}" ${Object.entries(r.data || {})
          .map(([k, v]) => `data-${k}="${escapeHtml(v)}"`)
          .join(' ')}>${r.cells.join('')}</tr>`,
    )
    .join('')
  // 每维选项计数取自全集（multica：切一维不让别维选项消失）
  const dimHtml = dims
    .map((d) => {
      const counts = new Map()
      for (const r of rows) {
        const v = String(r.data?.[d.key] ?? '')
        counts.set(v, (counts.get(v) || 0) + 1)
      }
      const opts = [{ v: '', label: '全部', n: total }]
        .concat(
          d.options
            .map((o) => ({ ...o, n: counts.get(o.v) || 0 }))
            .filter((o) => o.n > 0 || d.keepEmpty),
        )
        .map(
          (o) =>
            `<button class="fchip${o.v === '' ? ' active' : ''}" data-dim="${d.key}" data-v="${escapeHtml(o.v)}"${o.n ? '' : ' disabled'}>${escapeHtml(o.label)}<i>${o.n}</i></button>`,
        )
        .join('')
      return `<div class="fgroup"><span class="flabel">${escapeHtml(d.label)}</span>${opts}</div>`
    })
    .join('')

  return `<div id="${id}" class="sktable">
${total ? `<div class="sktool">
  <div class="skbar">
    <input class="skSearch" placeholder="搜索名称或简介…" oninput="skFilter('${id}')">
    <span class="skcount tiny"></span>
    <button class="btn ghost sm skclear" onclick="skClear('${id}')" style="display:none">清空筛选</button>
  </div>
  ${dimHtml}
</div>` : ''}
<div style="overflow-x:auto;margin:0 -20px;padding:0 20px"><table>
<thead><tr>${headers
  .map((h) =>
    typeof h === 'string'
      ? `<th>${h}</th>`
      : `<th class="col-${h.hide}-hide">${h.label}</th>`,
  )
  .join('')}</tr></thead>
<tbody>${body || `<tr><td colspan="${headers.length}">${emptyHtml}</td></tr>`}</tbody>
<tbody class="sknohit" style="display:none"><tr><td colspan="${headers.length}" class="tiny" style="text-align:center;padding:22px 0">没有匹配的 skill —— 换个词或清空筛选</td></tr></tbody>
</table></div>
${total > 10 ? `<div class="skpager">
  <button class="btn ghost sm" onclick="skPage('${id}',-1)">上一页</button>
  <span class="tiny skpageinfo"></span>
  <button class="btn ghost sm" onclick="skPage('${id}',1)">下一页</button>
</div>` : ''}
</div>`
}

const STATBAR_CSS = `
.statbar{display:flex;gap:0;background:var(--surface);border:1px solid var(--line);
 border-radius:var(--r);margin-bottom:16px;overflow-x:auto}
.statbar>div{flex:1;min-width:104px;padding:14px 18px}
.statbar>div.sep{border-left:1px solid var(--line)}
.statnum{font-size:21px;font-weight:650;letter-spacing:-.02em;margin-top:2px}
/* 时间戳这类非数字值走小字号：21px 等宽在 104px 格子里必折成两行 */
.statnum.txt{font-size:14px;font-weight:600;letter-spacing:0;white-space:nowrap;padding-top:5px}
`

const SKILLS_TABLE_CSS = `
.sktable{margin-top:2px}
.sktool{display:flex;flex-direction:column;gap:7px;margin-bottom:10px}
.skbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.skSearch{flex:1;min-width:170px;padding:7px 10px;font-size:13px}
.fgroup{display:flex;gap:5px;align-items:center;flex-wrap:wrap}
.flabel{font-size:11.5px;color:var(--text-3);min-width:34px}
.fchip{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line);background:transparent;
 color:var(--text-2);font-family:inherit;font-size:12px;padding:3px 9px;border-radius:999px;cursor:pointer;
 transition:border-color .15s,background .15s,color .15s}
.fchip:hover{border-color:var(--text-3)}
.fchip[disabled]{opacity:.42;cursor:default}
.fchip[disabled]:hover{border-color:var(--line)}
.fchip i{font-style:normal;font-size:10.5px;color:var(--text-3);font-family:ui-monospace,Menlo,monospace}
.fchip.active{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 8%,transparent);color:var(--accent);font-weight:600}
.fchip.active i{color:var(--accent)}
.skpager{display:flex;gap:10px;align-items:center;justify-content:center;margin-top:12px}
.skcount{white-space:nowrap}
.lbl-sm{display:none}
@media (max-width:560px){.lbl-full{display:none}.lbl-sm{display:inline}}
.sktable td:first-child{min-width:150px}
@media (max-width:560px){
  .col-sm-hide,.sktable td.col-sm-hide{display:none}
  .sktable table{table-layout:fixed;width:100%}
  /* fixed 布局要给名称列和操作列显式配比，否则各列平分把名称挤成竖排。
     中间列按 col-sm-hide 隐藏后剩几列就平分几列——**别按 nth-child 定宽**，
     加一列就会错位（归属列 v1.10.0 插在第 2 位时踩过）。 */
  .sktable td:first-child,.sktable th:first-child{width:40%;min-width:0}
  .sktable td:last-child,.sktable th:last-child{width:72px}
  /* 兜底：真放不下时用省略号，别硬裁半个字 */
  .sktable td .badge{max-width:100%;overflow:hidden;text-overflow:ellipsis;vertical-align:middle}
  .sktable th{overflow:hidden;text-overflow:ellipsis}
  .sktable td:last-child>div{flex-direction:column;gap:4px;align-items:stretch}
  .sktable td:last-child .btn{justify-content:center;padding:4px 6px;font-size:11.5px;white-space:nowrap}
  .sktable .skdesc{max-width:none}
  .sktable td,.sktable th{padding:9px 4px}
  .fgroup{gap:4px}
  .flabel{min-width:28px}
  .fchip{padding:3px 7px;font-size:11.5px}
}
`

const SKILLS_TABLE_JS = `
const SK_PAGE_SIZE=10
const skState={}
function skFilter(id,resetPage){
  const root=document.getElementById(id)
  if(!root)return
  const st=skState[id]||(skState[id]={page:0,f:{}})
  if(resetPage!==false)st.page=0
  const q=(root.querySelector('.skSearch')?.value||'').trim().toLowerCase()
  const rows=[...root.querySelectorAll('tr.skrow')]
  const hits=rows.filter(function(tr){
    if(q&&!(tr.dataset.search||'').toLowerCase().includes(q))return false
    for(const k in st.f){if(st.f[k]&&tr.dataset[k]!==st.f[k])return false}
    return true
  })
  const pages=Math.max(1,Math.ceil(hits.length/SK_PAGE_SIZE))
  if(st.page>pages-1)st.page=pages-1
  const from=st.page*SK_PAGE_SIZE
  rows.forEach(function(tr){tr.style.display='none'})
  hits.slice(from,from+SK_PAGE_SIZE).forEach(function(tr){tr.style.display=''})
  const nohit=root.querySelector('.sknohit')
  if(nohit)nohit.style.display=hits.length?'none':''
  const cnt=root.querySelector('.skcount')
  if(cnt)cnt.textContent=hits.length===rows.length?(rows.length+' 个'):(hits.length+' / '+rows.length+' 个')
  const info=root.querySelector('.skpageinfo')
  if(info)info.textContent='第 '+(st.page+1)+' / '+pages+' 页'
  const pager=root.querySelector('.skpager')
  if(pager)pager.style.display=hits.length>SK_PAGE_SIZE?'':'none'
  const clr=root.querySelector('.skclear')
  const dirty=q||Object.values(st.f).some(Boolean)
  if(clr)clr.style.display=dirty?'':'none'
}
function skPage(id,delta){
  const st=skState[id]||(skState[id]={page:0,f:{}})
  st.page=Math.max(0,st.page+delta)
  skFilter(id,false)
}
function skClear(id){
  const root=document.getElementById(id)
  const s=root.querySelector('.skSearch'); if(s)s.value=''
  skState[id]={page:0,f:{}}
  root.querySelectorAll('.fchip').forEach(function(c){c.classList.toggle('active',c.dataset.v==='')})
  skFilter(id)
}
document.addEventListener('click',function(e){
  const chip=e.target.closest?e.target.closest('.fchip'):null
  if(!chip)return
  const root=chip.closest('.sktable'); if(!root)return
  const id=root.id, dim=chip.dataset.dim
  const st=skState[id]||(skState[id]={page:0,f:{}})
  st.f[dim]=chip.dataset.v||''
  root.querySelectorAll('.fchip[data-dim="'+dim+'"]').forEach(function(c){c.classList.toggle('active',c===chip)})
  skFilter(id)
})
document.querySelectorAll('.sktable').forEach(function(el){skFilter(el.id)})
`

function skillStatus(s) {
  if ((s.status || 'active') === 'pending') return '<span class="badge b-pend">待批准</span>'
  return s.installedSha === s.sha256
    ? '<span class="badge b-ok">已下发</span>'
    : '<span class="badge b-info">同步中</span>'
}

/**
 * 显示名是真人姓名，还是 Bot 名兜底？
 *
 * 开通那刻通讯录常读不到（新 App 还没这个权限，v1.13.3 起 addons 会在扫码时
 * 一并申请），先用 Bot 名占位，执行面的目录机器人靠 union_id 查到真名后写回
 * ——真机实测约 16 分钟。中间这段要能一眼看出来，否则用户/管理员会把 Bot 名
 * 当成本人姓名。realName 是老字段、nameSource 是 v1.13.2 加的，认任一个。
 * 与 server.mjs backfillDisplayNames 的判定同源，改一处要改三处。
 */
function nameIsReal(u) {
  return u.nameSource === 'directory' || Boolean(u.realName)
}

function runtimePaneBody(view = {}) {
  const legacy = view.latest ? { dev198: {
    latest: view.latest,
    peaks: view.peaks || {},
    capacity: view.capacity,
    stale: view.stale,
    sampleCount: view.sampleCount || 0,
  } } : {}
  const source = view.sites && typeof view.sites === 'object' ? view.sites : legacy
  const names = [...new Set(['dev198', 'mini', ...Object.keys(source)])]
  const percent = (value) => value == null ? '采集中' : `${Number(value).toFixed(1)}%`
  const bytes = (value) => {
    const amount = Number(value) || 0
    if (!amount) return '—'
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    const index = Math.min(units.length - 1, Math.floor(Math.log(amount) / Math.log(1024)))
    return `${(amount / (1024 ** index)).toFixed(index > 2 ? 1 : 0)} ${units[index]}`
  }
  const badgeClass = (level) => level === 'healthy' ? 'b-ok' : level === 'attention' ? 'b-pend' : level === 'critical' ? 'b-warn' : 'b-mute'
  const cards = names.map((name) => {
    const siteView = source[name] || {}
    const latest = siteView.latest || null
    const host = latest?.host || {}
    const platform = latest?.platform || {}
    const peak = siteView.peaks || {}
    const site = latest?.site || {}
    const capacity = siteView.capacity || { level: 'unknown', label: '等待数据', reasons: [`${name} 尚未上报性能数据`], nextBatchBots: 0, perUserBotGuide: 1 }
    const currentAndPeak = (current, max) => `${percent(current)} / ${percent(max)}`
    const collected = latest?.collectedAt
      ? `<span data-time="${escapeHtml(latest.collectedAt)}">${escapeHtml(latest.collectedAt)}</span>`
      : '尚未收到'
    const version = site.version || '尚未上报'
    const reasons = (capacity.reasons || []).join('；') || '暂无判断依据'
    const serviceText = latest
      ? `Bridge ${platform.bridgeConnected ? '正常' : '异常'} · Runner ${platform.runnerWorkerConnected ? '正常' : '异常'}`
      : `等待 ${name} 首次上报`
    return `<section class="card" data-runtime-site="${escapeHtml(name)}" style="margin-bottom:14px">
  <div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start;flex-wrap:wrap">
    <div><b style="font-size:16px">${escapeHtml(name)}</b><div class="tiny" style="margin-top:5px">版本 <span data-rt-field="version" class="mono">${escapeHtml(version)}</span> · 样本 <span data-rt-field="samples">${Number(siteView.sampleCount) || 0}</span> · <span data-rt-field="freshness">${siteView.stale === false ? '数据新鲜' : '等待或已过期'}</span></div></div>
    <span data-rt-field="riskBadge" class="badge ${badgeClass(capacity.level)}">${escapeHtml(capacity.label)}</span>
  </div>
  <div data-rt-field="riskReasons" style="margin-top:10px;line-height:1.7">${escapeHtml(reasons)}</div>
  <div class="statbar" style="margin-top:12px">
    ${[
      ['CPU 当前 / 峰值', currentAndPeak(host.cpuPercent, peak.cpuPercent), 'cpu'],
      ['系统负载 / 峰值', currentAndPeak(host.load1Percent, peak.load1Percent), 'load'],
      ['内存当前 / 峰值', currentAndPeak(host.memoryUsedPercent, peak.memoryUsedPercent), 'memory'],
      ['磁盘当前 / 峰值', currentAndPeak(host.diskUsedPercent, peak.diskUsedPercent), 'disk'],
    ].map(([label, value, field], index) => `<div${index ? ' class="sep"' : ''}><div class="tiny">${label}</div><div data-rt-field="${field}" class="statnum txt mono">${value}</div></div>`).join('')}
  </div>
  <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-top:12px">
    <div>
      <div class="row"><span>在线 Bot</span><b data-rt-field="bots" class="mono">${platform.botsConnected || 0} / ${platform.botsTotal || 0}</b></div>
      <div class="row"><span>运行中 / 等待</span><b data-rt-field="tasks" class="mono">${platform.activeTasks || 0} / ${platform.waitingTasks || 0}</b></div>
      <div class="row"><span>队列深度</span><b data-rt-field="queue" class="mono">${platform.queueDepth || 0}</b></div>
      <div class="row"><span>任务峰值</span><b data-rt-field="taskPeak" class="mono">${peak.activeTasks || 0} 运行 · ${peak.waitingTasks || 0} 等待</b></div>
    </div>
    <div>
      <div class="row"><span>Bridge / Runner</span><b data-rt-field="services">${escapeHtml(serviceText)}</b></div>
      <div class="row"><span>待送达 / 未收口</span><b data-rt-field="recovery" class="mono">${platform.outboxPending || 0} / ${platform.orphanedTasks || 0}</b></div>
      <div class="row"><span>Bridge 内存</span><b data-rt-field="rss" class="mono">${bytes(host.bridgeRssBytes)}</b></div>
      <div class="row"><span>数据更新时间</span><b data-rt-field="updated" class="mono">${collected}</b></div>
    </div>
  </div>
  <div data-rt-field="capacityGuide" class="tiny" style="margin-top:10px">单用户建议不超过 ${Number(capacity.perUserBotGuide) || 1} 个 Bot；下一批最多新增 ${Number(capacity.nextBatchBots) || 0} 个。</div>
</section>`
  }).join('')
  const summary = view.summary || {}
  return `<div id="runtimeRoot">
<div class="card" style="margin-bottom:14px">
  <div class="sect-t">A/B 总览</div>
  <div class="tiny" style="margin-top:5px">Mini 与 dev198 独立采集、独立峰值、独立容量判断；旧单站报告自动归入 dev198。</div>
  <div class="statbar" style="margin-top:12px">
    <div><div class="tiny">已上报站点</div><div data-rt-summary="sites" class="mono statnum">${Number(summary.sitesTotal) || Object.keys(source).length}</div></div>
    <div class="sep"><div class="tiny">过期站点</div><div data-rt-summary="stale" class="mono statnum">${Number(summary.sitesStale) || 0}</div></div>
    <div class="sep"><div class="tiny">在线 Bot</div><div data-rt-summary="bots" class="mono statnum">${Number(summary.botsConnected) || 0} / ${Number(summary.botsTotal) || 0}</div></div>
  </div>
</div>
${cards}
</div>`
}

function architecturePaneBody(view = {}) {
  const components = view.components || []
  const componentMap = new Map(components.map((item) => [item.id, item]))
  const flowsForNode = new Map()
  for (const edge of view.edges || []) {
    for (const id of [edge.from, edge.to]) {
      const current = flowsForNode.get(id) || new Set()
      for (const flow of edge.flows || []) current.add(flow)
      flowsForNode.set(id, current)
    }
  }
  const statusClass = (status) => status === 'healthy' ? 'b-ok' : status === 'attention' ? 'b-pend' : status === 'critical' ? 'b-warn' : status === 'configured' ? 'b-info' : status === 'experimental' ? 'b-pend' : 'b-mute'
  const statusLabel = (status) => ({ healthy: '正常', attention: '注意', critical: '异常', configured: '已接线', experimental: '实验中', unknown: '未上报' }[status] || '未上报')
  const edgePath = (edge) => {
    if (edge.path) return String(edge.path)
    const from = componentMap.get(edge.from)
    const to = componentMap.get(edge.to)
    if (!from || !to) return ''
    const x1 = Number(from.x || 0) + Number(from.w || 220)
    const y1 = Number(from.y || 0) + 52
    const x2 = Number(to.x || 0)
    const y2 = Number(to.y || 0) + 52
    const bend = Math.max(70, Math.abs(x2 - x1) * .45)
    const c1 = x2 >= x1 ? x1 + bend : x1 + 110
    const c2 = x2 >= x1 ? x2 - bend : x2 - 110
    return `M ${x1} ${y1} C ${c1} ${y1}, ${c2} ${y2}, ${x2} ${y2}`
  }
  const layerMarkup = (view.layers || []).map((layer) => `<div class="arch-layer" style="left:24px;top:${Number(layer.y) || 0}px;width:${Math.max(320, Number(view.canvas?.width || 1900) - 48)}px;height:${Number(layer.height) || 220}px">
  <div class="arch-layer-title">${escapeHtml(layer.label)}</div><div class="arch-layer-desc">${escapeHtml(layer.description)}</div>
</div>`).join('')
  const edgeMarkup = (view.edges || []).map((edge) => {
    const path = edgePath(edge)
    if (!path) return ''
    return `<g class="arch-edge-group" data-arch-edge="${escapeHtml(edge.id)}" data-arch-from="${escapeHtml(edge.from)}" data-arch-to="${escapeHtml(edge.to)}" data-arch-flows="${escapeHtml((edge.flows || []).join(' '))}"><path class="arch-edge-halo" d="${path}"></path><path class="arch-edge" d="${path}"><title>${escapeHtml(`${edge.label} · ${edge.protocol}`)}</title></path></g>`
  }).join('')
  const nodeMarkup = components.map((item) => {
    const flows = [...(flowsForNode.get(item.id) || [])]
    const site = item.site || null
    return `<button type="button" class="arch-node${item.kind === 'site' ? ' arch-site' : ''}" data-arch-node="${escapeHtml(item.id)}" data-arch-flows="${escapeHtml(flows.join(' '))}" style="left:${Number(item.x) || 0}px;top:${Number(item.y) || 0}px;width:${Number(item.w) || 220}px;height:${Number(item.h) || 118}px" aria-label="查看 ${escapeHtml(item.label)} 详情">
  <span class="arch-node-top"><b data-arch-field="label">${escapeHtml(item.label)}</b><span data-arch-field="status" class="badge ${statusClass(item.status)}">${statusLabel(item.status)}</span></span>
  <span class="arch-tech mono">${escapeHtml(item.technicalName || item.id)}</span>
  <span data-arch-field="detail" class="arch-human">${escapeHtml(item.humanDescription || item.detail || '')}</span>
  ${site ? `<span class="arch-site-facts mono">Bot ${Number(site.connectedBots) || 0}/${Number(site.totalBots) || 0} · 租约 ${Number(site.leasedBots) || 0}/${Number(site.assignedBots) || 0}</span>` : ''}
</button>`
  }).join('')
  const summary = view.summary || {}
  const tenantManagement = view.tenantManagement || { stages: [], metrics: {} }
  const tenantMetrics = tenantManagement.metrics || {}
  const contractVersions = Array.isArray(tenantMetrics.contractVersions) ? tenantMetrics.contractVersions : []
  const refresh = { visibleMs: 30_000, hiddenMs: 120_000, passive: 'sse', changeDetectionMs: 5_000, ...(view.refresh || {}) }
  const drift = view.drift || { status: 'unknown', summary: {}, items: [] }
  const alerts = view.alerts || { current: [], recent: [] }
  const diff = view.diff || { hasChanges: false }
  const history = view.history || { entries: [], retained: 0, maxEntries: 0 }
  const inventory = view.inventory || {}
  return `<div id="architectureRoot">
<div class="arch-summary">
  <div class="arch-summary-head">
    <div><div class="sect-t">系统实时总览</div><div class="tiny" style="margin-top:5px">绿色只代表有实时证据；代码接线、实验能力和未上报状态分开显示。</div></div>
    <div class="arch-live-row"><span id="archLive" class="badge b-info">实时连接中</span><span id="archSchema" class="tiny mono">v${Number(view.schemaVersion) || 3}</span></div>
  </div>
  <div class="statbar arch-statbar">
    <div><div class="tiny">用户</div><div data-arch-summary="users" class="mono statnum">${Number(summary.users) || 0}</div></div>
    <div class="sep"><div class="tiny">活跃 Bot</div><div data-arch-summary="bots" class="mono statnum">${Number(summary.activeBots) || 0}</div></div>
    <div class="sep"><div class="tiny">有效租约</div><div data-arch-summary="leases" class="mono statnum">${Number(summary.activeLeases) || 0}</div></div>
    <div class="sep"><div class="tiny">上报站点</div><div data-arch-summary="sites" class="mono statnum">${Number(summary.sitesReporting) || 0}/${Number(summary.sitesExpected) || 0}</div></div>
    <div class="sep"><div class="tiny">运行 / 等待</div><div data-arch-summary="tasks" class="mono statnum">${Number(summary.activeTasks) || 0} / ${Number(summary.waitingTasks) || 0}</div></div>
    <div class="sep"><div class="tiny">待送达 / 恢复</div><div data-arch-summary="durable" class="mono statnum">${Number(summary.outboxPending) || 0} / ${Number(summary.orphanTotal) || 0}</div></div>
  </div>
  <div class="arch-refresh tiny">可见时 ${Math.round(refresh.visibleMs / 1000)} 秒轮询 · 后台 ${Math.round(refresh.hiddenMs / 1000)} 秒 · 状态变化最长 ${Math.round(refresh.changeDetectionMs / 1000)} 秒推送。<span data-arch-field="rationale">${escapeHtml(refresh.rationale || '')}</span></div>
</div>

<section class="arch-governance" aria-labelledby="archGovernanceTitle">
  <div class="arch-governance-head">
    <div><div class="sect-t" id="archGovernanceTitle">架构治理与漂移门</div><div class="tiny" style="margin-top:5px">把“文档里说有”与“代码、路由和实时服务确实存在”持续对账；变化只在 revision 改变时留历史。</div></div>
    <span id="archDriftBadge" class="badge ${statusClass(drift.status)}">${statusLabel(drift.status)}</span>
  </div>
  <div class="arch-governance-grid">
    <article class="arch-governance-card">
      <div class="arch-governance-title"><b>漂移检查</b><span id="archDriftCounts" class="tiny mono">异常 ${Number(drift.summary?.critical) || 0} · 注意 ${Number(drift.summary?.attention) || 0} · 信息 ${Number(drift.summary?.info) || 0}</span></div>
      <div id="archDriftList" class="arch-governance-list">${(drift.items || []).slice(0, 8).map((item) => `<div class="arch-governance-item"><span class="badge ${item.severity === 'critical' ? 'b-warn' : item.severity === 'attention' ? 'b-pend' : 'b-info'}">${escapeHtml(item.severity === 'critical' ? '异常' : item.severity === 'attention' ? '注意' : '说明')}</span><span><b>${escapeHtml(item.title)}</b><small>${escapeHtml(item.detail)}</small></span></div>`).join('') || '<div class="tiny">未发现架构漂移。</div>'}</div>
    </article>
    <article class="arch-governance-card">
      <div class="arch-governance-title"><b>主动告警</b><span id="archAlertCounts" class="tiny mono">当前 ${Number(alerts.current?.length) || 0}</span></div>
      <div id="archAlertList" class="arch-governance-list">${(alerts.current || []).slice(0, 6).map((item) => `<div class="arch-governance-item"><span class="badge ${item.severity === 'critical' ? 'b-warn' : 'b-pend'}">进行中</span><span><b>${escapeHtml(item.title)}</b><small>${escapeHtml(item.detail)}</small></span></div>`).join('') || '<div class="tiny">没有进行中的架构告警。</div>'}</div>
    </article>
    <article class="arch-governance-card">
      <div class="arch-governance-title"><b>与上一版本对比</b><span id="archDiffRevision" class="tiny mono">${escapeHtml(diff.fromRevision ? `${diff.fromRevision.slice(0, 8)} → ${String(diff.toRevision || '').slice(0, 8)}` : '基线')}</span></div>
      <div id="archDiffList" class="arch-governance-list"><div class="tiny">${diff.hasChanges ? '检测到架构变化，展开后可看组件、状态、协议、代码路径和漂移差异。' : '当前没有可展示的上一版本差异。'}</div></div>
    </article>
    <article class="arch-governance-card">
      <div class="arch-governance-title"><b>历史与登记范围</b><span id="archHistoryCounts" class="tiny mono">保留 ${Number(history.retained) || 0}/${Number(history.maxEntries) || 0}</span></div>
      <div id="archHistoryList" class="arch-history-list">${(history.entries || []).slice(0, 5).map((item) => `<div><span class="mono">${escapeHtml(String(item.revision || '').slice(0, 8))}</span><span>${escapeHtml(item.generatedAt ? new Date(item.generatedAt).toLocaleString('zh-CN', { hour12: false }) : '未知')}</span></div>`).join('') || '<div class="tiny">尚未形成历史基线。</div>'}</div>
      <div id="archInventory" class="tiny arch-inventory">组件 ${Number(inventory.components) || 0} · 连线 ${Number(inventory.edges) || 0} · 协议 ${Number(inventory.protocols) || 0} · 路由 ${Number(inventory.routes) || 0} · 关键代码 ${Number(inventory.codeWatch) || 0}</div>
    </article>
  </div>
</section>

<section class="arch-tenant-core" aria-labelledby="archTenantTitle">
  <div class="arch-tenant-head">
    <div><div class="sect-t" id="archTenantTitle">${escapeHtml(tenantManagement.title || '多租户管理核心')}</div><div class="tiny" style="margin-top:5px">${escapeHtml(tenantManagement.description || '')}</div></div>
    <button type="button" class="arch-flow-btn" data-arch-flow="multi-tenant">只看多租户链路</button>
  </div>
  <div class="arch-tenant-metrics">
    <div><span>Person / Bot 账号</span><b class="mono" data-arch-tenant="identity">${Number(tenantMetrics.people) || 0} / ${Number(tenantMetrics.botAccounts) || 0}</b></div>
    <div><span>活跃 / 未激活 Bot</span><b class="mono" data-arch-tenant="activity">${Number(tenantMetrics.activeBots) || 0} / ${Number(tenantMetrics.inactiveBots) || 0}</b></div>
    <div><span>订阅绑定 / 需重绑</span><b class="mono" data-arch-tenant="subscriptions">${Number(tenantMetrics.boundSubscriptions) || 0} / ${Number(tenantMetrics.subscriptionsNeedRebind) || 0}</b></div>
    <div><span>执行站点 / 有效租约</span><b class="mono" data-arch-tenant="placement">${Number(tenantMetrics.assignedSites) || 0} / ${Number(tenantMetrics.activeLeases) || 0}</b></div>
    <div><span>待补身份</span><b class="mono" data-arch-tenant="identity-pending">${Number(tenantMetrics.identityPending) || 0}</b></div>
    <div><span>行为契约版本</span><b class="mono" data-arch-tenant="contracts">${escapeHtml(contractVersions.join(' / ') || '等待上报')}</b></div>
  </div>
  <div class="arch-tenant-stages">${(tenantManagement.stages || []).map((stage) => `<article class="arch-tenant-stage">
    <b>${escapeHtml(stage.label)}</b><p>${escapeHtml(stage.description)}</p>
    <div class="arch-tenant-code mono">${(stage.codeFiles || []).map((file) => `<span>${escapeHtml(file)}</span>`).join('')}</div>
  </article>`).join('')}</div>
</section>

  <details id="grokCliPanel"><summary>执行站点 · Grok CLI 更新</summary>
    <p>dev198 <output id="cliInfo">等待执行站点上报</output></p>
    <p>Mini · 待站点接入</p>
    <input id="cliTarget" placeholder="目标版本，如 1.0.92" aria-label="目标版本">
    <button type="button" data-cli="check">检查更新</button>
    <button type="button" data-cli="install">升级到指定版本</button>
    <button type="button" data-cli="rollback">回滚上一版</button>
    <p id="cliFeedback" role="status"></p>
  </details>
  <div class="arch-workbench">
  <div class="arch-toolbar">
    <div class="arch-flow-tabs" id="archFlowTabs">${(view.flows || []).map((flow, index) => `<button type="button" class="arch-flow-btn${index === 0 ? ' on' : ''}" data-arch-flow="${escapeHtml(flow.id)}" title="${escapeHtml(flow.description)}">${escapeHtml(flow.label)}</button>`).join('')}</div>
    <div class="arch-tools" aria-label="架构画板控制">
      <span class="arch-relation-summary" id="archRelationSummary" aria-live="polite">点击卡片查看上下游</span>
      <button type="button" class="arch-tool" data-arch-action="zoom-out" aria-label="缩小">−</button>
      <button type="button" class="arch-tool arch-scale mono" data-arch-action="scale" aria-label="当前缩放比例">100%</button>
      <button type="button" class="arch-tool" data-arch-action="zoom-in" aria-label="放大">＋</button>
      <button type="button" class="arch-tool arch-tool-text" data-arch-action="fit">适配全局</button>
      <button type="button" class="arch-tool arch-tool-text" data-arch-action="reset">复位</button>
    </div>
  </div>
  <div class="arch-stage">
    <div class="arch-viewport" id="archViewport" tabindex="0" aria-label="可缩放和拖拽的系统架构画板">
      <div class="arch-world" id="archWorld" style="width:${Number(view.canvas?.width) || 1900}px;height:${Number(view.canvas?.height) || 1180}px">
        ${layerMarkup}
        <svg class="arch-lines" width="${Number(view.canvas?.width) || 1900}" height="${Number(view.canvas?.height) || 1180}" viewBox="0 0 ${Number(view.canvas?.width) || 1900} ${Number(view.canvas?.height) || 1180}" aria-hidden="true"><defs><marker id="archArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path class="arch-arrowhead" d="M 0 0 L 10 5 L 0 10 z"></path></marker></defs>${edgeMarkup}</svg>
        <div id="archNodes">${nodeMarkup}</div>
      </div>
      <div class="arch-board-hint">点击节点看上下游 · 滚轮缩放 · 空白处拖拽 · F 适配全局</div>
    </div>
    <aside class="arch-drawer" id="archDrawer" aria-live="polite" aria-hidden="true">
      <button type="button" class="arch-drawer-close" data-arch-action="close-detail" aria-label="关闭详情">×</button>
      <div id="archDrawerBody"></div>
    </aside>
  </div>
</div>

<div class="arch-reference">
  <section class="arch-reference-main">
    <div class="sect-t">白盒运作机制</div>
    <ol id="archMechanisms" class="arch-mechanisms tiny">${(view.mechanisms || []).map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ol>
  </section>
  <section class="arch-reference-side">
    <div class="sect-t">通讯协议</div>
    <div id="archProtocols" class="arch-protocols">${(view.protocols || []).map((item) => `<div class="arch-protocol"><b>${escapeHtml(item.label)}</b><span>${escapeHtml(item.description)}</span></div>`).join('')}</div>
  </section>
</div>
<div class="tiny mono arch-foot">数据时间 <span id="archUpdated">${escapeHtml(view.generatedAt || '')}</span> · 原因 <span id="archReason">${escapeHtml(view.reason || 'page-render')}</span> · revision <span id="archRevision">${escapeHtml(view.revision || '')}</span></div>
</div>
<style>
.arch-governance{padding:16px 0 20px;border-bottom:1px solid var(--line)}.arch-governance-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}.arch-governance-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:12px}.arch-governance-card{min-width:0;padding:13px 14px;border:1px solid var(--line);border-radius:10px;background:color-mix(in srgb,var(--surface) 94%,var(--bg))}.arch-governance-title{display:flex;align-items:center;justify-content:space-between;gap:12px}.arch-governance-title b{font-size:12.5px}.arch-governance-list{display:flex;flex-direction:column;gap:8px;margin-top:10px;max-height:210px;overflow:auto}.arch-governance-item{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:start;gap:8px;padding-top:8px;border-top:1px solid var(--line)}.arch-governance-item:first-child{padding-top:0;border-top:0}.arch-governance-item b{display:block;font-size:11.5px;line-height:1.45}.arch-governance-item small{display:block;margin-top:2px;color:var(--text-3);font-size:10.5px;line-height:1.55}.arch-history-list{display:flex;flex-direction:column;gap:5px;margin-top:10px}.arch-history-list>div{display:flex;justify-content:space-between;gap:12px;color:var(--text-3);font-size:10.5px}.arch-inventory{margin-top:10px;padding-top:8px;border-top:1px solid var(--line)}@media(max-width:1120px){.arch-governance-grid{grid-template-columns:1fr}}
.arch-tenant-core{margin-bottom:14px;padding:16px;border:1px solid color-mix(in srgb,var(--accent) 25%,var(--line));border-radius:12px;background:color-mix(in srgb,var(--accent) 3%,var(--surface))}.arch-tenant-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}.arch-tenant-metrics{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));margin-top:13px;border:1px solid var(--line);border-radius:9px;overflow:hidden;background:var(--surface)}.arch-tenant-metrics>div{min-width:0;padding:10px 12px;border-left:1px solid var(--line)}.arch-tenant-metrics>div:first-child{border-left:0}.arch-tenant-metrics span{display:block;color:var(--text-3);font-size:10.5px}.arch-tenant-metrics b{display:block;margin-top:4px;font-size:13px;overflow-wrap:anywhere}.arch-tenant-stages{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:10px}.arch-tenant-stage{padding:11px;border:1px solid var(--line);border-radius:9px;background:var(--surface)}.arch-tenant-stage>b{font-size:12.5px}.arch-tenant-stage p{margin:6px 0 0;color:var(--text-2);font-size:11px;line-height:1.55}.arch-tenant-code{display:flex;flex-direction:column;gap:3px;margin-top:8px;color:var(--text-3);font-size:9.5px;overflow-wrap:anywhere}@media(max-width:1120px){.arch-tenant-metrics{grid-template-columns:repeat(3,minmax(0,1fr))}.arch-tenant-metrics>div:nth-child(4){border-left:0}.arch-tenant-metrics>div:nth-child(n+4){border-top:1px solid var(--line)}.arch-tenant-stages{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:760px){.arch-tenant-head{align-items:flex-start;flex-direction:column}.arch-tenant-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.arch-tenant-metrics>div:nth-child(n+3){border-top:1px solid var(--line)}.arch-tenant-metrics>div:nth-child(odd){border-left:0}.arch-tenant-stages{grid-template-columns:1fr}}
.arch-summary{border-top:1px solid var(--line);border-bottom:1px solid var(--line);padding:15px 0 14px;margin-bottom:14px}.arch-summary-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px}.arch-live-row{display:flex;align-items:center;gap:8px}.statbar.arch-statbar{display:grid;overflow:hidden;margin-top:13px;grid-template-columns:repeat(6,minmax(0,1fr))}.statbar.arch-statbar>div{min-width:0}.arch-refresh{margin-top:10px;max-width:96ch}.arch-workbench{border:1px solid var(--line);border-radius:12px;background:var(--surface);overflow:hidden}.arch-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:48px;padding:7px 9px 7px 12px;border-bottom:1px solid var(--line);background:color-mix(in srgb,var(--surface) 94%,var(--bg))}.arch-flow-tabs{display:flex;gap:3px;overflow-x:auto;scrollbar-width:none}.arch-flow-tabs::-webkit-scrollbar{display:none}.arch-flow-btn,.arch-tool{border:1px solid transparent;background:transparent;color:var(--text-2);font:inherit;cursor:pointer;border-radius:7px;white-space:nowrap;transition:background .16s,color .16s,border-color .16s,transform .1s}.arch-flow-btn{padding:6px 9px;font-size:12.5px}.arch-flow-btn:hover,.arch-tool:hover{color:var(--text);background:var(--bg)}.arch-flow-btn.on{color:var(--text);background:var(--surface);border-color:var(--line-2);font-weight:650}.arch-tools{display:flex;align-items:center;gap:2px;flex:none}.arch-tool{min-width:30px;height:30px;padding:0 7px;font-size:15px}.arch-tool:active{transform:scale(.96)}.arch-tool-text{font-size:12px;padding:0 9px}.arch-scale{min-width:48px;font-size:11px}.arch-stage{position:relative}.arch-viewport{position:relative;height:650px;overflow:hidden;outline:none;cursor:grab;background-color:var(--bg);background-image:linear-gradient(var(--line) 1px,transparent 1px),linear-gradient(90deg,var(--line) 1px,transparent 1px),linear-gradient(color-mix(in srgb,var(--line) 38%,transparent) 1px,transparent 1px),linear-gradient(90deg,color-mix(in srgb,var(--line) 38%,transparent) 1px,transparent 1px);background-size:80px 80px,80px 80px,16px 16px,16px 16px}.arch-viewport:focus-visible{box-shadow:inset 0 0 0 2px var(--accent)}.arch-viewport.is-panning{cursor:grabbing}.arch-world{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform;user-select:none}.arch-layer{position:absolute;border:1px solid color-mix(in srgb,var(--line-2) 72%,transparent);border-radius:18px;background:color-mix(in srgb,var(--surface) 60%,transparent)}.arch-layer-title{position:absolute;left:18px;top:12px;font-size:13px;font-weight:700;letter-spacing:.02em;color:var(--text-2)}.arch-layer-desc{position:absolute;left:18px;top:34px;font-size:11.5px;color:var(--text-3)}.arch-lines{position:absolute;inset:0;overflow:visible;pointer-events:none}.arch-arrowhead{fill:var(--text-3)}.arch-edge{fill:none;stroke:color-mix(in srgb,var(--text-3) 46%,transparent);stroke-width:2;marker-end:url(#archArrow);vector-effect:non-scaling-stroke;transition:opacity .2s,stroke .2s,stroke-width .2s}.arch-edge.is-active{stroke:var(--accent);stroke-width:2.6}.arch-edge.is-dim{opacity:.09}.arch-node{position:absolute;display:flex;flex-direction:column;align-items:stretch;min-height:104px;padding:12px;text-align:left;color:var(--text);font-family:inherit;border:1px solid var(--line-2);border-radius:11px;background:color-mix(in srgb,var(--surface) 96%,var(--bg));box-shadow:0 4px 14px rgba(20,20,20,.045);cursor:pointer;transition:border-color .18s,box-shadow .18s,opacity .18s,transform .18s}.arch-node:hover{border-color:color-mix(in srgb,var(--accent) 44%,var(--line-2));box-shadow:0 8px 24px rgba(20,20,20,.085);transform:translateY(-2px)}.arch-node:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.arch-node.is-selected{border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 13%,transparent)}.arch-node.is-active{border-color:color-mix(in srgb,var(--accent) 50%,var(--line-2))}.arch-node.is-dim{opacity:.2}.arch-site{border-style:dashed}.arch-node-top{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}.arch-node-top b{font-size:13.5px;line-height:1.35}.arch-node .badge{font-size:10.5px;padding:1px 7px}.arch-tech{display:block;margin-top:6px;color:var(--text-3);font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.arch-human{display:-webkit-box;margin-top:7px;color:var(--text-2);font-size:11.5px;line-height:1.5;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.arch-site-facts{margin-top:auto;padding-top:8px;color:var(--text-3);font-size:10.5px}.arch-board-hint{position:absolute;left:12px;bottom:11px;padding:5px 8px;border:1px solid var(--line);border-radius:7px;background:color-mix(in srgb,var(--surface) 88%,transparent);color:var(--text-3);font-size:10.5px;pointer-events:none;backdrop-filter:blur(8px)}.arch-drawer{position:absolute;top:12px;right:12px;width:min(360px,calc(100% - 24px));max-height:calc(100% - 24px);overflow:auto;padding:18px;border:1px solid var(--line-2);border-radius:12px;background:color-mix(in srgb,var(--surface) 96%,transparent);box-shadow:0 18px 48px rgba(20,20,20,.16);backdrop-filter:blur(18px);transform:translateX(calc(100% + 28px));opacity:0;pointer-events:none;transition:transform .24s cubic-bezier(.16,1,.3,1),opacity .18s;z-index:5}.arch-drawer.on{transform:none;opacity:1;pointer-events:auto}.arch-drawer-close{position:absolute;right:10px;top:8px;border:0;background:transparent;color:var(--text-2);font-size:22px;cursor:pointer}.arch-detail-title{padding-right:28px;font-size:17px;font-weight:700;letter-spacing:-.015em}.arch-detail-tech{margin-top:4px;color:var(--text-3);font-size:11px}.arch-detail-human{margin:14px 0 0;line-height:1.75}.arch-detail-grid{display:grid;grid-template-columns:92px minmax(0,1fr);gap:9px 12px;margin-top:16px;padding-top:15px;border-top:1px solid var(--line)}.arch-detail-grid dt{color:var(--text-3);font-size:11.5px}.arch-detail-grid dd{margin:0;color:var(--text-2);font-size:11.5px;overflow-wrap:anywhere}.arch-code-list{display:flex;flex-direction:column;gap:4px}.arch-reference{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(280px,.8fr);gap:28px;padding:20px 0;border-bottom:1px solid var(--line)}.arch-mechanisms{margin:10px 0 0;padding-left:20px;line-height:1.9}.arch-protocols{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 18px}.arch-protocol{padding:9px 0;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:2px}.arch-protocol b{font-size:11.5px}.arch-protocol span{color:var(--text-3);font-size:10.5px;line-height:1.5}.arch-foot{padding:11px 0;color:var(--text-3);overflow-wrap:anywhere}@media(max-width:1120px){.statbar.arch-statbar{grid-template-columns:repeat(3,minmax(0,1fr))}.statbar.arch-statbar>div:nth-child(n+4){border-top:1px solid var(--line)}.statbar.arch-statbar .sep:nth-child(4){border-left:0;padding-left:18px}.arch-reference{grid-template-columns:1fr}.arch-viewport{height:600px}}@media(max-width:760px){.arch-toolbar{align-items:flex-start;flex-direction:column}.arch-tools{width:100%;justify-content:flex-end}.arch-viewport{height:540px}.statbar.arch-statbar{grid-template-columns:repeat(2,minmax(0,1fr))}.statbar.arch-statbar>div:nth-child(n+3){border-top:1px solid var(--line)}.statbar.arch-statbar>div:nth-child(odd){border-left:0}.arch-protocols{grid-template-columns:1fr}.arch-board-hint{display:none}}
.arch-relation-summary{display:inline-flex;align-items:center;min-height:28px;padding:0 9px;margin-right:4px;border:1px solid var(--line);border-radius:7px;background:color-mix(in srgb,var(--surface) 90%,var(--bg));color:var(--text-3);font-size:10.5px;white-space:nowrap}
.arch-node{min-height:0;overflow:hidden}
.arch-edge-group{opacity:1;transition:opacity .2s}
.arch-edge-halo{fill:none;stroke:color-mix(in srgb,var(--surface) 92%,transparent);stroke-width:7;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke;transition:opacity .2s,stroke-width .2s}
.arch-edge{stroke-linecap:round;stroke-linejoin:round}
.arch-arrowhead{fill:context-stroke}
.arch-edge-group.is-dim{opacity:.07}
.arch-edge-group.is-active .arch-edge{stroke:var(--accent);stroke-width:2.6}
.arch-edge-group.is-incoming .arch-edge{stroke:#2f6fed;stroke-width:3.2}
.arch-edge-group.is-outgoing .arch-edge{stroke:#7c5ce7;stroke-width:3.2}
.arch-edge-group.is-incoming .arch-edge-halo,.arch-edge-group.is-outgoing .arch-edge-halo{stroke-width:9}
.arch-node.is-upstream{opacity:1;border-color:#2f6fed;box-shadow:0 0 0 2px color-mix(in srgb,#2f6fed 12%,transparent)}
.arch-node.is-downstream{opacity:1;border-color:#7c5ce7;box-shadow:0 0 0 2px color-mix(in srgb,#7c5ce7 12%,transparent)}
.arch-node.is-selected{opacity:1;border-color:var(--accent);box-shadow:0 0 0 4px color-mix(in srgb,var(--accent) 16%,transparent),0 12px 32px rgba(20,20,20,.12);z-index:3}
.arch-node.is-dim{opacity:.14}
.arch-detail-relations{margin-top:16px;padding:14px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.arch-detail-relation-title{margin-bottom:10px;font-size:12px;font-weight:700;color:var(--text-2)}
.arch-detail-relation-row{display:grid;grid-template-columns:64px minmax(0,1fr);align-items:start;gap:8px;margin-top:8px}
.arch-detail-relation-row>span{padding-top:5px;color:var(--text-3);font-size:10.5px}
.arch-detail-relation-row>div{display:flex;flex-wrap:wrap;gap:5px}
.arch-relation-chip{border:1px solid var(--line-2);border-radius:6px;padding:4px 7px;background:var(--surface);color:var(--text-2);font:inherit;font-size:10.5px;line-height:1.35;cursor:pointer;transition:border-color .16s,background .16s,color .16s}
.arch-relation-chip:hover{color:var(--text);background:var(--bg)}
.arch-relation-chip.incoming{border-color:color-mix(in srgb,#2f6fed 38%,var(--line-2));background:color-mix(in srgb,#2f6fed 5%,var(--surface))}
.arch-relation-chip.outgoing{border-color:color-mix(in srgb,#7c5ce7 38%,var(--line-2));background:color-mix(in srgb,#7c5ce7 5%,var(--surface))}
.arch-relation-empty{color:var(--text-3);font-size:10.5px;padding:5px 0}
.arch-detail-relations+.arch-detail-grid{margin-top:0;padding-top:15px;border-top:0}
@media(max-width:900px){.arch-relation-summary{display:none}}
</style>`
}

export function adminPage(data) {
  const users = data.users || []
  const skills = data.skills || []
  const orgs = data.orgs || []
  const issueTrackerUrl = String(data.issueTrackerUrl || '').trim()
  // Phase C：person 视角。绑定状态真源在 persons[pid].subs（孤账号回退 user 级）；
  // 同一人的多个 Bot 在表里聚簇排到一起并标「归属」。
  const personById = new Map((data.persons || []).map((p) => [p.personId, p]))
  const personMembers = new Map()
  for (const u of users) {
    if (!u.personId) continue
    personMembers.set(u.personId, (personMembers.get(u.personId) || 0) + 1)
  }
  const subOf = (u, id) => {
    const p = u.personId ? personById.get(u.personId) : null
    return p?.subs && id in p.subs ? p.subs[id] : u[id]
  }
  const online = users.filter((u) => u.active && u.appId).length
  // 谁还没补授权：授权当时记下的 addons 指纹 ≠ 当前要求的那一版。
  // 存量记录没有 addonsRev（v1.11.0 前开通的）→ 一律算待补，正是要找的那批人。
  const curRev = data.addonsRev || ''
  const needUpgrade = (u) => Boolean(curRev && u.appId && u.addonsRev !== curRev)
  const staleCount = users.filter(needUpgrade).length
  const pendingSkills = skills.filter((s) => (s.status || 'active') === 'pending').length
  const totalUsage = users.reduce((n, u) => n + (u.usageCount || 0), 0)
  const orphanView = data.orphanRecovery || { report: { summary: {}, orphans: [], sqliteOps: {} }, pending: [], audit: [] }
  const orphanReport = orphanView.report || { summary: {}, orphans: [], sqliteOps: {} }
  const runtimeMetrics = data.runtimeMetrics || { sites: {}, summary: {}, latest: null, peaks: {}, capacity: { level: 'unknown', label: '等待数据', reasons: ['执行站点尚未上报性能数据'], nextBatchBots: 0, perUserBotGuide: 1 }, windowHours: 24, stale: true }
  const architecture = data.architecture || { sites: {}, components: [], summary: {}, refresh: {}, mechanisms: [], revision: '', generatedAt: '', reason: 'waiting' }
  const recoveryUserByAppRef = new Map(users.filter((user) => user.appId).map((user) => [
    createHash('sha256').update(String(user.appId)).digest('hex').slice(0, 12),
    user,
  ]))
  const orphanKindLabel = { compute: '执行任务', follow_up: '后续指令', rpc: 'Runner 调用' }
  const orphanStatusLabel = {
    running: '执行中断',
    orphaned: '状态未收口',
    applied: '已应用，未收口',
    acked: '已接单，结果未知',
  }
  const probeStateLabel = { orphaned: '仍待恢复', completed: '已完成', running: '仍在执行', missing: '未找到' }
  const recoveryTime = (value) => {
    const date = new Date(value || '')
    if (Number.isNaN(date.getTime())) return '时间未知'
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(date).replaceAll('/', '-')
  }
  const orphanRows = (orphanReport.orphans || []).map((item) => {
    const linkedUser = recoveryUserByAppRef.get(item.appRef)
    const userName = linkedUser && nameIsReal(linkedUser)
      ? (linkedUser.realName || linkedUser.name)
      : (item.userName || linkedUser?.name || '未知用户')
    const botName = linkedUser?.botName || item.botName || '未知 Bot'
    return `<tr>
<td style="min-width:320px;max-width:460px"><b>${escapeHtml(item.taskSummary || '无法获取原任务描述')}</b><div class="tiny" style="margin-top:5px;line-height:1.6">${escapeHtml(orphanKindLabel[item.kind] || item.kind || '执行任务')} · ${escapeHtml(item.engine || 'unknown')} · 站点 ${escapeHtml(item.site || 'legacy')} · 发起于 ${escapeHtml(recoveryTime(item.taskAt || item.detectedAt))}<br><span class="mono">恢复 ID ${escapeHtml(item.orphanId)}</span></div></td>
<td style="min-width:150px"><b>${escapeHtml(userName)}</b><div class="tiny" style="margin-top:4px">${escapeHtml(botName)}</div></td>
<td>${escapeHtml(orphanStatusLabel[item.status] || item.status || '状态未收口')}</td>
<td>${item.live === true
      ? '<span class="badge b-info">运行中·勿重跑</span>'
      : item.replayAvailable
        ? `<span class="badge b-ok">可确认重跑</span>${item.live === null ? '<div class="tiny" style="margin-top:3px">存活未知</div>' : ''}`
        : '<span class="badge b-mute">仅处置</span>'}</td>
<td>${item.probe?.state ? `<span class="badge b-info">${escapeHtml(probeStateLabel[item.probe.state] || item.probe.state)}</span>` : '<span class="tiny">未探测</span>'}</td>
<td style="white-space:nowrap"><button class="btn ghost sm" onclick="orphanOp('${escapeHtml(item.orphanId)}','probe')">探测</button> ${item.replayAvailable && item.live !== true ? `<button class="btn sm" onclick="orphanOp('${escapeHtml(item.orphanId)}','rerun')">确认重跑</button>` : ''} <button class="btn ghost sm" onclick="orphanOp('${escapeHtml(item.orphanId)}','complete')">标完成</button> <button class="btn danger sm" onclick="orphanOp('${escapeHtml(item.orphanId)}','cancel')">取消</button></td>
</tr>`
  }).join('')
  const sqliteOps = orphanReport.sqliteOps || {}

  // v1.23.0 · 同一人合并显示：姓名列一组只渲染一次（rowspan），组内每个 Bot
  // 从 appId 列起各占一行——分组依据与用户后台助手切换器同源（personId，
  // 成员 ≥2 才合并）；无 person / 独占 Bot 照旧单行。
  const sorted = [...users].sort((a, b) =>
    (a.personId || `~${a.uid}`).localeCompare(b.personId || `~${b.uid}`) ||
    a.uid.localeCompare(b.uid),
  )
  const groups = []
  for (const u of sorted) {
    const key = u.personId && (personMembers.get(u.personId) || 0) > 1 ? `p:${u.personId}` : `u:${u.uid}`
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.members.push(u)
    else groups.push({ key, members: [u] })
  }
  /** 姓名格：组首行专用；合并组显示人名 + 成员数，uid 下沉到各行 appId 格。 */
  const nameCell = (g) => {
    const n = g.members.length
    const rep = g.members.find(nameIsReal) || g.members[0]
    const person = rep.personId ? personById.get(rep.personId) : null
    const shown = (n > 1 && person?.name) || rep.name || rep.uid
    return `<td${n > 1 ? ` rowspan="${n}" style="vertical-align:top"` : ''}><b${!nameIsReal(rep) ? ' title="这还是机器人的名字，不是本人姓名。执行面的目录机器人通常十几分钟内自动换成飞书姓名；一直不变就是通讯录权限没开。"' : ''}>${escapeHtml(shown)}</b>${
      // 显示名还停在 Bot 名时打个记号：否则管理员会以为这就是用户的名字，
      // 而实际上它还在等目录回填（真机实测约 16 分钟）
      !nameIsReal(rep) ? '<span class="tiny" style="color:var(--text-3)"> · 待识别</span>' : ''
    }${
      // 合并组：标成员数（订阅在人不在 Bot）；单行：老样式显示 uid
      n > 1
        ? `<div class="tiny" style="color:var(--text-3)">${n} 个助手 · 订阅共享</div>`
        : rep.name && rep.name !== rep.uid
          ? `<div class="tiny mono">${escapeHtml(rep.uid)}</div>`
          : ''
    }</td>`
  }
  /** 单个 Bot 的其余列（appId 起）。合并组里 uid 显示在 appId 下方。 */
  const botCells = (u, grouped) => {
      const active = u.active && u.appId
      const uidj = escapeHtml(u.uid)
      return `<td class="mono" style="font-size:11px">${u.appId ? escapeHtml(u.appId) : '<span class="tiny">未关联</span>'}${grouped ? `<div class="tiny mono" style="color:var(--text-3)">${uidj}</div>` : ''}</td>
<td><select onchange="op('${uidj}','engine',this.value)">
  ${Object.keys(PROVIDERS)
    .map((id) => `<option value="${id}"${sanitizeEngine(u.engine) === id ? ' selected' : ''}>${id}</option>`)
    .join('\n  ')}
</select></td>
<td id="orgc_${uidj}">${
        u.org
          ? // 中文部门名无法当 skills 层名（层名限小写 ASCII），所以 org 存 slug、
            // orgLabel 存飞书原名；这里显示原名，鼠标悬停看 slug。
            `<span class="badge b-info" title="${escapeHtml(u.org)}">${escapeHtml(u.orgLabel || u.org)}</span> <button class="btn danger sm" onclick="editOrg('${uidj}','${escapeHtml(u.org)}')" title="修改">改</button>`
          : `${
              // 有 applyUrl 就把它做成可点的 —— 之前只塞在 title 里，管理员看到
              // 「待认领」只剩「手填」一条路，而真正的修法（开通讯录权限，之后
              // 姓名和部门都会自动补上）反而藏着点不到。
              u.permHint?.applyUrl
                ? `<a class="badge b-pend" href="${escapeHtml(u.permHint.applyUrl)}" target="_blank" rel="noopener" style="text-decoration:none" title="通讯录权限没开，所以读不到真实姓名与部门。点开去开通，之后会自动补齐">待认领 · 去开权限</a>`
                : `<span class="badge b-pend" title="扫码时未读到部门">待认领</span>`
            } <button class="btn ghost sm" onclick="editOrg('${uidj}','')">手填</button>`
      }</td>
<td><select onchange="op('${uidj}','role',this.value,'role')" title="负责人可发布并审批本部门的公司部门层">
  <option value="member"${(u.role || 'member') === 'member' ? ' selected' : ''}>成员</option>
  <option value="leader"${u.role === 'leader' ? ' selected' : ''}>部门负责人</option>
  <option value="admin"${u.role === 'admin' ? ' selected' : ''}>管理员</option>
</select></td>
<td>${Object.keys(PROVIDERS)
        .map((id) => `<span title="${escapeHtml(PROVIDERS[id].label)}">${bindDot(subOf(u, id))}</span>`)
        .join(' ')}</td>
<td class="mono col-md-hide" style="font-size:12px">${u.usageCount || 0}${u.lastActiveAt ? `<div class="tiny">${escapeHtml(u.lastActiveAt.slice(5, 16).replace('T', ' '))}</div>` : ''}</td>
<td>${active ? '<span class="badge b-ok">在线</span>' : '<span class="badge b-mute">停用</span>'}${
        needUpgrade(u)
          ? '<div style="margin-top:3px"><span class="badge b-pend" title="平台新增了权限或事件订阅，该用户尚未重扫确认">待补授权</span></div>'
          : ''
      }</td>
<td>${u.appId ? (active
        ? `<button class="btn danger sm" onclick="op('${uidj}','deactivate')">停用</button>`
        : `<button class="btn ghost sm" onclick="op('${uidj}','activate')">激活</button>`) : ''}
  <button class="btn ghost sm" onclick="memView('${uidj}')" title="查看该用户记忆概览与隐私卡口拦截清单">记忆</button><button class="btn ghost sm" onclick="ctxView('${uidj}')" title="这个助手到底被喂了什么：引擎版本 / 各配置文件字符数 / 托管块在不在 / skills 三层实际有什么 / 记忆通道通不通">上下文</button>${
        u.appId
          ? `
  <button class="btn ${needUpgrade(u) ? '' : 'ghost '}sm" onclick="upgOpen('${escapeHtml(u.appId)}','${escapeHtml(u.name || u.uid)}')" title="${
              needUpgrade(u)
                ? '该用户尚未确认最新的权限/事件订阅。机器人已在自动推卡片提醒，这里是手动兜底'
                : '已是最新版权限。这里可以再发一次授权二维码'
            }">补授权</button>`
          : ''
      }</td>`
  }
  const rows = groups
    .map((g) =>
      g.members
        .map((u, i) => `<tr>${i === 0 ? nameCell(g) : ''}${botCells(u, g.members.length > 1)}</tr>`)
        .join(''),
    )
    .join('')

  const unlinked = (data.unlinkedBots || [])
    .map(
      (b) => `<div class="row">
<div><span class="mono" style="font-size:11.5px">${escapeHtml(b.appId)}</span>
<div class="tiny">${escapeHtml((b.openId || '').slice(0, 22))}…</div></div>
<div style="display:flex;gap:6px">
<input id="uid_${escapeHtml(b.appId)}" placeholder="分配 uid" style="width:110px;padding:5px 8px;font-size:12.5px">
<button class="btn sm" onclick="linkBot('${escapeHtml(b.appId)}')">关联</button>
</div></div>`,
    )
    .join('')

  // multica skill-list 模式：搜索 + 多维筛选 + 分页（组件 skillsTable）
  const layerKind = (l) => (l === 'platform' ? 'platform' : l.startsWith('org:') ? 'org' : 'user')
  /**
   * 归属：管理员自己装的 vs 用户自建。**优先认 createdBy**（v1.10.0 起写入）；
   * 存量记录没有该字段，只能按层兜底推断——user: 层必定是用户自己装的，其余
   * 归到管理员。⚠️ 兜底会把「存量的、部门负责人发布的 org 层」错算成管理员，
   * 这是无法从历史数据里还原的信息，不硬编成"已知"。新装的一律准确。
   */
  const ownerKind = (s) =>
    s.createdBy ? (s.createdBy === 'admin' ? 'admin' : 'user') : s.layer.startsWith('user:') ? 'user' : 'admin'
  const ownerWho = (s) =>
    s.createdBy && s.createdBy !== 'admin'
      ? s.createdBy
      : s.layer.startsWith('user:')
        ? s.layer.slice(5)
        : ''
  const statusKind = (s) =>
    (s.status || 'active') === 'pending'
      ? 'pending'
      : s.installedSha === s.sha256
        ? 'live'
        : 'syncing'
  const adminTable = skillsTable({
    id: 'skAdmin',
    headers: [
      '<span class="lbl-full">名称 / 功能简介</span><span class="lbl-sm">名称</span>',
      { label: '归属', hide: 'sm' },
      '层',
      { label: '来源', hide: 'sm' },
      { label: '大小', hide: 'md' },
      { label: '状态', hide: 'sm' },
      '',
    ],
    dims: [
      {
        key: 'own',
        label: '归属',
        keepEmpty: true, // 二元维度常驻：0 个也要让人看见有这个筛选
        options: [
          { v: 'admin', label: '我创建的' },
          { v: 'user', label: '用户创建的' },
        ],
      },
      {
        key: 'layer',
        label: '层级',
        options: [
          { v: 'platform', label: '系统全局' },
          { v: 'org', label: '公司部门' },
          { v: 'user', label: '个人' },
        ],
      },
      {
        key: 'origin',
        label: '来源',
        options: [
          { v: 'ClaudeSkills', label: 'ClaudeSkills' },
          { v: 'Skills.sh', label: 'Skills.sh' },
          { v: 'GitHub', label: 'GitHub' },
          { v: '直链', label: '直链' },
          { v: '本地文件', label: '本地文件' },
          { v: '手写', label: '手写' },
          { v: '复制', label: '复制' },
        ],
      },
      {
        key: 'status',
        label: '状态',
        options: [
          { v: 'live', label: '使用中' },
          { v: 'syncing', label: '同步中' },
          { v: 'pending', label: '待批准' },
        ],
      },
    ],
    emptyHtml:
      '<div style="text-align:center;padding:28px 0"><div class="muted">还没有 skill</div><div class="tiny" style="margin-top:4px">点右上「添加 Skill」：搜市场 / 贴链接 / 自己写 / 传本地文件</div></div>',
    rows: skills.map((s) => {
      const keyj = escapeHtml(s.key)
      const isPending = (s.status || 'active') === 'pending'
      const summary = skillSummary(s)
      const who = ownerWho(s)
      return {
        data: {
          own: ownerKind(s),
          layer: layerKind(s.layer),
          origin: originLabel(s.origin),
          status: statusKind(s),
        },
        search: `${s.name} ${summary} ${who}`,
        cells: [
          `<td style="white-space:normal;max-width:300px"><b>${escapeHtml(s.name)}</b>
<div class="tiny skdesc" id="sd_${keyj.replace(/[^A-Za-z0-9_-]/g, '_')}" data-raw="${escapeHtml(s.summaryZh || '')}">${escapeHtml(summary)}</div></td>`,
          `<td class="col-sm-hide">${
            ownerKind(s) === 'admin'
              ? '<span class="badge b-mute">我创建的</span>'
              : `<span class="badge b-info" title="由用户 ${escapeHtml(who)} 自行添加">${escapeHtml(who || '用户')}</span>`
          }</td>`,
          `<td>${layerBadgeHtml(s.layer)}</td>`,
          `<td class="muted col-sm-hide" style="font-size:12.5px">${originLabel(s.origin)}</td>`,
          `<td class="mono col-md-hide" style="font-size:12px">${(s.size / 1024).toFixed(1)}KB</td>`,
          `<td class="col-sm-hide">${skillStatus(s)}</td>`,
          `<td><div style="display:flex;gap:6px;align-items:center">
  ${isPending ? `<button class="btn sm" onclick="approveSkill('${keyj}')">批准</button>` : ''}
  <button class="btn ghost sm" onclick="svOpen('${keyj}','${escapeHtml(s.name)}')" title="查看正文">查看</button>
  <button class="btn ghost sm" onclick="editSummary('${keyj}')" title="编辑简介">简介</button>
  <button class="btn danger sm" onclick="rmSkill('${keyj}')" title="移除">${I.x}</button>
</div></td>`,
        ],
      }
    }),
  })

  const orgRows = orgs
    .map(
      // 展示飞书部门原名，底下小字给 slug —— 装 L1 skills 时要填的是 slug
      (o) => `<div class="row">
<div><b>${escapeHtml(o.label || o.name)}</b>${o.label ? `<div class="tiny mono">${escapeHtml(o.name)}</div>` : ''}</div>
<div class="tiny mono">${o.members} 成员 · ${o.skills} skills</div></div>`,
    )
    .join('')

  const body = `
${shellTop(I.mark(22), 'H 平台 · 控制台', `<button class="btn sm" onclick="ivOpen()">${I.plus} 开通用户</button>`)}
<div class="cols">
${shellRail(
    [
      { id: 'overview', label: '总览', icon: I.grid },
      { id: 'recovery', label: '恢复', icon: I.shield, n: orphanReport.summary?.total || 0, dot: (orphanReport.summary?.total || 0) > 0 || sqliteOps.alert },
      { id: 'architecture', label: '系统架构', icon: I.grid },
      { id: 'runtime', label: '站点性能', icon: I.chart, dot: runtimeMetrics.stale || runtimeMetrics.capacity?.level === 'critical' },
      { id: 'users', label: '用户', icon: I.users, n: users.length },
      { id: 'skills', label: 'Skills', icon: I.box, n: skills.length, dot: pendingSkills > 0 },
      { id: 'orgs', label: '部门', icon: I.org, n: orgs.length },
    ],
    `${issueTrackerUrl ? `<a class="navi" href="${escapeHtml(issueTrackerUrl)}" target="_blank" rel="noopener noreferrer"><span class="ico">${I.grid}</span><span class="lb">需求与缺陷闭环</span></a>` : ''}
<a class="navi" href="/admin/company-ontology"><span class="ico">${I.chart}</span><span class="lb">公司 AI Ontology</span></a>
<a class="navi" href="${FEISHU_DEV_DOCS_URL}" target="_blank" rel="noopener noreferrer"><span class="ico">${I.search}</span><span class="lb">飞书开发文档</span></a>
<button class="navi" onclick="location.reload()"><span class="ico">${I.refresh}</span><span class="lb">刷新数据</span></button>
<a class="navi" href="/admin/logout"><span class="ico">${I.out}</span><span class="lb">退出登录</span></a>`,
  )}
<div class="panes">

${shellPane('overview', {
    title: '总览',
    desc: '平台整体状态。用户设置改动约 20 秒下发，skills 约 1 分钟同步到执行面。',
    body: `<div class="statbar">
  ${[
    ['用户', users.length],
    ['在线', online],
    ['Skills', pendingSkills ? `${skills.length} <span class="badge b-pend" style="vertical-align:2px">${pendingSkills} 待批</span>` : skills.length],
    ['累计用量', totalUsage],
  ]
    .map(
      ([label, v], i) => `<div${i ? ' class="sep"' : ''}>
  <div class="tiny" style="letter-spacing:.05em">${label}</div>
  <div class="mono statnum">${v}</div></div>`,
    )
    .join('')}
</div>
${(data.unlinkedBots || []).length ? `<div class="card">
  <div class="sect-t">${I.bot()} 待关联 Bot（${data.unlinkedBots.length}）</div>
  <p class="tiny sect-d">这些 Bot 已扫码注册但还没有账号。分配一个 uid 即可激活。</p>
  ${unlinked}
</div>` : `<div class="card"><div class="sect-t">${I.bot()} 待关联 Bot</div>
  <p class="tiny sect-d" style="margin:0">没有待关联的 Bot——扫码开通的用户会自动成号并出现在「用户」里。</p></div>`}
${(() => {
    // v1.51.0 · Owner Bot 引擎面板：owner 的 grok 出口绑定（与租户后台的
    // 「自定义接口地址」同一套语义，落点是独立的 owner 存储）。未绑定 =
    // 本机 SuperGrok 订阅（device OAuth），绑定后改走所填网关 + 所选模型；
    // 解绑即回退，无第二条回退路径要维护。
    const oe = data.ownerEndpoint || {}
    const bound = Boolean(oe.bound)
    const models = (oe.models || []).map((m) => m.id || m).filter(Boolean)
    const chosen = oe.model || ''
    const cw = Number(oe.contextWindow) || 0
    const state = bound
      ? `<div class="tiny" style="margin-top:6px">已绑定 <span class="mono">${escapeHtml(oe.baseUrl || '')}</span> · 读到 ${models.length} 个模型${chosen ? ' · 当前用 <span class="mono">' + escapeHtml(chosen) + '</span>' : ' · <span class="warn">还没选模型，owner Bot 的 grok 任务会报错</span>'}</div>`
      : '<div class="tiny" style="margin-top:6px">未绑定 —— owner Bot 正在用本机 SuperGrok 订阅（device OAuth）。</div>'
    const modelPicker = bound && models.length
      ? `<div style="margin-top:10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="tiny">模型</span>
      <select onchange="oepSetModel(this.value)">
        <option value=""${chosen ? '' : ' selected'}>请选择（必选）</option>
        ${models.map((id) => `<option value="${escapeHtml(id)}"${chosen === id ? ' selected' : ''}>${escapeHtml(id)}</option>`).join('')}
      </select>
      <button class="btn ghost sm" onclick="oepRefresh()">刷新列表</button>
      <span class="tiny" id="oepmMsg">${chosen ? (oe.modelsAt ? '列表读取于 ' + escapeHtml(String(oe.modelsAt).slice(0, 10)) + ' · 接口新上的模型要点刷新才出现' : '') : '自定义接口没有默认模型，选一个 owner Bot 才能跑'}</span></div>
    <div style="margin-top:8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="tiny">上下文窗口</span>
      <input id="oepcw2" class="in" type="text" inputmode="numeric" style="width:130px" placeholder="留空=256000" value="${cw ? String(cw) : ''}">
      <button class="btn ghost sm" onclick="oepSetCw()">保存</button>
      <span class="tiny" id="oepcwMsg">${cw ? '当前按 ' + cw + ' token 算自动压缩' : '未设置，按引擎兜底 256000 算'}</span></div>`
      : ''
    return `<div class="card">
  <div class="sect-t">${I.bolt} Owner Bot 引擎</div>
  <p class="tiny sect-d">你自己的 Bot（owner）的 grok 出口。绑定后 owner 任务改走该网关与所选模型（下一条消息生效）；解绑即回到本机 SuperGrok 订阅。key 加密进 vault，不落执行机磁盘。</p>
  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
    <b>自定义接口地址</b>
    ${bound ? '<span class="badge b-ok">已绑定</span>' : '<span class="badge b-mute">未绑定</span>'}
    <button class="btn sm" onclick="oepOpen()">${bound ? '换一个' : '绑定'}</button>
    ${bound ? '<button class="btn ghost sm" onclick="oepClear()">解绑</button>' : ''}
  </div>
  ${state}
  ${modelPicker}
  <div id="oepbox" style="display:none;margin-top:8px;width:100%;max-width:520px">
    <div class="tiny" style="margin-bottom:6px">接口地址（必须 https，形如 <span class="mono">https://api.example.com/v1</span>，平台会请求它的 <span class="mono">/models</span> 验证并读模型列表）</div>
    <input id="oepurl" class="in" style="width:100%" placeholder="https://api.example.com/v1" value="${escapeHtml(oe.baseUrl || '')}">
    <div class="tiny" style="margin:8px 0 6px">API key（加密保存，不会回显）</div>
    <input id="oepkey" class="in" type="password" style="width:100%" placeholder="粘贴 key" autocomplete="off">
    <div class="tiny" style="margin:8px 0 6px">上下文窗口（可选，token 数）。例：grok-4.5 填 <span class="mono">500000</span>。</div>
    <input id="oepcw" class="in" type="text" inputmode="numeric" style="width:100%" placeholder="留空 = 用引擎默认 256000" value="${cw ? String(cw) : ''}">
    <div style="margin-top:8px;display:flex;align-items:center;gap:8px">
      <button class="btn sm" onclick="oepSubmit()">验证并保存</button>
      <button class="btn ghost sm" onclick="oepOpen()">取消</button>
      <span class="tiny" id="oepmsg"></span>
    </div>
  </div>
</div>`
  })()}`,
  })}

${shellPane('recovery', {
    title: `恢复与持久化（${orphanReport.summary?.total || 0}）`,
    desc: '显示用户、Bot 与脱敏任务摘要，完整正文和会话标识仍只保留在执行面。探测不执行任务；重新执行必须二次确认，并由原 Bot 使用真实 Runner 主动交付。所有操作保留审计。',
    body: `<div class="statbar">
  <div><div class="tiny">Orphan</div><div class="mono statnum">${orphanReport.summary?.total || 0}</div></div>
  <div class="sep"><div class="tiny">可安全确认重跑</div><div class="mono statnum">${orphanReport.summary?.replayable || 0}</div></div>
  <div class="sep"><div class="tiny">其中运行中（勿重跑）</div><div class="mono statnum">${orphanReport.summary?.live || 0}</div></div>
  <div class="sep"><div class="tiny">SQLite</div><div class="mono statnum" style="font-size:16px">${escapeHtml(sqliteOps.integrity || 'unknown')}</div></div>
  <div class="sep"><div class="tiny">容量告警</div><div class="mono statnum" style="font-size:16px">${sqliteOps.alert ? 'WARN' : 'OK'}</div></div>
</div>
<div class="card" style="padding:14px 20px">
  <div class="sect-t">待人工决策</div>
  <div style="overflow-x:auto;margin:8px -20px 0;padding:0 20px"><table>
  <thead><tr><th>任务</th><th>用户 / Bot</th><th>状态</th><th>重跑条件</th><th>探测</th><th>操作</th></tr></thead>
  <tbody>${orphanRows || '<tr><td colspan="6" style="text-align:center;padding:24px"><span class="muted">没有待处理 orphan</span></td></tr>'}</tbody>
  </table></div>
</div>
<div class="card"><div class="sect-t">SQLite 运维状态</div>
  <div class="tiny" style="line-height:1.9">完整性：<b>${escapeHtml(sqliteOps.integrity || 'unknown')}</b> · 数据库 ${(Number(sqliteOps.databaseBytes || 0) / 1024 / 1024).toFixed(2)} MB · WAL ${(Number(sqliteOps.walBytes || 0) / 1024 / 1024).toFixed(2)} MB<br>
  最近检查：${escapeHtml(sqliteOps.checkedAt || '尚无')} · 最近备份：${escapeHtml(sqliteOps.backupAt || '尚无')} · 恢复演练：${escapeHtml(sqliteOps.restoreDrillAt || '尚无')}${sqliteOps.alertReason ? `<br><span class="warn">${escapeHtml(sqliteOps.alertReason)}</span>` : ''}</div>
</div>`,
})}

${shellPane('architecture', {
    title: '当前系统架构',
    desc: '按真实控制面、站点运行报告、Bot 分配与唯一租约实时生成；静态接线和动态健康分开显示，避免把“代码存在”误报成“运行正常”。',
    body: architecturePaneBody(architecture),
  })}

${shellPane('runtime', {
    title: 'Mini / dev198 A/B 性能与容量',
    desc: '每 30 秒刷新一次；按执行站点独立展示脱敏聚合指标、部署版本和 24 小时峰值，不显示 SSH、进程参数、用户标识或凭据。',
    body: runtimePaneBody(runtimeMetrics),
  })}

${shellPane('users', {
    title: `用户（${users.length}）`,
    desc: `引擎、部门、角色改完即时生效；停用后该用户的 Bot 不再响应消息。${
      staleCount
        ? `<br><b>${staleCount} 人待补授权</b> —— 机器人会自动推卡片提醒（每 72 小时最多一次、共 3 次），你也可以点该行「补授权」手动发。`
        : ''
    }`,
    body: `<div class="card" style="padding:14px 20px">
  <div style="overflow-x:auto;margin:0 -20px;padding:0 20px"><table>
  <thead><tr><th>用户（飞书名）</th><th>Bot appId</th><th>引擎</th><th>部门</th><th>角色</th><th>绑定</th><th class="col-md-hide">用量</th><th>状态</th><th></th></tr></thead>
  <tbody>${rows || '<tr><td colspan="9" style="text-align:center;padding:28px 0"><div class="muted">还没有用户</div><div class="tiny" style="margin-top:4px">点右上「开通用户」生成通用链接，发给谁都能扫码自助上线</div></td></tr>'}</tbody>
  </table></div>
  <div id="memAdminSlot"></div>
</div>`,
  })}

${shellPane('skills', {
    title: `Skills（${skills.length}）`,
    desc: '内容仅来自可信域 · ≤100KB · 装前安全扫描 · 公司部门层需再确认一次 · 约 1 分钟内同步生效。',
    actions: `<button class="btn sm" onclick="mkOpen()">${I.plus} 添加 Skill</button>`,
    body: `<div class="card" style="padding:16px 20px">${adminTable}</div>`,
  })}

${shellPane('orgs', {
    title: `部门（${orgs.length}）`,
    desc: '部门在「用户」里给某人设部门时自动创建。skill 装到公司部门层后，本部门成员的沙箱里都能看到。',
    body: `<div class="card">${orgRows || '<div class="tiny" style="margin:0">暂无部门。到「用户」页给任意用户设一个部门即可创建。</div>'}</div>`,
  })}

</div></div>

<div id="ivModal" class="mkmodal">
<div class="panel" style="max-width:440px;width:100%;margin:0">
  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
    <b style="font-size:15px">开通新用户</b>
    <button class="btn ghost sm" onclick="ivClose()" style="padding:4px 8px">${I.x}</button>
  </div>
  <div style="display:flex;flex-direction:column;gap:8px">
    <div class="tiny" style="line-height:1.9;background:var(--bg);border:1px solid var(--line);border-radius:7px;padding:9px 11px">
      这是一条<b>通用链接</b>——发给谁都能用，也可以群发给多个人。<br>
      账号与显示名扫码后自动取自对方飞书身份，部门自动读取，你都不用填。
    </div>
    <div>
      <div class="tiny" style="margin-bottom:4px">默认引擎（用户之后可在自己后台改）</div>
      <select id="ivEngine" style="width:100%">${Object.keys(PROVIDERS)
        .map((id) => `<option value="${id}">${engineLabel(id)}</option>`)
        .join('')}</select>
    </div>
    <label style="display:flex;gap:8px;align-items:flex-start;cursor:pointer;padding:8px 10px;border:1px solid var(--line);border-radius:7px">
      <input type="checkbox" id="ivExisting" style="margin-top:2px;flex:none">
      <span class="tiny" style="line-height:1.75">允许选择<b>已有的</b>飞书应用<br>
      <span style="color:var(--text-3)">默认只能新建机器人。勾上后扫码页会多出「选择已有应用」——用来把一个<b>已经存在、平台还不认识</b>的机器人接进来。<b>注意：被选中的那个应用，权限与事件订阅会被本平台的配置覆盖</b>，别选到你在用的其它应用上。</span></span>
    </label>
    <button class="btn" id="ivBtn" onclick="ivGen()" style="justify-content:center;margin-top:2px">生成开通链接</button>
    <div id="ivErr" class="skerr" style="text-align:left;max-width:none"></div>
    <div id="ivOut" style="display:none">
      <div class="tiny" style="margin:8px 0 4px">下面这段直接发给他（含链接和步骤，30 分钟内有效，可发给多人）：</div>
      <div id="ivMsg" style="font-size:12.5px;line-height:1.75;white-space:pre-wrap;word-break:break-all;user-select:all;background:var(--bg);border:1px solid var(--line);border-radius:7px;padding:10px 12px;max-height:220px;overflow-y:auto"></div>
      <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
        <button class="btn sm" id="ivCopyBtn" onclick="ivCopy('msg')">复制整段说明</button>
        <button class="btn ghost sm" onclick="ivCopy('url')">只复制链接</button>
      </div>
      <div class="tiny" style="margin-top:8px">他扫完码即自动开通并上线，你这边不用再操作；开通后他会出现在上面的用户表里。</div>
      <div id="ivUrl" style="display:none"></div>
    </div>
  </div>
</div></div>
<div id="upgModal" class="mkmodal">
<div class="panel" style="max-width:440px;width:100%;margin:0">
  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
    <b style="font-size:15px">补授权 · <span id="upgWho"></span></b>
    <button class="btn ghost sm" onclick="upgClose()" style="padding:4px 8px">${I.x}</button>
  </div>
  <div style="display:flex;flex-direction:column;gap:8px">
    <div class="tiny" style="line-height:1.9;background:var(--bg);border:1px solid var(--line);border-radius:7px;padding:9px 11px">
      平台新增了权限或事件订阅时，<b>存量用户</b>需要重扫一次确认才能生效。<br>
      这条链接<b>只针对该用户已有的 Bot 增量加权限</b>，不会新建 App、不会动他别的应用。
    </div>
    <div class="tiny mono" id="upgApp" style="color:var(--text-2)"></div>
    <button class="btn" id="upgBtn" onclick="upgGen()" style="justify-content:center;margin-top:2px">生成补授权二维码</button>
    <div id="upgErr" class="skerr" style="text-align:left;max-width:none"></div>
    <div id="upgOut" style="display:none;text-align:center">
      <img id="upgQr" alt="补授权二维码" style="width:200px;height:200px;margin:6px auto;display:block;border:1px solid var(--line);border-radius:8px">
      <div class="tiny" id="upgStatus" style="margin-top:4px">等待扫码…（10 分钟内有效）</div>
      <div style="margin-top:8px"><button class="btn ghost sm" onclick="upgCopy()">复制链接发给他</button></div>
      <div id="upgUrl" style="display:none"></div>
    </div>
  </div>
</div></div>
<script>
let upgApp='', upgTimer=null
function upgOpen(appId,who){
  upgApp=appId
  document.getElementById('upgWho').textContent=who
  document.getElementById('upgApp').textContent=appId
  document.getElementById('upgErr').textContent=''
  document.getElementById('upgOut').style.display='none'
  document.getElementById('upgModal').style.display='flex'
}
function upgClose(){
  document.getElementById('upgModal').style.display='none'
  if(upgTimer){clearInterval(upgTimer);upgTimer=null}
}
document.getElementById('upgModal').addEventListener('click',function(e){if(e.target===this)upgClose()})
async function upgGen(){
  const errEl=document.getElementById('upgErr'); errEl.textContent=''
  const btn=document.getElementById('upgBtn'); btn.disabled=true; btn.textContent='生成中…'
  try{
    const r=await api('/admin/api/register-upgrade',{appId:upgApp})
    if(!r.ok)throw new Error(r.error||'生成失败')
    document.getElementById('upgQr').src=r.qrDataUri
    document.getElementById('upgUrl').textContent=r.qrUrl
    document.getElementById('upgOut').style.display='block'
    // 轮询扫码结果：管理员能当场看到成没成，不用去翻日志
    if(upgTimer)clearInterval(upgTimer)
    upgTimer=setInterval(async function(){
      try{
        const s=await (await fetch('/register/api/status?id='+encodeURIComponent(r.flowId))).json()
        const el=document.getElementById('upgStatus')
        if(s.status==='done'){el.textContent='已完成，新权限已生效';el.className='tiny ok';clearInterval(upgTimer);upgTimer=null}
        else if(s.status==='error'){el.textContent=(s.error||'失败');el.className='tiny warn';clearInterval(upgTimer);upgTimer=null}
        else if(s.status==='denied'){el.textContent='用户拒绝了授权';clearInterval(upgTimer);upgTimer=null}
        else if(s.status==='expired'){el.textContent='二维码已过期，请重新生成';clearInterval(upgTimer);upgTimer=null}
      }catch(e){}
    },3000)
  }catch(e){errEl.textContent=e.message}
  finally{btn.disabled=false;btn.textContent='生成补授权二维码'}
}
function upgCopy(){
  const t=document.getElementById('upgUrl').textContent
  if(navigator.clipboard)navigator.clipboard.writeText(t).catch(function(){})
}
function ivOpen(){document.getElementById('ivModal').style.display='flex'}
function ivClose(){document.getElementById('ivModal').style.display='none'}
document.getElementById('ivModal').addEventListener('click',function(e){if(e.target===this)ivClose()})
async function ivGen(){
  const errEl=document.getElementById('ivErr'); errEl.textContent=''
  const btn=document.getElementById('ivBtn'); btn.disabled=true; btn.textContent='生成中…'
  try{
    const useExisting=document.getElementById('ivExisting').checked
    const r=await api('/admin/api/register-link',{engine:document.getElementById('ivEngine').value,existing:useExisting})
    if(!r.ok)throw new Error(r.error||'生成失败')
    document.getElementById('ivUrl').textContent=r.url
    const eng=document.getElementById('ivEngine').selectedOptions[0].textContent
    document.getElementById('ivMsg').textContent=
      '给你开通一个专属 AI 助手（飞书机器人），两步搞定：\\n\\n'+
      '1) 手机打开这个链接，用你自己的飞书扫码授权（30 分钟内有效）：\\n'+r.url+'\\n'+
      (useExisting?'   扫码页可以「新建」，也可以「选择已有应用」接入已有机器人。\\n':'')+'\\n'+
      '2) 授权完成后，回飞书搜到你刚创建的机器人，发一句「配置」，\\n'+
      '   按提示绑定你自己的 '+eng+' 订阅，就能开始用了。\\n\\n'+
      '说明：机器人归你的飞书账号所有；平台不接触你的密码，只用你自己的订阅额度。\\n'+
      '账号名和部门都会自动识别，你不用填任何东西。'
    document.getElementById('ivOut').style.display='block'
  }catch(e){errEl.textContent=e.message}
  finally{btn.disabled=false;btn.textContent='生成开通链接'}
}
function ivCopy(kind){
  const btn=kind==='msg'?document.getElementById('ivCopyBtn'):null
  const txt=kind==='msg'?document.getElementById('ivMsg').textContent:document.getElementById('ivUrl').textContent
  const done=function(el){if(!el)return;const old=el.textContent;el.textContent='已复制';setTimeout(function(){el.textContent=old},1200)}
  if(navigator.clipboard){navigator.clipboard.writeText(txt).then(function(){done(btn)}).catch(function(){})}
}
</script>
${marketModal({
    title: '添加 Skill',
    apiBase: '/admin/api',
    layerPickerHtml: `<div style="display:flex;gap:6px;align-items:center;margin-bottom:10px">
      <span class="tiny">装到</span>
      <select id="skLayer" style="padding:5px 8px;font-size:12.5px" onchange="document.getElementById('skOrg').style.display=this.value==='org'?'':'none'">
        <option value="platform">系统全局层</option><option value="org">公司部门层</option>
      </select>
      <input id="skOrg" placeholder="部门名" style="width:96px;padding:5px 8px;font-size:12.5px;display:none"></div>`,
    pickLayerJs: `
  let layer=document.getElementById('skLayer').value
  if(layer==='org'){
    const org=document.getElementById('skOrg').value.trim()
    if(!org){alert('填部门名');return null}
    if(!/^[a-z0-9][a-z0-9-]{0,39}$/.test(org)){alert('部门名只能用小写字母、数字、连字符（如 sales-team）');return null}
    layer='org:'+org
  }
  return layer`,
  })}
${skillViewModal('/admin/api')}

<footer>H 平台管理台 · 会话 12 小时</footer>

<style>
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{text-align:left;padding:9px 8px;border-bottom:1px solid var(--line);white-space:nowrap}
td{vertical-align:middle}
tbody tr{transition:background .12s}
tbody tr:hover{background:color-mix(in srgb,var(--line) 30%,transparent)}
tbody tr:last-child td{border-bottom:0}
th{color:var(--text-3);font-weight:600;font-size:11.5px;letter-spacing:.05em}
select{padding:5px 7px;font-size:12.5px}
.skdesc{white-space:normal;line-height:1.5;margin-top:1px;max-width:300px}
.statbar{margin-bottom:14px}
${STATBAR_CSS}
${SKILLS_TABLE_CSS}
${MARKET_CSS}
${SKILL_VIEW_CSS}
</style>
<script>
async function api(path,body){
  const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})})
  if(r.status===401){location.href='/admin';throw new Error('未登录')}
  return r.json()
}
// v1.51.0 · Owner Bot 引擎面板（oep* 前缀，避免与租户后台 ep* 撞名）
function oepOpen(){
  const b=document.getElementById('oepbox')
  b.style.display=b.style.display==='none'?'block':'none'
  document.getElementById('oepmsg').textContent=''
}
async function oepSubmit(){
  const msg=document.getElementById('oepmsg')
  msg.textContent='验证中…（会请求该地址的 /models）'
  const cw=document.getElementById('oepcw').value.trim()
  const j=await api('/admin/api/owner-endpoint',{url:document.getElementById('oepurl').value.trim(),key:document.getElementById('oepkey').value,contextWindow:cw}).catch(e=>({ok:false,error:String(e&&e.message||e)}))
  if(!j.ok){msg.textContent=j.error||'绑定失败';return}
  msg.textContent='绑定成功，读到 '+((j.models&&j.models.length)||0)+' 个模型，刷新中…'
  location.reload()
}
async function oepClear(){
  if(!confirm('解绑后 owner Bot 回到本机 SuperGrok 订阅，确认解绑？'))return
  const j=await api('/admin/api/owner-endpoint-clear',{}).catch(e=>({ok:false,error:String(e&&e.message||e)}))
  if(j.ok)location.reload();else alert(j.error||'解绑失败')
}
async function oepSetModel(v){
  const msg=document.getElementById('oepmMsg')
  if(!v){msg.textContent='自定义接口没有默认模型，必须选一个';return}
  msg.textContent='保存中…'
  const j=await api('/admin/api/owner-endpoint-model',{model:v}).catch(e=>({ok:false,error:String(e&&e.message||e)}))
  msg.textContent=j.ok?'已切到 '+v+'（owner 下一条消息生效）':(j.error||'保存失败')
}
async function oepRefresh(){
  const msg=document.getElementById('oepmMsg')
  msg.textContent='正在问接口要最新模型列表…'
  const j=await api('/admin/api/owner-endpoint-refresh',{}).catch(e=>({ok:false,error:String(e&&e.message||e)}))
  if(!j.ok){msg.textContent=j.error||'刷新失败（列表保持原样）';return}
  const added=(j.added||[]).join('、')
  if(j.dropped){msg.textContent='之前选的模型已不在这个接口里，已清空，请重新选'}
  else if(added){msg.textContent='新增 '+added+'（共 '+(j.models||[]).length+' 个），正在刷新页面…'}
  else{msg.textContent='接口没有新模型（共 '+(j.models||[]).length+' 个）';return}
  setTimeout(function(){location.reload()},1600)
}
async function oepSetCw(){
  const msg=document.getElementById('oepcwMsg')
  msg.textContent='保存中…'
  const j=await api('/admin/api/owner-endpoint-context',{contextWindow:document.getElementById('oepcw2').value.trim()}).catch(e=>({ok:false,error:String(e&&e.message||e)}))
  msg.textContent=j.ok?(j.contextWindow?'已保存，按 '+j.contextWindow+' token 算':'已清除，回引擎默认'):(j.error||'保存失败')
}
async function op(uid,action,extra){
  const payload={uid,action}
  if(action==='engine')payload.engine=extra
  if(action==='org')payload.org=extra
  if(action==='role')payload.role=extra
  const r=await api('/admin/api/user',payload)
  if(r.ok){if(action!=='engine'&&action!=='role')location.reload()}else alert(r.error||'失败')
}
// 上下文装配实况（B 档白盒，管理员专用）。回答「这个助手到底被喂了什么」。
// 全文用 textContent 注入：内容里有文件名/skill 名，都是外部可控数据。
async function ctxView(uid){
  const r=await fetch('/admin/api/context?uid='+encodeURIComponent(uid))
  const d=await r.json().catch(()=>null)
  if(!d||!d.ok)return alert((d&&d.error)||'加载失败')
  let box=document.getElementById('memAdminBox')
  if(!box){
    box=document.createElement('pre')
    box.id='memAdminBox'
    box.style.cssText='margin:12px 0 2px;padding:12px;border:1px solid #8886;border-radius:8px;font:12px/1.7 ui-monospace,monospace;white-space:pre-wrap;max-height:420px;overflow:auto'
    document.getElementById('memAdminSlot').appendChild(box)
  }
  const c=d.context
  const L=['【'+uid+' 上下文装配实况】']
  if(!c){ L.push('（执行面尚未推送——该用户还没跑过任务，或推送被 H_CONTEXT_REPORT=0 关掉了）') }
  else{
    L.push('采集于 '+hWhen(c.generatedAt,true)+'　（原始 '+c.generatedAt+'）')
    L.push('注意：'+(c.scopeNote||''))
    L.push('')
    // v1.21.0 按引擎渲染：报告带 engine.name（kimi/zhipu/minimax/grok），
    // 不适用的项显式说「未接入/不适用」，不再用「不存在」冒充异常。
    const eng=(c.engine&&c.engine.name)||'grok'
    L.push('── 引擎 ──')
    const er=c.engine||{}
    L.push('  '+eng+'   版本 '+(er.version||'读不到'))
    L.push('  执行站点 '+(er.executionSite||'未上报')+'   隔离模式 '+(er.runtime||'未上报'))
    const privateRoots=['/home/','/Users/','/srv/','/root/','/private/','/var/folders/']
    const rawEntry=er.entry||er.bin||''
    const safeEntry=(privateRoots.some(x=>rawEntry.startsWith(x))?'':rawEntry)||'站点共享 H 引擎'
    L.push('  租户运行入口 '+safeEntry)
    L.push('')
    const sp=c.systemPrompt||{}
    if(sp.wired===false){
      L.push('── 人设（SOUL.md）──')
      L.push('  未接入该引擎'+(sp.note?('：'+sp.note):''))
      L.push('  文件现状 '+(sp.soulExists?(sp.soulChars+' 字符（存在但不会注入）'):'不存在'))
    }else{
      L.push('── 人设 / system prompt（经 '+(sp.via||'--rules')+'）──')
      L.push('  SOUL.md  '+(sp.soulExists?(sp.soulChars+' 字符'):'不存在'))
    }
    L.push('')
    const ch=c.conversationHead||{}
    L.push('── 注入通道（'+(ch.via||'')+'）──')
    if(ch.managedBlockNote) L.push('  判定口径：'+ch.managedBlockNote)
    const ag=ch.agentsGlobal
    if(ch.agentsGlobalNa){ L.push('  托管全局块        '+ch.agentsGlobalNa) }
    else if(!ag) L.push('  ~/.grok/AGENTS.md   不存在  <- 托管块没装上，记忆路由/身份声明都不会生效')
    else{
      L.push('  ~/.grok/AGENTS.md   共 '+ag.total+' 字符（平台托管 '+ag.managedChars+' / 用户自写 '+ag.userChars+'）')
      const bl=ag.blocks||{}
      Object.keys(bl).forEach(k=>{ L.push('      '+(bl[k]?'[有]':'[缺]')+' '+k+(bl[k]?'':'   <- 当前引擎要求此块，缺失会导致对应功能不会生效')) })
      if((ag.unexpectedBlocks||[]).length) L.push('      [不适用但检测到] '+ag.unexpectedBlocks.join(' ')+'（不作为故障）')
    }
    const aw=ch.agentsWorkspace
    if(aw&&aw.blocks){ // omp：托管块落在 workspace/AGENTS.md，展示拆分
      L.push('  workspace/AGENTS.md 共 '+aw.total+' 字符（平台托管 '+aw.managedChars+' / 用户自写 '+aw.userChars+'）')
      const bl2=aw.blocks||{}
      Object.keys(bl2).forEach(k=>{ L.push('      '+(bl2[k]?'[有]':'[缺]')+' '+k+(bl2[k]?'':'   <- 当前引擎要求此块，缺失会导致对应功能不会生效')) })
      if((aw.unexpectedBlocks||[]).length) L.push('      [不适用但检测到] '+aw.unexpectedBlocks.join(' ')+'（不作为故障）')
    }else{
      L.push('  workspace/AGENTS.md '+(aw?(aw.total+' 字符'):'不存在'))
    }
    if(ch.behavioralRulesNa){ L.push('  BEHAVIORAL_RULES    '+ch.behavioralRulesNa) }
    else L.push('  BEHAVIORAL_RULES    '+(ch.behavioralRules?(ch.behavioralRules.total+' 字符'):'不存在'))
    const ps=ch.profileSources||{}
    const pks=['soul','global','workspace','rules']
    if(pks.some(k=>ps[k])){
      L.push('  四源配置实际覆盖：')
      pks.forEach(k=>{
        const p=ps[k]; if(!p)return
        const state=!p.exists?'[文件缺失]':p.chars?'[有内容]':'[空]'
        L.push('      '+state+' '+(p.label||k)+' '+p.chars+' 字符 -> '+(p.via||'未上报'))
      })
      L.push('      说明：四源文件没有内容代表用户未配置，不等于平台功能故障。')
    }
    L.push('')
    L.push('── Skills（真读目录，不看配置声明）──')
    const sk=c.skills||{}
    if(sk.via) L.push('  接入方式  '+sk.via)
    const fmt=(v)=>v===null?'目录不存在':(v.length+' 个'+(v.length?'：'+v.map(x=>x.name).join(' '):''))
    L.push('  个人层 L2  '+fmt(sk.l2))
    L.push('  部门层 L1  '+fmt(sk.l1))
    L.push('  全局层 L0  '+fmt(sk.l0))
    if((sk.shadowedByL2||[]).length) L.push('  被个人层遮蔽：'+sk.shadowedByL2.join(' '))
    L.push('')
    L.push('── 记忆通道 ──')
    const mm=c.memory||{}
    if(mm.wired===false){ // 旧报告兼容（v1.21.0 短暂存在过的形状）
      L.push('  '+(mm.note||'记忆系统尚未接入该引擎'))
      const v0=mm.vectors
      if(v0) L.push('  （检测到记忆实例：'+v0.withVector+'/'+v0.total+' —— 接线状态与实例不一致，值得查）')
    }else{
      L.push('  MCP 已挂进沙箱      '+(mm.mcpConfigured===null?'读不到':(mm.mcpConfigured?'是':'否 <- agent 完全没有记忆能力')))
      // kimi/omp 无引擎原生记忆概念（nativeNa），别显示成「读不到」吓人
      L.push('  引擎原生记忆已开    '+(mm.nativeNa?mm.nativeNa:(mm.memoryEnabled===null?'读不到':(mm.memoryEnabled?'是':'否 <- 不会产出记忆'))))
      const v=mm.vectors
      L.push('  语义索引覆盖        '+(v?(v.withVector+'/'+v.total+(v.missing?('   <- 有 '+v.missing+' 条检索不到'):'')):'读不到'))
    }
    const tr=c.trace
    L.push('')
    if(tr&&tr.source==='trace-layer'){
      L.push('-- 最近任务（统一轨迹层，无正文）--')
      if(!tr.ok){ L.push('  读不到：'+(tr.reason||'')) }
      else if(!(tr.tasks||[]).length){ L.push('  还没有记录') }
      else tr.tasks.forEach(function(t){
        L.push('  ['+hCn(t.startedAt,true)+' '+hAgo(t.startedAt)+'] '+(t.ok?'成功':'失败')
          +' '+((t.durationMs||0)/1000).toFixed(1)+'s'
          +' 提问'+(t.promptChars==null?'-':t.promptChars)+'字'
          +' 回复'+(t.replyChars==null?'-':t.replyChars)+'字'
          +(t.exitCode!=null&&t.exitCode!==0?(' exit='+t.exitCode):''))
        if(t.error) L.push('      [错误] '+t.error)
      })
    }else{
    L.push('-- 最近任务（只读自引擎日志）--')
    if(!tr){ L.push('  （无）') }
    else if(!tr.ok){ L.push('  读不到：'+(tr.reason||'')) }
    else if(!(tr.tasks||[]).length){ L.push('  还没有记录') }
    else tr.tasks.forEach(function(t){
      const bad=(t.tools||[]).filter(x=>!x.ok).length
      L.push('  ['+hCn(t.startedAt,true)+' '+hAgo(t.startedAt)+'] '+(t.turns||0)+'轮 墙钟'+((t.wallMs||0)/1000).toFixed(1)+'s 模型'+((t.totalMs||0)/1000).toFixed(1)+'s 首字'+(t.ttftMs==null?'-':t.ttftMs+'ms')
        +' tok='+JSON.stringify(t.tokens||{}))
      L.push('      工具 '+(t.tools||[]).length+' 次'+(bad?('，失败 '+bad):'')+'：'
        +(t.tools||[]).map(x=>x.name+(x.ms!=null?'('+x.ms+'ms)':'')+(x.ok?'':'[失败]')).join(' -> '))
      ;(t.errors||[]).slice(0,3).forEach(e=>L.push('      ['+e.kind+'] '+e.detail))
    })
    }
    // 两周成败统计。**设计上不含任何对话正文** —— 上面 trace 的 errors 是引擎
    // 自己报的错（已脱敏，但可能夹带任务片段），这一节连那个都没有。
    const fr=c.friction
    L.push('')
    L.push('-- 近 14 天成败（无正文）--')
    if(!fr||!fr.total){ L.push('  还没有记录') }
    else{
      L.push('  '+fr.total+' 次，成功 '+fr.ok+' / 失败 '+fr.failed
        +(fr.okRate!=null?('   成功率 '+fr.okRate+'%'):''))
      L.push('  耗时 p50 '+(fr.p50Sec==null?'-':fr.p50Sec+'s')+'  p90 '+(fr.p90Sec==null?'-':fr.p90Sec+'s'))
      L.push('  分类  '+Object.keys(fr.byKind||{}).map(k=>k+'='+fr.byKind[k]).join('  '))
      ;(fr.recent||[]).forEach(x=>L.push('  ['+hCn(x.ts,true)+'] '+x.kind
        +(x.sec!=null?(' '+x.sec+'s'):'')
        +' 提问'+(x.promptChars==null?'-':x.promptChars)+'字'
        +' 回复'+(x.replyChars==null?'-':x.replyChars)+'字'))
    }
  }
  box.textContent=L.join('\\n')
}
async function memView(uid){
  // H-P1：管理台查看某用户记忆概览。内容用 textContent 注入（防存储型 XSS）。
  const r=await fetch('/admin/api/memory?uid='+encodeURIComponent(uid))
  const d=await r.json().catch(()=>null)
  if(!d||!d.ok)return alert((d&&d.error)||'加载失败')
  let box=document.getElementById('memAdminBox')
  if(!box){
    box=document.createElement('pre')
    box.id='memAdminBox'
    box.style.cssText='margin:12px 0 2px;padding:12px;border:1px solid #8886;border-radius:8px;font:12px/1.7 ui-monospace,monospace;white-space:pre-wrap;max-height:320px;overflow:auto'
    // 固定挂到用户面板里的槽位——别用 querySelector('table') 找宿主，
    // 分 tab 后"第一个 table"可能在别的面板里，结果贴到看不见的地方去了
    document.getElementById('memAdminSlot').appendChild(box)
  }
  const m=d.mirror
  const lines=['【'+uid+' 记忆概览】']
  // 健康结论放第一行。界面以前分不清「这人还没攒下记忆」和「他的记忆系统坏了」
  // ——两者都显示成空，用户问「记忆 0 条是不是坏了」没人答得出。
  // 判据与措辞的唯一真源是执行面 lib/memory-health.mjs：这里只显示、不判断，
  // 尤其不再按 engine 猜（「kimi/omp 为空是预期」那个前提已被证伪）。
  const H=(m&&m.health)||null
  if(!H){
    // 不能写成「该用户还没有记忆内容」——那是猜。执行面没推来就是没推来，
    // 可能是 bridge 版本过旧 / 站点迁移 / 推送链路断了，与有没有攒下记忆是两回事。
    lines.push('状态 未知 · 执行面还没推来健康结论（bridge 版本过旧，或镜像推送未跑）')
  }else{
    const s=H.summary
    const NAME={ok:'正常',warn:'注意',error:'异常',unknown:'未知'}
    lines.push('状态 '+(NAME[s&&s.level]||'未知')+' · '+((s&&s.text)||'（执行面未给出结论）')
      +(H.harness?'   [判据 '+H.harness+']':''))
    // 明细只在非正常时展开——正常时那一句人话就够了
    if(!s||s.level!=='ok'){
      if(H.blocks)lines.push('  托管块  '+(H.blocks.ok===true?'齐':(H.blocks.ok===false
        ?('缺 '+(((H.blocks.missing||[]).join('、'))||H.blocks.reason||'?')):'读不到'))
        +'   ('+(H.blocks.file||'?')+')')
      if(H.mcp)lines.push('  记忆工具  '+(H.mcp.ok===true?'已挂到助手':(H.mcp.ok===false
        ?('未挂 '+(H.mcp.reason||(H.mcp.hasUrl===false?'配置里没有该实例地址':'token 不匹配'))):'读不到'))
        +'   ('+(H.mcp.file||'?')+')')
      if(H.service&&H.service!=='ok')lines.push('  ai-memory 服务  '+H.service)
      if(H.crosscheck===false)lines.push('  服务读数与磁盘脱节  服务 '+H.pagesLatest
        +' / 磁盘 '+((H.vectors&&H.vectors.latest)!=null?H.vectors.latest:'?'))
      if(H.vectors&&H.vectors.ok===false)lines.push('  语义索引  缺 '
        +(H.vectors.missing!=null?(H.vectors.missing+' 页'):(H.vectors.reason||'?')))
    }
    // 页数无论如何都显示：「0 页但系统正常」正是以前说不出口的那句话
    lines.push('  页数 '+(H.pagesAll!=null?H.pagesAll:'读不到')
      +' · 最新 '+(H.pagesLatest!=null?H.pagesLatest:'读不到')
      +(H.crosscheck===true?'（与磁盘对撞一致）':'')
      +(H.checkedAt?'   检查于 '+hWhen(H.checkedAt,true):''))
    lines.push('')
  }
  if(!m){lines.push('（执行面尚未推送镜像）')}
  else{
    lines.push('条目 '+m.totals.pages+' · '+(m.totals.bytes/1024).toFixed(1)+'KB · 更新 '+hWhen(m.generatedAt,true))
    ;(m.pages||[]).slice(0,30).forEach(p=>lines.push('· ['+p.project+'] '+p.title+'  ('+p.path+')'))
    const qs=m.quarantined||[]
    if(qs.length){lines.push('','【隐私卡口拦截 '+qs.length+' 件（内容未入库，留在执行机）】')
      qs.forEach(q=>lines.push('[拦截] '+q.path+'  命中: '+(q.hit||[]).join('、')))}
    lines.push('','SOUL.md: '+(m.soul?m.soul.length+' 字符':'（未设置）'))
  }
  const po=(d.ops&&d.ops.pending)||[]
  if(po.length)lines.push('待执行操作: '+po.map(o=>o.kind).join(','))
  box.textContent=lines.join('\\n')
  box.scrollIntoView({behavior:'smooth',block:'nearest'})
}
function editOrg(uid,cur){
  const cell=document.getElementById('orgc_'+uid)
  cell.innerHTML='<span style="display:inline-flex;gap:4px"><input id="orgi_'+uid+'" value="'+cur+'" placeholder="部门名,空=移出" style="width:90px;padding:4px 7px;font-size:12px"><button class="btn sm" onclick="op(\\''+uid+'\\',\\'org\\',document.getElementById(\\'orgi_'+uid+'\\').value.trim())">存</button></span>'
  document.getElementById('orgi_'+uid).focus()
}
async function linkBot(appId){
  const uid=document.getElementById('uid_'+appId).value.trim()
  if(!uid)return alert('填一个 uid')
  const r=await api('/admin/api/link',{uid,appId})
  if(r.ok)location.reload();else alert(r.error||'失败')
}
async function editSummary(key){
  const id='sd_'+key.replace(/[^A-Za-z0-9_-]/g,'_')
  const el=document.getElementById(id)
  const cur=el.dataset.raw||''
  const v=prompt('中文功能简介（一句话说清作用，显示给所有用户）：',cur)
  if(v===null)return
  const r=await api('/admin/api/skill',{action:'summary',key,summaryZh:v.trim()})
  if(r.ok)location.reload();else alert(r.error||'保存失败')
}
async function approveSkill(key){
  if(!confirm('批准「'+(key.split('/').pop())+'」发布到公司部门层？该部门成员都会看到'))return
  const r=await api('/admin/api/skill',{action:'approve',key})
  if(r.ok)location.reload();else alert(r.error||'失败')
}
async function rmSkill(key){
  if(!confirm('移除「'+(key.split('/').pop())+'」？约 1 分钟内对所有使用者生效'))return
  const r=await api('/admin/api/skill',{action:'remove',key})
  if(r.ok)location.reload();else alert(r.error||'失败')
}
async function orphanOp(orphanId,action){
  let confirmValue=''
  if(action==='rerun'){
    if(!confirm('确认由原 Bot 使用真实 Runner 重新执行？写操作可能重复产生外部副作用，请先点“探测”并核对。'))return
    confirmValue='RERUN'
  }else if(action==='complete'){
    if(!confirm('确认只把该项标记为已完成？这不会重新发送结果。'))return
  }else if(action==='cancel'){
    if(!confirm('确认取消该恢复项？这不会自动删除审计记录。'))return
  }
  const r=await api('/admin/api/orphan',{orphanId,action,confirm:confirmValue})
  if(r.ok){alert('操作已排队，执行面通常 15 秒内处理。');location.reload()}
  else alert(r.error||'操作失败')
}
function rtPct(value){return value==null?'采集中':Number(value).toFixed(1)+'%'}
function rtBytes(value){
  const amount=Number(value)||0;if(!amount)return '—'
  const units=['B','KB','MB','GB','TB'];const index=Math.min(units.length-1,Math.floor(Math.log(amount)/Math.log(1024)))
  return (amount/(1024**index)).toFixed(index>2?1:0)+' '+units[index]
}
function renderRuntime(view){
  const sites=view&&view.sites||{}
  const summary=view&&view.summary||{}
  const summarySet=(name,value)=>{const el=document.querySelector('[data-rt-summary="'+name+'"]');if(el)el.textContent=value}
  summarySet('sites',String(summary.sitesTotal||Object.keys(sites).length||0))
  summarySet('stale',String(summary.sitesStale||0))
  summarySet('bots',(summary.botsConnected||0)+' / '+(summary.botsTotal||0))
  document.querySelectorAll('[data-runtime-site]').forEach(function(card){
    const name=card.dataset.runtimeSite,siteView=sites[name]||{},latest=siteView.latest,host=latest&&latest.host||{},platform=latest&&latest.platform||{},peak=siteView.peaks||{},site=latest&&latest.site||{}
    const cap=siteView.capacity||{level:'unknown',label:'等待数据',reasons:[name+' 尚未上报性能数据'],nextBatchBots:0,perUserBotGuide:1}
    const set=(field,value)=>{const el=card.querySelector('[data-rt-field="'+field+'"]');if(el)el.textContent=value}
    set('version',site.version||'尚未上报')
    set('samples',String(siteView.sampleCount||0))
    set('freshness',siteView.stale===false?'数据新鲜':'等待或已过期')
    set('cpu',rtPct(host.cpuPercent)+' / '+rtPct(peak.cpuPercent))
    set('load',rtPct(host.load1Percent)+' / '+rtPct(peak.load1Percent))
    set('memory',rtPct(host.memoryUsedPercent)+' / '+rtPct(peak.memoryUsedPercent))
    set('disk',rtPct(host.diskUsedPercent)+' / '+rtPct(peak.diskUsedPercent))
    set('bots',(platform.botsConnected||0)+' / '+(platform.botsTotal||0))
    set('tasks',(platform.activeTasks||0)+' / '+(platform.waitingTasks||0))
    set('queue',String(platform.queueDepth||0))
    set('taskPeak',(peak.activeTasks||0)+' 运行 · '+(peak.waitingTasks||0)+' 等待')
    set('services',latest?('Bridge '+(platform.bridgeConnected?'正常':'异常')+' · Runner '+(platform.runnerWorkerConnected?'正常':'异常')):('等待 '+name+' 首次上报'))
    set('recovery',(platform.outboxPending||0)+' / '+(platform.orphanedTasks||0))
    set('rss',rtBytes(host.bridgeRssBytes))
    set('updated',latest&&latest.collectedAt?new Date(latest.collectedAt).toLocaleString('zh-CN',{hour12:false}):'尚未收到')
    set('riskReasons',(cap.reasons||[]).join('；')||'暂无判断依据')
    set('capacityGuide','单用户建议不超过 '+(cap.perUserBotGuide||1)+' 个 Bot；下一批最多新增 '+(cap.nextBatchBots||0)+' 个。')
    const badge=card.querySelector('[data-rt-field="riskBadge"]')
    if(badge){badge.textContent=cap.label||'等待数据';badge.className='badge '+(cap.level==='healthy'?'b-ok':cap.level==='attention'?'b-pend':cap.level==='critical'?'b-warn':'b-mute')}
  })
}
async function refreshRuntime(){
  try{const r=await fetch('/admin/api/runtime',{cache:'no-store'});const d=await r.json();if(r.ok&&d.ok)renderRuntime(d.runtime)}catch{}
}
setTimeout(refreshRuntime,1500)
setInterval(refreshRuntime,30000)
const ARCH_INITIAL=${JSON.stringify(architecture).replace(/</g, '\\u003c')}
const ARCH_STATUS={healthy:['正常','b-ok'],attention:['注意','b-pend'],critical:['异常','b-warn'],configured:['已接线','b-info'],experimental:['实验中','b-pend'],unknown:['未上报','b-mute']}
let ARCH_VIEW=null,ARCH_FLOW='all',ARCH_SELECTED='',ARCH_FITTED=false,ARCH_STRUCTURE=''
const ARCH_TRANSFORM={x:0,y:0,scale:1}
function archEsc(value){return String(value==null?'':value).replace(/[&<>"']/g,function(ch){return({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch]})}
function archStatus(status){return ARCH_STATUS[status]||ARCH_STATUS.unknown}
function archSetStatus(el,status){
  if(!el)return;const pair=archStatus(status);el.textContent=pair[0];el.className='badge '+pair[1]
}
function archPoint(node,side){
  const x=Number(node.x||0),y=Number(node.y||0),w=Number(node.w||220)
  return side==='from'?[x+w,y+52]:[x,y+52]
}
function archPath(edge,nodes){
  if(edge.path)return String(edge.path)
  const from=nodes[edge.from],to=nodes[edge.to];if(!from||!to)return''
  const a=archPoint(from,'from'),b=archPoint(to,'to'),bend=Math.max(70,Math.abs(b[0]-a[0])*.45)
  const c1=b[0]>=a[0]?a[0]+bend:a[0]+110,c2=b[0]>=a[0]?b[0]-bend:b[0]-110
  return'M '+a[0]+' '+a[1]+' C '+c1+' '+a[1]+', '+c2+' '+b[1]+', '+b[0]+' '+b[1]
}
function archNodeFlowMap(view){
  const result={}
  ;(view.edges||[]).forEach(function(edge){
    ;[edge.from,edge.to].forEach(function(id){
      if(!result[id])result[id]=new Set()
      ;(edge.flows||[]).forEach(function(flow){result[id].add(flow)})
    })
  })
  return result
}
function archBuildBoard(view){
  const world=document.getElementById('archWorld');if(!world)return
  const canvas=view.canvas||{width:1900,height:1180},nodes={},flowMap=archNodeFlowMap(view)
  ;(view.components||[]).forEach(function(item){nodes[item.id]=item})
  let html=''
  ;(view.layers||[]).forEach(function(layer){
    html+='<div class="arch-layer" style="left:24px;top:'+Number(layer.y||0)+'px;width:'+Math.max(320,Number(canvas.width||1900)-48)+'px;height:'+Number(layer.height||220)+'px"><div class="arch-layer-title">'+archEsc(layer.label)+'</div><div class="arch-layer-desc">'+archEsc(layer.description)+'</div></div>'
  })
  html+='<svg class="arch-lines" width="'+Number(canvas.width||1900)+'" height="'+Number(canvas.height||1180)+'" viewBox="0 0 '+Number(canvas.width||1900)+' '+Number(canvas.height||1180)+'" aria-hidden="true"><defs><marker id="archArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path class="arch-arrowhead" d="M 0 0 L 10 5 L 0 10 z"></path></marker></defs>'
  ;(view.edges||[]).forEach(function(edge){
    const path=archPath(edge,nodes);if(!path)return
    html+='<g class="arch-edge-group" data-arch-edge="'+archEsc(edge.id)+'" data-arch-from="'+archEsc(edge.from)+'" data-arch-to="'+archEsc(edge.to)+'" data-arch-flows="'+archEsc((edge.flows||[]).join(' '))+'"><path class="arch-edge-halo" d="'+path+'"></path><path class="arch-edge" d="'+path+'"><title>'+archEsc((edge.label||'')+' · '+(edge.protocol||''))+'</title></path></g>'
  })
  html+='</svg><div id="archNodes">'
  ;(view.components||[]).forEach(function(item){
    const status=archStatus(item.status),flows=flowMap[item.id]?[...flowMap[item.id]].join(' '):'',site=item.site||null
    html+='<button type="button" class="arch-node'+(item.kind==='site'?' arch-site':'')+'" data-arch-node="'+archEsc(item.id)+'" data-arch-flows="'+archEsc(flows)+'" style="left:'+Number(item.x||0)+'px;top:'+Number(item.y||0)+'px;width:'+Number(item.w||220)+'px;height:'+Number(item.h||118)+'px" aria-label="查看 '+archEsc(item.label)+' 详情">'
    html+='<span class="arch-node-top"><b data-arch-field="label">'+archEsc(item.label)+'</b><span data-arch-field="status" class="badge '+status[1]+'">'+status[0]+'</span></span>'
    html+='<span class="arch-tech mono">'+archEsc(item.technicalName||item.id)+'</span><span data-arch-field="detail" class="arch-human">'+archEsc(item.humanDescription||item.detail||'')+'</span>'
    if(site)html+='<span class="arch-site-facts mono">Bot '+Number(site.connectedBots||0)+'/'+Number(site.totalBots||0)+' · 租约 '+Number(site.leasedBots||0)+'/'+Number(site.assignedBots||0)+'</span>'
    html+='</button>'
  })
  html+='</div>'
  world.style.width=Number(canvas.width||1900)+'px';world.style.height=Number(canvas.height||1180)+'px';world.innerHTML=html
  archApplyFlow();if(ARCH_SELECTED)archOpenDetail(ARCH_SELECTED,false)
}
function archStructure(view){
  return JSON.stringify({canvas:view.canvas,layers:(view.layers||[]).map(function(item){return[item.id,item.x,item.y,item.w,item.height]}),components:(view.components||[]).map(function(item){return[item.id,item.x,item.y,item.w,item.h,item.kind]}),edges:(view.edges||[]).map(function(item){return[item.id,item.from,item.to,item.path]})})
}
function archUpdateBoard(view){
  ;(view.components||[]).forEach(function(component){
    const root=[...document.querySelectorAll('[data-arch-node]')].find(function(node){return node.dataset.archNode===component.id});if(!root)return
    const label=root.querySelector('[data-arch-field="label"]'),detail=root.querySelector('[data-arch-field="detail"]'),facts=root.querySelector('.arch-site-facts')
    if(label)label.textContent=component.label||component.id;if(detail)detail.textContent=component.humanDescription||component.detail||'';archSetStatus(root.querySelector('[data-arch-field="status"]'),component.status)
    if(facts&&component.site)facts.textContent='Bot '+(component.site.connectedBots||0)+'/'+(component.site.totalBots||0)+' · 租约 '+(component.site.leasedBots||0)+'/'+(component.site.assignedBots||0)
  })
  if(ARCH_SELECTED)archOpenDetail(ARCH_SELECTED,false)
}
function archApplyTransform(){
  const world=document.getElementById('archWorld');if(!world)return
  world.style.transform='translate('+ARCH_TRANSFORM.x+'px,'+ARCH_TRANSFORM.y+'px) scale('+ARCH_TRANSFORM.scale+')'
  const scale=document.querySelector('[data-arch-action="scale"]');if(scale)scale.textContent=Math.round(ARCH_TRANSFORM.scale*100)+'%'
}
function archFit(){
  const viewport=document.getElementById('archViewport');if(!viewport||!ARCH_VIEW)return
  const canvas=ARCH_VIEW.canvas||{width:1900,height:1180},pad=34
  ARCH_TRANSFORM.scale=Math.max(.14,Math.min(1.2,(viewport.clientWidth-pad*2)/Number(canvas.width||1900),(viewport.clientHeight-pad*2)/Number(canvas.height||1180)))
  ARCH_TRANSFORM.x=(viewport.clientWidth-Number(canvas.width||1900)*ARCH_TRANSFORM.scale)/2
  ARCH_TRANSFORM.y=(viewport.clientHeight-Number(canvas.height||1180)*ARCH_TRANSFORM.scale)/2
  archApplyTransform()
}
function archReset(){ARCH_TRANSFORM.x=18;ARCH_TRANSFORM.y=18;ARCH_TRANSFORM.scale=1;archApplyTransform()}
function archZoom(delta,clientX,clientY){
  const viewport=document.getElementById('archViewport');if(!viewport)return
  const rect=viewport.getBoundingClientRect(),px=clientX==null?rect.width/2:clientX-rect.left,py=clientY==null?rect.height/2:clientY-rect.top
  const old=ARCH_TRANSFORM.scale,next=Math.max(.14,Math.min(1.8,old*delta)),wx=(px-ARCH_TRANSFORM.x)/old,wy=(py-ARCH_TRANSFORM.y)/old
  ARCH_TRANSFORM.scale=next;ARCH_TRANSFORM.x=px-wx*next;ARCH_TRANSFORM.y=py-wy*next;archApplyTransform()
}
function archFocusNode(id){
  const viewport=document.getElementById('archViewport'),node=ARCH_VIEW&&(ARCH_VIEW.components||[]).find(function(item){return item.id===id});if(!viewport||!node)return
  const scale=Math.max(.72,Math.min(1.25,ARCH_TRANSFORM.scale)),cx=Number(node.x||0)+Number(node.w||220)/2,cy=Number(node.y||0)+Number(node.h||118)/2
  ARCH_TRANSFORM.scale=scale;ARCH_TRANSFORM.x=viewport.clientWidth/2-cx*scale;ARCH_TRANSFORM.y=viewport.clientHeight/2-cy*scale;archApplyTransform()
}
function archRelations(id){
  const result={upstream:new Set(),downstream:new Set(),incoming:new Set(),outgoing:new Set()}
  if(!id||!ARCH_VIEW)return result
  ;(ARCH_VIEW.edges||[]).forEach(function(edge){
    if(edge.to===id){result.upstream.add(edge.from);result.incoming.add(edge.id)}
    if(edge.from===id){result.downstream.add(edge.to);result.outgoing.add(edge.id)}
  })
  return result
}
function archFocusNeighborhood(id){
  const viewport=document.getElementById('archViewport'),drawer=document.getElementById('archDrawer');if(!viewport||!ARCH_VIEW)return
  const relations=archRelations(id),ids=new Set([id,...relations.upstream,...relations.downstream])
  const nodes=(ARCH_VIEW.components||[]).filter(function(item){return ids.has(item.id)});if(!nodes.length)return
  const minX=Math.min.apply(null,nodes.map(function(node){return Number(node.x||0)})),minY=Math.min.apply(null,nodes.map(function(node){return Number(node.y||0)}))
  const maxX=Math.max.apply(null,nodes.map(function(node){return Number(node.x||0)+Number(node.w||220)})),maxY=Math.max.apply(null,nodes.map(function(node){return Number(node.y||0)+Number(node.h||118)}))
  const drawerWidth=drawer&&drawer.classList.contains('on')?Math.min(390,viewport.clientWidth*.42):0,pad=54,visibleWidth=Math.max(320,viewport.clientWidth-drawerWidth)
  const width=Math.max(1,maxX-minX),height=Math.max(1,maxY-minY),scale=Math.max(.42,Math.min(1.18,(visibleWidth-pad*2)/width,(viewport.clientHeight-pad*2)/height))
  ARCH_TRANSFORM.scale=scale;ARCH_TRANSFORM.x=(visibleWidth-width*scale)/2-minX*scale;ARCH_TRANSFORM.y=(viewport.clientHeight-height*scale)/2-minY*scale;archApplyTransform()
}
function archRelationLabel(id){
  const item=ARCH_VIEW&&(ARCH_VIEW.components||[]).find(function(component){return component.id===id})
  return item?(item.label||item.id):id
}
function archApplyFlow(){
  const relations=archRelations(ARCH_SELECTED),hasSelection=Boolean(ARCH_SELECTED)
  document.querySelectorAll('[data-arch-flow]').forEach(function(button){button.classList.toggle('on',button.dataset.archFlow===ARCH_FLOW)})
  document.querySelectorAll('[data-arch-node]').forEach(function(node){
    const id=node.dataset.archNode,flowActive=ARCH_FLOW==='all'||String(node.dataset.archFlows||'').split(' ').includes(ARCH_FLOW),selected=id===ARCH_SELECTED,upstream=relations.upstream.has(id),downstream=relations.downstream.has(id),related=selected||upstream||downstream
    node.classList.toggle('is-dim',hasSelection?!related:!flowActive);node.classList.toggle('is-active',!hasSelection&&ARCH_FLOW!=='all'&&flowActive);node.classList.toggle('is-selected',selected);node.classList.toggle('is-upstream',upstream);node.classList.toggle('is-downstream',downstream)
  })
  document.querySelectorAll('[data-arch-edge]').forEach(function(edge){
    const id=edge.dataset.archEdge,flowActive=ARCH_FLOW==='all'||String(edge.dataset.archFlows||'').split(' ').includes(ARCH_FLOW),incoming=relations.incoming.has(id),outgoing=relations.outgoing.has(id),related=incoming||outgoing
    edge.classList.toggle('is-dim',hasSelection?!related:!flowActive);edge.classList.toggle('is-active',!hasSelection&&ARCH_FLOW!=='all'&&flowActive);edge.classList.toggle('is-incoming',incoming);edge.classList.toggle('is-outgoing',outgoing)
    if(related&&edge.parentNode)edge.parentNode.appendChild(edge)
  })
  const summary=document.getElementById('archRelationSummary')
  if(summary)summary.textContent=hasSelection?archRelationLabel(ARCH_SELECTED)+' · 上游 '+relations.upstream.size+' · 下游 '+relations.downstream.size:'点击卡片查看上下游'
}
function archDetailRows(item){
  const protocols={},view=ARCH_VIEW||{}
  ;(view.protocols||[]).forEach(function(protocol){protocols[protocol.id]=protocol.label})
  const list=function(values){return(values||[]).map(archEsc).join('、')||'未声明'}
  const code=(item.codeFiles||[]).map(function(file){return'<span class="mono">'+archEsc(file)+'</span>'}).join('')||'<span>未声明</span>'
  const relations=archRelations(item.id),relationButtons=function(ids,kind){
    const values=[...ids];if(!values.length)return'<span class="arch-relation-empty">无</span>'
    return values.map(function(id){return'<button type="button" class="arch-relation-chip '+kind+'" data-arch-related="'+archEsc(id)+'">'+archEsc(archRelationLabel(id))+'</button>'}).join('')
  }
  const relation='<section class="arch-detail-relations"><div class="arch-detail-relation-title">直接关联</div><div class="arch-detail-relation-row"><span>上游输入</span><div>'+relationButtons(relations.upstream,'incoming')+'</div></div><div class="arch-detail-relation-row"><span>下游输出</span><div>'+relationButtons(relations.downstream,'outgoing')+'</div></div></section>'
  let site=''
  if(item.site)site='<dt>站点状态</dt><dd>版本 '+archEsc(item.site.version||'未上报')+' · Bot '+Number(item.site.connectedBots||0)+'/'+Number(item.site.totalBots||0)+' · 运行 '+Number(item.site.activeTasks||0)+' · 等待 '+Number(item.site.waitingTasks||0)+'</dd>'
  return relation+'<dl class="arch-detail-grid"><dt>所属进程</dt><dd>'+archEsc(item.process||'未声明')+'</dd><dt>当前证据</dt><dd>'+archEsc(item.source||'未上报')+'</dd><dt>成熟度</dt><dd>'+(item.maturity==='experimental'?'实验中':'生产接线')+'</dd><dt>输入</dt><dd>'+list(item.inputs)+'</dd><dt>输出</dt><dd>'+list(item.outputs)+'</dd><dt>通讯协议</dt><dd>'+list((item.protocols||[]).map(function(id){return protocols[id]||id}))+'</dd><dt>真实代码</dt><dd><span class="arch-code-list">'+code+'</span></dd>'+site+'</dl>'
}
function archOpenDetail(id,focus){
  const item=ARCH_VIEW&&(ARCH_VIEW.components||[]).find(function(component){return component.id===id});if(!item)return
  ARCH_SELECTED=id;const drawer=document.getElementById('archDrawer'),body=document.getElementById('archDrawerBody'),status=archStatus(item.status)
  if(body)body.innerHTML='<div class="arch-detail-title">'+archEsc(item.label)+'</div><div class="arch-detail-tech mono">'+archEsc(item.technicalName||item.id)+'</div><div style="margin-top:10px"><span class="badge '+status[1]+'">'+status[0]+'</span></div><p class="arch-detail-human">'+archEsc(item.humanDescription||item.detail||'')+'</p>'+archDetailRows(item)
  if(drawer){drawer.classList.add('on');drawer.setAttribute('aria-hidden','false')}
  archApplyFlow();if(focus!==false)requestAnimationFrame(function(){archFocusNeighborhood(id)})
}
function archCloseDetail(){ARCH_SELECTED='';const drawer=document.getElementById('archDrawer');if(drawer){drawer.classList.remove('on');drawer.setAttribute('aria-hidden','true')}archApplyFlow()}
function archBind(){
  const viewport=document.getElementById('archViewport'),root=document.getElementById('architectureRoot');if(!viewport||!root||viewport.dataset.bound==='1')return
  viewport.dataset.bound='1';let pan=null
  viewport.addEventListener('pointerdown',function(event){if(event.button!==0||event.target.closest('button'))return;pan={id:event.pointerId,x:event.clientX,y:event.clientY,tx:ARCH_TRANSFORM.x,ty:ARCH_TRANSFORM.y};viewport.setPointerCapture(event.pointerId);viewport.classList.add('is-panning')})
  viewport.addEventListener('pointermove',function(event){if(!pan||pan.id!==event.pointerId)return;ARCH_TRANSFORM.x=pan.tx+event.clientX-pan.x;ARCH_TRANSFORM.y=pan.ty+event.clientY-pan.y;archApplyTransform()})
  const stopPan=function(event){if(!pan||pan.id!==event.pointerId)return;pan=null;viewport.classList.remove('is-panning')}
  viewport.addEventListener('pointerup',stopPan);viewport.addEventListener('pointercancel',stopPan)
  viewport.addEventListener('wheel',function(event){event.preventDefault();archZoom(event.deltaY<0?1.12:.89,event.clientX,event.clientY)},{passive:false})
  viewport.addEventListener('dblclick',function(event){const node=event.target.closest('[data-arch-node]');if(node)archFocusNode(node.dataset.archNode)})
  viewport.addEventListener('keydown',function(event){
    if(event.key==='+'||event.key==='='){event.preventDefault();archZoom(1.12)}else if(event.key==='-'){event.preventDefault();archZoom(.89)}else if(event.key==='0'){event.preventDefault();archReset()}else if(event.key.toLowerCase()==='f'){event.preventDefault();archFit()}else if(event.key==='Escape'){archCloseDetail()}
  })
  root.addEventListener('click',function(event){
    const flow=event.target.closest('[data-arch-flow]');if(flow){ARCH_FLOW=flow.dataset.archFlow||'all';archApplyFlow();return}
    const related=event.target.closest('[data-arch-related]');if(related){archOpenDetail(related.dataset.archRelated);return}
    const node=event.target.closest('[data-arch-node]');if(node){archOpenDetail(node.dataset.archNode);return}
    const action=event.target.closest('[data-arch-action]');if(!action)return
    const name=action.dataset.archAction;if(name==='zoom-in')archZoom(1.12);else if(name==='zoom-out')archZoom(.89);else if(name==='fit')archFit();else if(name==='reset'||name==='scale')archReset();else if(name==='close-detail')archCloseDetail()
  })
}
function archGovernanceItem(item,label,klass){
  return'<div class="arch-governance-item"><span class="badge '+klass+'">'+archEsc(label)+'</span><span><b>'+archEsc(item.title||item.label||item.id||'变化')+'</b><small>'+archEsc(item.detail||item.description||'')+'</small></span></div>'
}
function archRenderGovernance(view){
  const drift=view.drift||{status:'unknown',summary:{},items:[]},summary=drift.summary||{},badge=document.getElementById('archDriftBadge')
  archSetStatus(badge,drift.status||'unknown')
  const counts=document.getElementById('archDriftCounts');if(counts)counts.textContent='异常 '+Number(summary.critical||0)+' · 注意 '+Number(summary.attention||0)+' · 信息 '+Number(summary.info||0)
  const driftList=document.getElementById('archDriftList');if(driftList){const items=(drift.items||[]).slice(0,12);driftList.innerHTML=items.length?items.map(function(item){return archGovernanceItem(item,item.severity==='critical'?'异常':item.severity==='attention'?'注意':'说明',item.severity==='critical'?'b-warn':item.severity==='attention'?'b-pend':'b-info')}).join(''):'<div class="tiny">未发现架构漂移。</div>'}
  const alerts=view.alerts||{current:[],recent:[]},alertCounts=document.getElementById('archAlertCounts');if(alertCounts)alertCounts.textContent='当前 '+Number((alerts.current||[]).length)+' · 审计 '+Number((alerts.recent||[]).length)
  const alertList=document.getElementById('archAlertList');if(alertList){const active=(alerts.current||[]).slice(0,6).map(function(item){return archGovernanceItem(item,'进行中',item.severity==='critical'?'b-warn':'b-pend')});const eventLabels={opened:'首次出现',reopened:'再次出现',reopened_suppressed:'冷却去重',resolved:'已恢复'},recent=(alerts.recent||[]).slice(0,4).map(function(item){return archGovernanceItem(item,eventLabels[item.type]||'审计',item.type==='resolved'?'b-ok':item.type==='reopened_suppressed'?'b-mute':'b-info')});alertList.innerHTML=active.concat(recent).join('')||'<div class="tiny">没有进行中的架构告警。</div>'}
  const diff=view.diff||{},diffRevision=document.getElementById('archDiffRevision');if(diffRevision)diffRevision.textContent=diff.fromRevision?String(diff.fromRevision).slice(0,8)+' → '+String(diff.toRevision||'').slice(0,8):'基线'
  const diffList=document.getElementById('archDiffList');if(diffList){const rows=[];const add=function(label,items,read){if(!items||!items.length)return;rows.push('<div class="arch-governance-item"><span class="badge b-info">'+archEsc(label)+'</span><span><b>'+Number(items.length)+' 项</b><small>'+archEsc(items.slice(0,5).map(read).join('；'))+'</small></span></div>')};add('新增组件',diff.componentAdded,function(item){return item.label||item.id});add('删除组件',diff.componentRemoved,function(item){return item.label||item.id});add('状态变化',diff.statusChanged,function(item){return (item.label||item.id)+' '+item.from+'→'+item.to});add('协议变化',diff.protocolChanged,function(item){return (item.label||item.id)+' '+item.change});add('代码路径',diff.codePathChanged,function(item){return item.label||item.id});add('新增漂移',diff.driftOpened,function(item){return item.title||item.id});add('恢复漂移',diff.driftResolved,function(item){return item.title||item.id});diffList.innerHTML=rows.join('')||'<div class="tiny">'+(diff.fromRevision?'当前与上一版本没有结构或状态差异。':'已建立首个脱敏架构基线。')+'</div>'}
  const history=view.history||{entries:[],retained:0,maxEntries:0},historyCounts=document.getElementById('archHistoryCounts');if(historyCounts)historyCounts.textContent='保留 '+Number(history.retained||0)+'/'+Number(history.maxEntries||0)
  const historyList=document.getElementById('archHistoryList');if(historyList){historyList.innerHTML=(history.entries||[]).slice(0,5).map(function(item){const when=item.generatedAt?new Date(item.generatedAt).toLocaleString('zh-CN',{hour12:false}):'未知';return'<div><span class="mono">'+archEsc(String(item.revision||'').slice(0,8))+' · '+archEsc(item.controlVersion||'')+'</span><span>'+archEsc(when)+'</span></div>'}).join('')||'<div class="tiny">尚未形成历史基线。</div>'}
  const inventory=view.inventory||{},inventoryEl=document.getElementById('archInventory');if(inventoryEl)inventoryEl.textContent='组件 '+Number(inventory.components||0)+' · 连线 '+Number(inventory.edges||0)+' · 协议 '+Number(inventory.protocols||0)+' · 路由 '+Number(inventory.routes||0)+' · 关键代码 '+Number(inventory.codeWatch||0)
  const schema=document.getElementById('archSchema');if(schema)schema.textContent='v'+Number(view.schemaVersion||0)
}
function renderArchitecture(view){
  if(!view)return
  ARCH_VIEW=view;const summary=view.summary||{}
  const setSummary=(name,value)=>{const el=document.querySelector('[data-arch-summary="'+name+'"]');if(el)el.textContent=value}
  setSummary('users',String(summary.users||0));setSummary('bots',String(summary.activeBots||0));setSummary('leases',String(summary.activeLeases||0));setSummary('sites',(summary.sitesReporting||0)+'/'+(summary.sitesExpected||0));setSummary('tasks',(summary.activeTasks||0)+' / '+(summary.waitingTasks||0));setSummary('durable',(summary.outboxPending||0)+' / '+(summary.orphanTotal||0))
  const tenant=view.tenantManagement&&view.tenantManagement.metrics||{},setTenant=(name,value)=>{const el=document.querySelector('[data-arch-tenant="'+name+'"]');if(el)el.textContent=value}
  setTenant('identity',(tenant.people||0)+' / '+(tenant.botAccounts||0));setTenant('activity',(tenant.activeBots||0)+' / '+(tenant.inactiveBots||0));setTenant('subscriptions',(tenant.boundSubscriptions||0)+' / '+(tenant.subscriptionsNeedRebind||0));setTenant('placement',(tenant.assignedSites||0)+' / '+(tenant.activeLeases||0));setTenant('identity-pending',String(tenant.identityPending||0));setTenant('contracts',(tenant.contractVersions||[]).join(' / ')||'等待上报')
  archRenderGovernance(view)
  const structure=archStructure(view)
  if(structure!==ARCH_STRUCTURE){ARCH_STRUCTURE=structure;ARCH_FITTED=false;archBuildBoard(view)}else archUpdateBoard(view)
  archBind()
  const mechanisms=document.getElementById('archMechanisms');if(mechanisms)mechanisms.innerHTML=(view.mechanisms||[]).map(function(item){return'<li>'+archEsc(item)+'</li>'}).join('')
  const protocols=document.getElementById('archProtocols');if(protocols)protocols.innerHTML=(view.protocols||[]).map(function(item){return'<div class="arch-protocol"><b>'+archEsc(item.label)+'</b><span>'+archEsc(item.description)+'</span></div>'}).join('')
  const updated=document.getElementById('archUpdated'),reason=document.getElementById('archReason'),revision=document.getElementById('archRevision')
  if(updated)updated.textContent=view.generatedAt?new Date(view.generatedAt).toLocaleString('zh-CN',{hour12:false}):'未知'
  if(reason)reason.textContent=view.reason||'poll';if(revision)revision.textContent=view.revision||''
  const pane=document.getElementById('pane-architecture')
  if(!ARCH_FITTED&&pane&&pane.classList.contains('on')){ARCH_FITTED=true;requestAnimationFrame(archFit)}else archApplyTransform()
}
let architectureTimer=null,architectureEvents=null
async function refreshArchitecture(){
  try{const r=await fetch('/admin/api/architecture',{cache:'no-store'}),d=await r.json();if(r.ok&&d.ok)renderArchitecture(d.architecture)}catch{}
}
function scheduleArchitectureRefresh(){
  if(architectureTimer)clearTimeout(architectureTimer)
  architectureTimer=setTimeout(async function tick(){await refreshArchitecture();scheduleArchitectureRefresh()},document.hidden?120000:30000)
}
function connectArchitectureEvents(){
  if(!window.EventSource)return
  architectureEvents=new EventSource('/admin/api/architecture/events')
  architectureEvents.addEventListener('architecture',function(event){
    try{renderArchitecture(JSON.parse(event.data));const el=document.getElementById('archLive');if(el){el.textContent='SSE 已连接';el.className='badge b-ok'}}catch{}
  })
  architectureEvents.onerror=function(){const el=document.getElementById('archLive');if(el){el.textContent='SSE 断开，轮询兜底';el.className='badge b-pend'}}
}
document.addEventListener('visibilitychange',scheduleArchitectureRefresh)
window.addEventListener('h:tabchange',function(event){if(event.detail&&event.detail.id==='architecture'&&!ARCH_FITTED){ARCH_FITTED=true;requestAnimationFrame(archFit)}})
window.addEventListener('resize',function(){const pane=document.getElementById('pane-architecture');if(pane&&pane.classList.contains('on'))requestAnimationFrame(archFit)})
;(function(){
 const panel=document.getElementById('grokCliPanel'); if(!panel)return
 const output=document.getElementById('cliInfo'), feedback=document.getElementById('cliFeedback')
 let sending=false
 async function refresh(action){
   if(!panel.open||sending)return
   sending=true
   try{
     const options=action?{method:'POST',headers:{'Content-Type':'application/json','X-H-Admin-Action':'grok-cli'},body:JSON.stringify({action:action,target:document.getElementById('cliTarget').value.trim()})}:{cache:'no-store'}
     const response=await fetch('/admin/api/grok-cli',options),state=await response.json()
     if(!response.ok)throw Error(state.error||'无法读取状态')
     const r=state.report,j=state.job
     output.textContent=(Date.now()-state.seen>120000?'上报已过期 · ':'')+'宿主 '+(r.current||'待核验')+' · 沙箱 '+(r.sandbox||'待核验')+' · 上游 '+(r.latest||'待检查')+' · 可回滚 '+(r.previous||'暂无')
     const labels={queued:'已受理',checking:'检查中',downloading:'准备候选',waiting:'等待空闲',verifying:'沙箱验证中',switching:'切换中',done:'完成',failed:'失败',unchanged:'已经是目标版本'}
     if(r.checkedAt)output.textContent+=' · 上游检查 '+new Date(r.checkedAt).toLocaleString()
     if(r.nightly)output.textContent+=' · 定时检查 '+labels[r.nightly]
     feedback.textContent=j?'任务 '+j.id+' · '+labels[j.phase]+' '+(j.reason||''):''
   }catch(error){feedback.textContent=error.message}
   finally{sending=false}
 }
 panel.addEventListener('toggle',()=>refresh())
 panel.addEventListener('click',event=>{const a=event.target.dataset.cli;if(a&&(a==='check'||confirm('确认在 dev198 执行此版本切换？')))refresh(a)})
 setInterval(()=>refresh(),5000)
})()
window.addEventListener('beforeunload',function(){if(architectureEvents)architectureEvents.close();if(architectureTimer)clearTimeout(architectureTimer)})
renderArchitecture(ARCH_INITIAL);setTimeout(refreshArchitecture,900);scheduleArchitectureRefresh();connectArchitectureEvents()
${SKILLS_TABLE_JS}
${TIME_JS}
${shellTabJs(['overview', 'recovery', 'architecture', 'runtime', 'users', 'skills', 'orgs'])}
</script>`
  return page('管理台 · H 平台', body, { shell: true })
}

export function registerPage(token, intent = {}) {
  const autoUid = String(intent.uid || '')
  const engineName = intent.engine === 'kimi' ? 'Kimi' : 'Grok'
  const body = `
<header class="fade" style="display:flex;align-items:center;gap:10px;margin:6px 0 16px">
  <span style="color:var(--text-2)">${I.mark(22)}</span>
  <h1>开通你的专属 AI 助手</h1>
</header>
<div class="panel fade" style="--i:1">
<ol class="muted" style="margin:0;padding-left:20px;line-height:2">
<li>下方会出现一个飞书二维码</li>
<li>用<b>你自己的飞书 App</b> 扫码并确认授权</li>
<li>${autoUid ? '授权后自动开通，本页会告诉你下一步' : '授权完成后 Bot 自动创建，本页会显示结果'}</li>
</ol>
${autoUid ? `<div class="tiny" style="margin-top:10px">已为你预留账号 <b class="mono">${escapeHtml(autoUid)}</b> · 默认引擎 ${engineName}</div>` : ''}
</div>
<div class="panel fade" style="--i:2;text-align:center" id="qrbox">
  <div id="rstate" class="muted"><span class="spin"></span> 正在生成二维码…</div>
  <img id="qr" alt="" style="display:none;width:232px;height:232px;border-radius:10px;margin:8px auto 2px">
  <div class="tiny">二维码 5 分钟内有效 · 过期请刷新页面</div>
</div>
<div class="panel fade" style="display:none;text-align:center;padding:30px 20px" id="donebox">
  <div class="ok" style="font-size:17px" id="doneTitle">开通成功</div>
  <div id="doneAuto" style="display:none">
    <p class="muted" style="margin:12px 0 0;line-height:1.9">你的 AI 助手已经上线（约 20 秒内生效）。<br>
    打开<b>飞书</b> → 搜索你刚创建的机器人 → 发一句「<b>配置</b>」<br>
    按提示绑定你自己的 AI 订阅，就能开始用了。</p>
  </div>
  <div id="doneManual" style="display:none">
    <p class="muted" style="margin:10px 0 4px">你的 Bot appId：</p>
    <div class="kbd mono" id="appId" style="font-size:14px;letter-spacing:1px"></div>
    <p class="muted" style="margin:14px 0 0" id="manualHint">请把这串 ID 发给管理员为你激活。<br>激活后在飞书搜到你的 Bot 即可开聊。</p>
  </div>
</div>
<footer>H 平台 ${escapeHtml(H_VERSION)} · Bot 归你的飞书账号所有</footer>
<script>
const TOKEN=${JSON.stringify(token)}
let pollTimer=null
async function start(){
  try{
    const r=await fetch('/register/api/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:TOKEN})}).then(x=>x.json())
    if(!r.ok)throw new Error(r.error||'发起失败')
    const img=document.getElementById('qr')
    img.src=r.qrDataUri;img.style.display='block'
    document.getElementById('rstate').innerHTML='用你的飞书扫一扫'
    poll(r.flowId)
  }catch(e){document.getElementById('rstate').innerHTML='<span class="warn">'+e.message+'</span>'}
}
function poll(flowId){
  clearInterval(pollTimer)
  pollTimer=setInterval(async()=>{
    try{
      const r=await fetch('/register/api/status?id='+encodeURIComponent(flowId)).then(x=>x.json())
      if(r.status==='pending')return
      clearInterval(pollTimer)
      if(r.status==='done'){
        document.getElementById('qrbox').style.display='none'
        document.getElementById('donebox').style.display='block'
        document.getElementById('appId').textContent=r.appId||''
        if(r.provisioned){
          document.getElementById('doneAuto').style.display='block'
        }else{
          document.getElementById('doneManual').style.display='block'
          if(r.provisionError){
            document.getElementById('doneTitle').textContent='Bot 已创建'
            document.getElementById('manualHint').innerHTML='自动开通没成功：'+r.provisionError+'<br>把上面这串 ID 发给管理员即可。'
          }
        }
      }else{
        const map={expired:'二维码超时，请刷新页面重试',denied:'授权被拒绝',error:'出错：'+(r.error||'')}
        document.getElementById('rstate').innerHTML='<span class="warn">'+(map[r.status]||r.status)+'</span>'
      }
    }catch{}
  },3000)
}
start()
</script>`
  return page('创建 Agent Bot · H 平台', body)
}

/** 引擎值 → 用户可读短名（值域 = providers.mjs 的 ENGINES）。 */
const ENGINE_LABELS = { antigravity:'Antigravity', grok: 'Grok', kimi: 'Kimi', zhipu: 'GLM（智谱）', minimax: 'MiniMax' }
export function engineLabel(v) {
  return ENGINE_LABELS[v] || 'Grok'
}

function providerRow(key, label, info, extra = '') {
  const bound = Boolean(info?.bound)
  const needRebind = Boolean(info?.needRebind)
  const prov = PROVIDERS[key]
  const state = needRebind
    ? '<span class="badge b-warn">需重新绑定</span>'
    : bound
      ? '<span class="badge b-ok">已绑定</span>'
      : '<span class="badge b-mute">未绑定</span>'
  // device 型走 OAuth 弹窗（bind）；apikey 型展开行内粘贴框（keyOpen）
  const bindCall = prov?.authType === 'apikey' ? `keyOpen('${key}')` : `bind('${key}')`
  const btn = bound && !needRebind
    ? `<button class="btn danger sm" onclick="unbind('${key}')">解绑</button>`
    : `<button class="btn sm" onclick="${bindCall}">绑定</button>`
  const keybox = prov?.authType === 'apikey'
    ? `<div id="keybox_${key}" style="display:none;margin:4px 0 10px;padding:10px 12px;border:1px solid var(--line);border-radius:8px">
  <div class="tiny" style="margin-bottom:6px">粘贴你的 API key（<a href="${prov.keyUrl}" target="_blank" rel="noopener">去 ${escapeHtml(prov.label)} 控制台获取</a>）。平台验活后加密保存，不会回显。</div>
  <div style="display:flex;gap:8px;flex-wrap:wrap">
    <input id="keyin_${key}" type="password" placeholder="sk-..." style="flex:1;min-width:180px" autocomplete="off">
    <button class="btn sm" onclick="keySubmit('${key}')">保存</button>
    <button class="btn ghost sm" onclick="keyOpen('${key}')">取消</button>
  </div>
  <div class="tiny" id="keymsg_${key}" style="margin-top:6px"></div>
</div>`
    : ''
  return `<div class="row"><div style="min-width:0"><b>${label}</b><div class="tiny">${extra}${
    bound && info?.email ? ` · ${escapeHtml(info.email)}` : ''
  }</div></div><div style="display:flex;gap:8px;align-items:center;flex:none">${state}${btn}</div></div>${keybox}`
}

/**
 * H-P3.2 · 「我的记忆」与「人格与规则」两个面板的正文。
 *
 * 展示的**全部是元数据 + 正文**，但正文只在本人会话里取；执行面的原始记录不经
 * 公网。这两屏的价值是消除黑盒：让用户看见 agent 到底记了什么、按什么规矩说话。
 *
 * 拆成两个函数是因为 v1.10.0 起左栏把它们分成了两个 tab；共用的脚本仍只有一份
 * （MEMORY_JS），`memLoad()` 一次拉取同时喂给两屏——两份数据源自同一个
 * `/api/memory`，分开请求纯属浪费。
 */
function memoryPaneBody() {
  // v1.37.0 混合版（川哥 2026-08-02 拍板）：A 单页分组骨架 + B 常驻内容编辑窗
  // + B 仪表带 + C 软视觉。渲染层重排；/api/memory 与 /api/memory-op 的数据流不动。
  // 校准收件箱（memConflicts）置于仪表带之下、清单之上——它是全页唯一要用户
  // 做决定的东西，不能再埋到折叠线下（旧版实测在首屏外，用户不知道它存在）。
  return `<div class="card memroot" style="padding:16px 18px 20px">
<div class="memhero">
  <span id="memHealth"></span>
  <span id="memFresh"></span>
  <span id="memPend" style="display:flex;gap:6px;flex-wrap:wrap"></span>
  <button class="btn sm" id="memNewBtn" style="margin-left:auto" onclick="memNew()">＋ 新建记忆</button>
  <button class="btn ghost sm" onclick="memLoad()">刷新</button>
</div>
<div class="memmeters" id="memMeters"></div>
<div id="memConflicts"></div>
<div class="memsplit">
  <div id="memList" style="min-width:0"></div>
  <div class="memdwrap" id="memDwrap">
    <div class="memdetail">
      <div class="memgrip"></div>
      <div class="mdh"><span class="mdt" id="memDT">先选一条</span><input id="memTitle" class="mdtitle" maxlength="80" placeholder="给这条记忆起个标题" hidden><span id="memDTbadges" style="display:flex;gap:5px"></span></div>
      <div class="mdsub" id="memPath">从左侧选择任一条目查看与编辑</div>
      <textarea id="memBody" class="mdta" spellcheck="false" disabled></textarea>
      <div class="mopts" id="memMetaOpts"></div>
      <div class="memexp" id="memExpRow" style="display:none">
        <label class="tiny">到期时间 <input id="memExpires" type="datetime-local" style="margin-left:4px"></label>
        <label class="tiny"><input id="memAutoExpire" type="checkbox"> 到期后自动删除</label>
      </div>
      <div class="mdacts">
        <button class="btn sm" id="memSaveBtn" onclick="memSave()" disabled>保存修改</button>
        <button class="btn danger sm" id="memDelBtn" onclick="memDel()" disabled>删除此条</button>
        <span id="memStatus" class="tiny" style="color:var(--text-3);align-self:center"></span>
      </div>
      <div class="tiny" id="memRuntimeMeta" style="margin-top:8px;color:var(--text-3)"></div>
      <details class="msrc"><summary class="tiny">来源与同步</summary><div class="tiny mono" id="memSrc" style="margin-top:4px;word-break:break-all"></div></details>
    </div>
  </div>
</div>
<div id="memQuar"></div>
<div id="memSync"></div>
</div>`
}

/**
 * 「默认工作方法」只读卡（v1.13.0）。
 *
 * 方法论正文是 L0 skill `agent-method`（平台单点维护、可升级），但用户不会想到
 * 去 Skills 列表里翻「方法论」——所以在"规则"这一屏置顶给一个符合直觉的入口。
 * 这里只摘不可让渡的那几条，全文点按钮看；摘要与 bridge 侧
 * `memory-routing.mjs` 的 h-method 托管块**是同一套话**，改一边要改另一边。
 */
function methodCard() {
  const rules = [
    ['开工前先对齐目标', '做成什么、为什么、边界在哪。不清楚就问你，不自己猜着往下做。'],
    ['多步任务先给计划', '主责、步骤、时间、交付物、验收标准——五行讲清再动手。'],
    ['写完回读再报完成', '接口返回「成功」不算数，要把内容读回来核对。核不过就先修。'],
    ['不编造', '人员 ID、记录号、原始材料里没有的数据一律不生造，查不到就说查不到。'],
    ['卡住就换路，不死磕', '同类失败连着 2–3 次就停下换思路，不反复重试同一个失败调用。'],
    ['被你纠正就记下来', '可复现的纠正当轮写进规则文件，下次不再犯。'],
  ]
  return `<div class="card" style="padding:15px 20px 16px;margin-bottom:14px">
<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
  <div style="min-width:0">
    <div class="sect-t">${I.shield} 默认工作方法</div>
    <p class="tiny sect-d" style="margin-bottom:0">助手默认就按这套做事，不用你开口要求。由平台维护、不可编辑——<b>你在下面三份文件里写的规则优先级更高，能覆盖它。</b></p>
  </div>
  <button class="btn ghost sm" style="flex:none" onclick="svOpen('agent-method','agent-method')">查看完整方法</button>
</div>
<div class="mrules">${rules
    .map(([t, d]) => `<div><b>${t}</b><span>${d}</span></div>`)
    .join('')}</div>
</div>`
}

function profilePaneBody() {
  return `${methodCard()}<div class="card" style="padding:15px 20px 18px">
<div id="profTabs" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px"></div>
<div id="profDesc" class="tiny" style="margin:0 0 8px;line-height:1.7"></div>
<details style="margin:0 0 10px;padding:9px 11px;border:1px solid var(--line);border-radius:10px;background:var(--surface)">
  <summary class="tiny" style="cursor:pointer;font-weight:650">这四份配置如何配合（平台维护，只读）</summary>
  <div class="tiny" style="margin-top:8px;line-height:1.75;color:var(--text-2)">
    <div><b>SOUL.md</b>：称呼、人设、语气与协作风格。</div>
    <div><b>全局约定</b>：跨工作区都生效的通用规矩。</div>
    <div><b>工作区约定</b>：只在当前项目或工作目录生效。</div>
    <div><b>积累的规则</b>：助手从纠正、事故和自检中沉淀的规则。</div>
    <div style="margin-top:5px;color:var(--text-3)">配置索引仍会写入真实文件供助手读取，但不会混进下方编辑框；下方正文全部可编辑。</div>
  </div>
</details>
<textarea id="profBody" spellcheck="false" class="code" style="width:100%;height:300px"></textarea>
<div style="margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
  <button class="btn sm" id="profSaveBtn" onclick="profSave()">保存</button>
  <button class="btn ghost sm" id="profResetBtn" onclick="profReset()">恢复默认</button>
  <span id="profStatus" class="tiny" style="color:var(--text-3)"></span>
  <span id="profPath" class="tiny mono" style="color:var(--text-3)"></span>
</div>
</div>`
}

const MEMORY_CSS = `
.mrules{margin-top:11px;border-top:1px solid var(--line);padding-top:2px}
.mrules>div{display:flex;gap:10px;align-items:baseline;padding:7px 0;border-bottom:1px solid var(--line)}
.mrules>div:last-child{border-bottom:0;padding-bottom:0}
.mrules b{flex:none;width:8.5em;font-size:12.5px;font-weight:650}
.mrules span{font-size:12.5px;line-height:1.6;color:var(--text-2)}
@media (max-width:560px){.mrules>div{flex-direction:column;gap:2px}.mrules b{width:auto}}
/* ── 记忆 tab 混合版（v1.37.0）：全部走主题变量，深浅色同源 ── */
.memroot{--mshadow:0 2px 6px rgba(20,22,26,.04),0 10px 24px rgba(20,22,26,.05)}
@media (prefers-color-scheme:dark){.memroot{--mshadow:0 2px 6px rgba(0,0,0,.28),0 10px 24px rgba(0,0,0,.22)}}
.memhero{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px}
.memmeters{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:14px}
@media (max-width:680px){.memmeters{grid-template-columns:repeat(2,1fr)}}
.memmeter{background:var(--surface);border:1px solid var(--line);border-radius:14px;
 padding:11px 14px 9px;box-shadow:var(--mshadow)}
.memmeter .lb{font-size:11px;font-weight:600;color:var(--text-3);letter-spacing:.04em}
.memmeter .v{font-size:25px;font-weight:800;letter-spacing:-.02em;line-height:1.25;
 font-variant-numeric:tabular-nums;color:var(--text)}
.memmeter .v small{font-size:13px;font-weight:600;color:var(--text-3)}
.memmeter .nt{font-size:11px;color:var(--text-3);line-height:1.5}
.memmeter.warm{background:var(--pend-bg);border-color:transparent;cursor:pointer}
.memmeter.warm .lb,.memmeter.warm .v,.memmeter.warm .nt{color:var(--pend-fg)}
.memsplit{display:grid;grid-template-columns:minmax(0,.92fr) minmax(0,1.08fr);gap:14px;align-items:start}
.memgh{display:flex;align-items:baseline;gap:8px;margin:14px 0 8px}
.memgh:first-child{margin-top:0}
.memgh b{font-size:13.5px;font-weight:700}
.memgh span{font-size:11.5px;color:var(--text-3)}
.memgh .fold{margin-left:auto;font-size:11.5px;color:var(--text-2);cursor:pointer;user-select:none;
 background:var(--surface);border:1px solid var(--line);border-radius:99px;padding:2px 11px}
.memgcard{background:var(--surface);border:1px solid var(--line);border-radius:14px;
 padding:3px 5px;box-shadow:var(--mshadow)}
.memgcard>.tiny{padding:14px 12px;line-height:1.8}
.memitem{display:flex;align-items:baseline;gap:8px;padding:10px 10px;cursor:pointer;
 border-radius:9px;border-bottom:1px solid var(--line);position:relative;transition:background .12s}
.memgcard .memitem:last-child,.memarchx .memitem:last-child{border-bottom:0}
.memitem:hover{background:color-mix(in srgb,var(--line) 35%,transparent)}
.memitem.on{background:color-mix(in srgb,var(--line) 55%,transparent)}
.memitem.on::before{content:"";position:absolute;left:0;top:10px;bottom:10px;width:3px;
 border-radius:99px;background:var(--ink)}
.memitem .mt{font-size:13px;font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;
 text-overflow:ellipsis;min-width:0;display:flex;align-items:center;gap:5px}
.memitem .mt svg{flex:none;color:var(--pend-fg)}
.memitem.arch .mt{font-weight:500;color:var(--text-2)}
.memitem .when{margin-left:auto;flex:none;font-size:11px;color:var(--text-3)}
.memarchx{display:none}
.memarch-open .memarchx{display:block}
.memdwrap{position:sticky;top:12px;min-width:0}
.memdetail{background:var(--surface);border:1px solid var(--line);border-radius:16px;
 padding:16px 18px 14px;box-shadow:var(--mshadow)}
.memgrip{display:none}
.mdh{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.mdt{font-size:15.5px;font-weight:750;letter-spacing:-.01em}
.mdtitle{min-width:0;flex:1;font:750 15.5px/1.4 -apple-system,"PingFang SC","Noto Sans CJK SC",sans-serif;border:0;border-bottom:1px solid var(--line-2);padding:3px 1px;background:transparent;color:var(--text)}
.mdtitle:focus{outline:0;border-bottom-color:var(--ink)}
.mdsub{font-size:11.5px;color:var(--text-3);margin:2px 0 10px;word-break:break-all}
.mdta{width:100%;font:13px/1.8 -apple-system,"PingFang SC","Noto Sans CJK SC",sans-serif;
 border:1px solid var(--line-2);border-radius:12px;padding:11px 13px;min-height:170px;
 resize:vertical;background:var(--bg);color:var(--text)}
.mdta:focus{outline:2px solid var(--ink);outline-offset:-1px;background:var(--surface)}
.mdta[disabled]{opacity:.55}
.mopts{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:10px 0}
.mopts .mlb{font-size:10.5px;color:var(--text-3);margin:0 2px 0 6px}
.mopts .mlb:first-child{margin-left:0}
.mopt{font-size:11.5px;border-radius:99px;padding:3px 11px;background:var(--line);
 color:var(--text-2);cursor:pointer;user-select:none}
.mopt.on{background:var(--ink);color:var(--on-ink)}
.mopt.ghost{background:transparent;border:1px dashed var(--line-2);color:var(--text-3)}
.mopts.dis .mopt{opacity:.5;pointer-events:none}
.memexp{display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin:0 0 10px}
.mdacts{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:2px}
.msrc{margin-top:8px}
.msrc summary{cursor:pointer;user-select:none}
.memcf{background:var(--pend-bg);border-radius:16px;padding:5px;margin:0 0 14px;box-shadow:var(--mshadow)}
.memcf .inner{background:color-mix(in srgb,var(--surface) 78%,transparent);border-radius:12px;padding:13px 15px}
.memcf .cap{font-size:10.5px;font-weight:800;letter-spacing:.14em;color:var(--pend-fg);margin-bottom:6px}
.memcf .q{font-size:13.5px;font-weight:650;margin:0 0 8px}
.memcf .vs{display:grid;grid-template-columns:1fr 1fr;gap:7px;margin-bottom:10px}
@media (max-width:640px){.memcf .vs{grid-template-columns:1fr}}
.memcf .vs>div{background:var(--surface);border-radius:10px;padding:8px 11px;min-width:0}
.memcf .vs .src{font-size:10.5px;color:var(--text-3);margin-bottom:2px}
.memcf .vs .ex{font:11.5px/1.6 ui-monospace,Menlo,monospace;white-space:pre-wrap;word-break:break-word}
.memcf .prog{display:flex;gap:8px;align-items:center;font-size:12.5px;color:var(--pend-fg);
 padding:4px 0;line-height:1.6}
.memcf .prog .spin{flex:none;border-color:var(--pend-fg);border-top-color:transparent}
.memcf-done{background:var(--ok-bg);color:var(--ok-fg);border-radius:12px;
 padding:10px 14px;font-size:12.5px;font-weight:600;margin:0 0 12px}
@media (max-width:760px){
 .memsplit{grid-template-columns:1fr}
 .memdwrap{display:none;position:fixed;inset:0;z-index:60;background:rgba(20,22,26,.4);
  align-items:flex-end;justify-content:center;-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px)}
 .memdwrap.open{display:flex}
 .memdwrap .memdetail{width:100%;max-height:82vh;overflow:auto;border-radius:18px 18px 0 0;border:0}
 .memgrip{display:block;width:38px;height:4px;border-radius:99px;background:var(--line-2);margin:2px auto 12px}
}
textarea.code{font:12px/1.65 ui-monospace,"SF Mono",Menlo,monospace;border-radius:8px;padding:10px;
 box-sizing:border-box;resize:vertical}
`

/** 记忆 / 人格两屏共用脚本（memLoad 一次拉取喂两屏）。 */
/* 时间显示的公共片段（管理台与用户后台共用）。
 *
 * 2026-07-26 踩的坑：白盒页面直接把 ISO 串 slice 一段就渲染，等于把 **UTC**
 * 摆在用户眼前不加说明。北京时间下午 4 点跑的任务显示成「08:01」，
 * 产品负责人读成"早上八点的旧数据"，据此报了个"更新机制坏了"的 bug ——
 * 数据其实是 11 分钟前的。
 *
 * 修法不只是加 8 小时：**主显相对时间**（"11 分钟前"）。
 * 相对时间不受时区影响，而且直接回答用户真正想知道的那个问题
 * —— "这是不是新的"。绝对时间转北京时间放在括号里作补充。
 */
const TIME_JS = `
function hAgo(iso){
  const t=Date.parse(iso||''); if(!Number.isFinite(t)) return ''
  const s=Math.max(0,Math.round((Date.now()-t)/1000))
  if(s<60) return '刚刚'
  const m=Math.round(s/60); if(m<60) return m+' 分钟前'
  const h=Math.round(m/60); if(h<24) return h+' 小时前'
  return Math.round(h/24)+' 天前'
}
// 固定按北京时间显示，并且**说出来**——不标时区的时间戳等于没给
function hCn(iso,withDate){
  const t=Date.parse(iso||''); if(!Number.isFinite(t)) return '—'
  const d=new Date(t+8*3600000), p=(n)=>String(n).padStart(2,'0')
  const hm=p(d.getUTCHours())+':'+p(d.getUTCMinutes())
  return withDate?(p(d.getUTCMonth()+1)+'-'+p(d.getUTCDate())+' '+hm):hm
}
// 主显相对、括号里给北京时间
function hWhen(iso,withDate){
  const a=hAgo(iso); if(!a) return '—'
  return a+'（'+hCn(iso,withDate)+' 北京时间）'
}
`

const MEMORY_JS = TIME_JS + `
// ── 「它怎么工作」白盒画板（用户侧）──────────────────────────────
// 与管理台那份的差别不只是措辞：engine.bin 这类内部路径**服务端就不下发**。
// 这里的职责是把实测结果翻译成用户能据以行动的话——每一项都要回答
// 「这对我意味着什么」，而不是把字段名列出来。
//
// v1.45.0 从平铺清单改成画板；v1.46.0 把链路补全到**编辑 → 下发 → 落盘 → 装载 → 运行**。
// 只画「实例上有什么」回答不了用户真正的问题：我在后台改了人格，什么时候才算数？
// 我教它的规则存哪了、开工时走哪条通道进的模型？技能是谁装的？所以五条泳道
// 各回答一段，注入通道的文字**取服务端实测的 via 字符串**（按引擎不同而不同），
// 不在前端写死。
//
// **机制常量与实测读数必须视觉可分**：节点带 mech 标记的（每 10 秒取一次这类）
// 是代码里的固定节奏，不是刚量出来的值。混在一起显示，用户会把「10 秒」当成
// 实时读数（同 [[feedback_placeholder_that_looks_like_real_data]]）。
const RT_ST={ok:['正常','b-ok'],warn:['要注意','b-pend'],bad:['有问题','b-warn'],mute:['读不到','b-mute'],mech:['固定节奏','b-info']}
const RT_BANDS=['你在哪儿改','怎么送到你的实例','你的实例上落了什么','开工时怎么装进去','跑起来 → 回到你']
let RT_NODES=[],RT_EDGES=[],RT_SEL='',RT_BOUND=false,RT_SETTLE=null

function rtNode(id){for(let i=0;i<RT_NODES.length;i++)if(RT_NODES[i].id===id)return RT_NODES[i];return null}
// 一行「标签 / 值 / 说明」。值本身可能来自执行机（文件名、skill 名、via 字符串），
// 一律走 textContent —— memEl 内部就是 textContent，这里不许出现 innerHTML。
function rtRow(label,value,warn,hint){
  const d1=memEl('div','rtrow')
  d1.append(memEl('div','rtrow-l',label))
  const v=memEl('div','rtrow-v')
  v.append(memEl('span',warn?'badge b-warn':null,value))
  if(hint)v.append(memEl('div','rtrow-h',hint))
  d1.append(v);return d1
}
function rtRelations(id){
  const up=new Set(),down=new Set(),inc=new Set(),out=new Set()
  if(id)RT_EDGES.forEach(function(e,i){
    if(e.to===id){up.add(e.from);inc.add(i)}
    if(e.from===id){down.add(e.to);out.add(i)}
  })
  return {up:up,down:down,inc:inc,out:out}
}
// 高亮：选中=强调色，上游=蓝，下游=紫，其余压暗。与架构画板同一套配色，
// 两屏之间不用重新学一遍「蓝色是什么意思」。
function rtApply(){
  const rel=rtRelations(RT_SEL),has=Boolean(RT_SEL)
  document.querySelectorAll('[data-rt-node]').forEach(function(el){
    const id=el.dataset.rtNode,sel=id===RT_SEL,u=rel.up.has(id),d=rel.down.has(id)
    el.classList.toggle('is-selected',sel);el.classList.toggle('is-up',u);el.classList.toggle('is-down',d)
    el.classList.toggle('is-dim',has&&!(sel||u||d))
    el.setAttribute('aria-pressed',sel?'true':'false')
  })
  document.querySelectorAll('[data-rt-edge]').forEach(function(g){
    const i=Number(g.dataset.rtEdge),iin=rel.inc.has(i),iout=rel.out.has(i)
    g.classList.toggle('is-in',iin);g.classList.toggle('is-out',iout)
    g.classList.toggle('is-dim',has&&!(iin||iout))
  })
  document.querySelectorAll('[data-rt-group]').forEach(function(g){
    g.classList.toggle('is-focus',has&&g.dataset.rtGroup===RT_SEL)
  })
  const hint=document.getElementById('rtHint')
  if(hint){
    const n=RT_SEL?rtNode(RT_SEL):null
    hint.textContent=n?(n.label+'　上游 '+rel.up.size+' 环 · 下游 '+rel.down.size+' 环'):'点任意一环，看它读到什么、又交给谁'
  }
}
// 走线（v1.47.0 重写）。原来是「两点之间一条贝塞尔」，27 条线里有 6 条横穿
// 无关卡片（实测 12 次），另有 10 条从同一个中心点出发、彼此完全重叠——
// 看不出谁连谁。参照管理台架构画板的做法改成两件事：
//   ① 锚点沿卡片边**分散**（架构画板是固定偏移 y+52；这里节点高度不一，改成按
//      同源线数量均分，效果相同：出线不再挤成一个点）
//   ② 走**正交折线**而不是直连贝塞尔：相邻列走两列之间的沟道，跨列与回流走
//      画板底部的专用通道。线只在沟道和通道里跑，物理上不经过任何卡片。
// 圆角由 rtPoly 统一加，视觉上仍是曲线，但拐点可预测、可验证。

/** 折线 → 带圆角的 path。r 为拐角半径，遇到过短的段自动收窄，不产生 NaN。 */
function rtPoly(pts,r){
  if(!pts||pts.length<2)return ''
  let d='M '+pts[0][0]+' '+pts[0][1]
  for(let i=1;i<pts.length-1;i++){
    const p=pts[i-1],c=pts[i],n=pts[i+1]
    const d1=Math.hypot(c[0]-p[0],c[1]-p[1]),d2=Math.hypot(n[0]-c[0],n[1]-c[1])
    if(d1<0.5||d2<0.5)continue
    const k=Math.min(r,d1/2,d2/2)
    const a=[c[0]+(p[0]-c[0])/d1*k,c[1]+(p[1]-c[1])/d1*k]
    const b=[c[0]+(n[0]-c[0])/d2*k,c[1]+(n[1]-c[1])/d2*k]
    d+=' L '+a[0]+' '+a[1]+' Q '+c[0]+' '+c[1]+', '+b[0]+' '+b[1]
  }
  const last=pts[pts.length-1]
  return d+' L '+last[0]+' '+last[1]
}

/**
 * 四种走法，各自产出一条正交折线。**竖直段只允许出现在列间沟道、右侧通道，
 * 或同列上下相邻两卡之间**——这是「不穿卡片」的结构性保证，不是调参调出来的。
 *
 *   side  —— 相邻列：右缘出 → 沟道 x → 竖直 → 左缘入。
 *   stack —— 同列上下紧邻：下缘中点出 → 上缘中点入（中间没有别的卡）。
 *   outer —— 同列但不紧邻：右缘出 → 列外右侧通道 → 竖直 → 右缘入，绕开中间的卡。
 *   lane  —— 跨列或回流：右/左缘出 → 起点侧沟道 → 降到底部通道 → 横穿 →
 *            终点侧沟道升回 → 入卡。第一版让它从卡片下缘直接垂下，结果竖直段
 *            穿过同列下方的卡（实测 5 条线 9 次），所以必须绕沟道。
 */
function rtRoute(start,end,opts){
  const o=opts||{}
  if(o.mode==='side')return [start,[o.gutterX,start[1]],[o.gutterX,end[1]],end]
  if(o.mode==='stack')return [start,end]
  if(o.mode==='outer')return [start,[o.outerX,start[1]],[o.outerX,end[1]],end]
  return [start,[o.gutterFrom,start[1]],[o.gutterFrom,o.laneY],[o.gutterTo,o.laneY],[o.gutterTo,end[1]],end]
}

// 布局是 CSS 说了算（响应式），所以坐标只能等排完版再量。
// 面板没显示时 clientWidth 恒为 0，此时画出来的线全挤在原点——必须早退，
// 等 rtSchedule 的下一次触发再画。
function rtDraw(){
  const board=document.getElementById('rtBoard'),svg=document.getElementById('rtLines'),g=document.getElementById('rtEdges')
  if(!board||!svg||!g)return
  const W=board.clientWidth,H=board.clientHeight
  if(!W||!H)return
  svg.setAttribute('width',W);svg.setAttribute('height',H);svg.setAttribute('viewBox','0 0 '+W+' '+H)
  // 坐标一律用「相对画板的 rect 差值」，不用 offsetLeft/offsetTop：
  // offset* 是相对 offsetParent 的，而 offsetParent 会随任何一个祖先加上
  // position:relative 悄悄改变——真踩过一次：给列加了个 relative，所有线
  // 缩成画板左边一束，而「坐标是否落在画板内」这类检查照样全绿（列内坐标更小）。
  const base=board.getBoundingClientRect(),box={}
  document.querySelectorAll('[data-rt-node]').forEach(function(el){
    const r=el.getBoundingClientRect()
    box[el.dataset.rtNode]={x:r.left-base.left,y:r.top-base.top,w:r.width,h:r.height}
  })
  const bandOf={};RT_NODES.forEach(function(n){bandOf[n.id]=n.band})

  // 每列的左右边界与整体底边：沟道与底部通道的位置由它们算出，不写死像素。
  const colL={},colR={};let maxBottom=0
  RT_NODES.forEach(function(n){
    const b=box[n.id];if(!b)return
    const k=n.band
    colL[k]=colL[k]===undefined?b.x:Math.min(colL[k],b.x)
    colR[k]=colR[k]===undefined?b.x+b.w:Math.max(colR[k],b.x+b.w)
    if(b.y+b.h>maxBottom)maxBottom=b.y+b.h
  })
  const gutterX=function(fromBand){
    const r=colR[fromBand],l=colL[fromBand+1]
    if(r===undefined||l===undefined)return null
    // 真正的沟道要求下一列在水平方向确实靠右让出了空隙。窄屏塌成单列时
    // 每个泳道占同一段 x，(r+l)/2 会落在卡片正中——线就从卡片身上穿过去了。
    if(l-r<8)return null
    return (r+l)/2
  }

  // 泳道之间只要有一处没让出沟道，说明布局已经换行/塌成单列——
  // 此时任何走线都必然从卡片身上穿过去（实测窄屏 84 次）。与其画成一团乱麻，
  // 不如不画并说清楚：上下游关系点开卡片照样看得到，信息一点不少。
  const bandKeys=Object.keys(colL).map(Number).sort(function(a,b){return a-b})
  let laidOutInRow=bandKeys.length>1
  for(let k=0;k<bandKeys.length-1;k++)if(gutterX(bandKeys[k])===null)laidOutInRow=false
  const flowHint=document.getElementById('rtFlowHint')
  if(flowHint)flowHint.hidden=laidOutInRow
  if(!laidOutInRow){g.replaceChildren();rtApply();return}

  // 同列内按纵向位置排序，用来判断两张卡是不是上下紧邻
  const colOrder={}
  RT_NODES.forEach(function(n){if(box[n.id])(colOrder[n.band]=colOrder[n.band]||[]).push(n.id)})
  Object.keys(colOrder).forEach(function(k){
    colOrder[k].sort(function(a,b){return box[a].y-box[b].y})
  })
  const adjacentInCol=function(f,t){
    const list=colOrder[bandOf[f]]||[]
    return Math.abs(list.indexOf(f)-list.indexOf(t))===1
  }
  // 列外右侧通道：给同列不相邻的线用，位置取最右一列的右边缘再往外
  let maxRight=0
  for(const id in box)maxRight=Math.max(maxRight,box[id].x+box[id].w)

  const side=[],stack=[],outer=[],lane=[]
  RT_EDGES.forEach(function(e,i){
    if(!box[e.from]||!box[e.to])return
    const fb=bandOf[e.from],tb=bandOf[e.to]
    if(tb===fb+1&&gutterX(fb)!==null)side.push(i)
    else if(tb===fb)(adjacentInCol(e.from,e.to)?stack:outer).push(i)
    else lane.push(i)
  })

  // ── 锚点分配：每张卡的每条边只有**一个**分配器 ────────────────
  // 教训：第一版 side / lane / outer 各算各的入口高度，两条不同走法的线
  // 落在同一张卡的左缘同一点上（实测撞了 2 对）。补丁式微调只会再撞——
  // 结构上的解法是把「进出这条边的所有线」收进一个队列一起排。
  const attach={} // nodeId|side → [edgeIdx...]
  const put=function(id,sideKey,i){const k=id+'|'+sideKey;(attach[k]=attach[k]||[]).push(i)}
  const exitSide={},entrySide={}
  side.forEach(function(i){exitSide[i]='R';entrySide[i]='L'})
  outer.forEach(function(i){exitSide[i]='R';entrySide[i]='R'})
  lane.forEach(function(i){
    const e=RT_EDGES[i],fwd=bandOf[e.to]>bandOf[e.from]
    exitSide[i]=fwd?'R':'L';entrySide[i]=fwd?'L':'R'
  })
  side.concat(outer,lane).forEach(function(i){
    put(RT_EDGES[i].from,'out'+exitSide[i],i)
    put(RT_EDGES[i].to,'in'+entrySide[i],i)
  })
  // 对端中心越高的线排越上面，线之间就不会互相交叉
  const cy=function(id){const b=box[id];return b?b.y+b.h/2:0}
  const anchorOut={},anchorIn={}
  Object.keys(attach).forEach(function(k){
    const id=k.slice(0,k.lastIndexOf('|')),isOut=k.slice(k.lastIndexOf('|')+1).indexOf('out')===0
    const b=box[id];if(!b)return
    const list=attach[k].slice().sort(function(a,c){
      return cy(isOut?RT_EDGES[a].to:RT_EDGES[a].from)-cy(isOut?RT_EDGES[c].to:RT_EDGES[c].from)
    })
    list.forEach(function(i,n){
      const y=b.y+b.h*(n+1)/(list.length+1)
      if(isOut)anchorOut[i]=y;else anchorIn[i]=y
    })
  })

  // 同一沟道里的竖直段也要错开，否则两条肘形线会叠在同一条竖线上。
  const byGutter={}
  side.forEach(function(i){const fb=bandOf[RT_EDGES[i].from];(byGutter[fb]=byGutter[fb]||[]).push(i)})
  const gx={}
  Object.keys(byGutter).forEach(function(k){
    const fb=Number(k),list=byGutter[k],center=gutterX(fb)
    const span=Math.max(0,Math.min(18,(colL[fb+1]-colR[fb])/2-6))
    list.slice().sort(function(a,b){return anchorOut[a]-anchorOut[b]}).forEach(function(i,n){
      gx[i]=list.length<2?center:center-span+(2*span*n)/(list.length-1)
    })
  })
  // 底部通道：每条跨列/回流线一条独立车道，横向段互不重叠。
  // 竖直段不从卡片下缘垂下（那会穿过同列下方的卡），而是先横向走到相邻沟道再降。
  const laneY={},gFrom={},gTo={}
  lane.slice().sort(function(a,b){
    return Math.abs(bandOf[RT_EDGES[b].to]-bandOf[RT_EDGES[b].from])-Math.abs(bandOf[RT_EDGES[a].to]-bandOf[RT_EDGES[a].from])
  }).forEach(function(i,n){
    const e=RT_EDGES[i],fb=bandOf[e.from],tb=bandOf[e.to],fwd=tb>fb
    laneY[i]=maxBottom+16+n*11
    const gf=fwd?gutterX(fb):gutterX(fb-1)
    const gt=fwd?gutterX(tb-1):gutterX(tb)
    // 沟道不存在（首列左侧 / 末列右侧）时退到列外通道，仍然不碰卡片
    gFrom[i]=gf===null||gf===undefined?(fwd?maxRight+18:Math.max(8,colL[fb]-18)):gf
    gTo[i]=gt===null||gt===undefined?(fwd?maxRight+18:Math.max(8,colL[tb]-18)):gt
  })
  // 同列不相邻：走列外右侧通道，每条一条独立竖线
  const outerX={}
  outer.forEach(function(i,n){outerX[i]=maxRight+16+n*12})

  g.replaceChildren()
  const NS='http://www.w3.org/2000/svg'
  RT_EDGES.forEach(function(e,i){
    const a=box[e.from],b=box[e.to];if(!a||!b)return
    const ex=exitSide[i]==='L'?a.x:a.x+a.w
    const en=entrySide[i]==='L'?b.x:b.x+b.w
    let pts
    if(side.indexOf(i)>=0){
      pts=rtRoute([ex,anchorOut[i]],[en,anchorIn[i]],{mode:'side',gutterX:gx[i]})
    }else if(stack.indexOf(i)>=0){
      const down=b.y>a.y
      pts=rtRoute([a.x+a.w/2,down?a.y+a.h:a.y],[b.x+b.w/2,down?b.y:b.y+b.h],{mode:'stack'})
    }else if(outer.indexOf(i)>=0){
      pts=rtRoute([ex,anchorOut[i]],[en,anchorIn[i]],{mode:'outer',outerX:outerX[i]})
    }else if(lane.indexOf(i)>=0){
      pts=rtRoute([ex,anchorOut[i]],[en,anchorIn[i]],{mode:'lane',laneY:laneY[i],gutterFrom:gFrom[i],gutterTo:gTo[i]})
    }else return
    const d=rtPoly(pts,9)
    const grp=document.createElementNS(NS,'g')
    grp.setAttribute('class','rt-edge-group');grp.dataset.rtEdge=String(i)
    const halo=document.createElementNS(NS,'path');halo.setAttribute('class','rt-edge-halo');halo.setAttribute('d',d)
    const p=document.createElementNS(NS,'path');p.setAttribute('class','rt-edge');p.setAttribute('d',d)
    const t=document.createElementNS(NS,'title');t.textContent=e.label||'';p.append(t)
    grp.append(halo,p);g.append(grp)
  })
  rtApply()
}
function rtOpen(id){
  const n=rtNode(id);if(!n)return
  RT_SEL=(RT_SEL===id)?'':id
  const drawer=document.getElementById('rtDrawer'),body=document.getElementById('rtDrawerBody')
  if(drawer&&body){
    if(!RT_SEL){drawer.classList.remove('on');drawer.setAttribute('aria-hidden','true')}
    else{
      body.replaceChildren()
      body.append(memEl('div','rt-dt',n.label))
      if(n.role)body.append(memEl('div','rt-dr',n.role))
      const rel=rtRelations(id)
      const chips=(title,ids,cls)=>{
        if(!ids.size)return
        const wrap=memEl('div','rt-chips');wrap.append(memEl('span','rt-chips-t',title))
        ids.forEach(function(x){
          const nn=rtNode(x);if(!nn)return
          const b=memEl('button','rt-chip '+cls,nn.label);b.type='button'
          b.onclick=function(){rtOpen(x)}
          wrap.append(b)
        })
        body.append(wrap)
      }
      chips('上游给它',rel.up,'up')
      chips('它交给',rel.down,'down')
      const rows=memEl('div','rt-drows')
      ;(n.rows||[]).forEach(function(r){rows.append(rtRow(r[0],r[1],r[2],r[3]))})
      if(!(n.rows||[]).length)rows.append(memEl('div','tiny','这一环没有可展示的实测项。'))
      body.append(rows)
      if(n.edit)body.append(memEl('div','rt-edit','在哪儿改：'+n.edit))
      if(n.effect)body.append(memEl('div','rt-effect','什么时候算数：'+n.effect))
      if(n.mech)body.append(memEl('div','rt-mech','注意：这一环显示的是代码里的固定节奏，不是刚量出来的读数。'))
      if(n.broken)body.append(memEl('div','rt-broken',n.broken))
      drawer.classList.add('on');drawer.setAttribute('aria-hidden','false')
      rtPlaceDrawer(id)
    }
  }
  rtApply()
}
// 详情浮层落在**离所选卡片远的那一侧**：点右半边的卡就从左边弹出，反之从右边。
// 刻意不做 scrollIntoView —— 点一下就把整页推走，比看不见详情更烦人，
// 而且焦点跳走后再点下一张卡，视野已经不在画板上了。
function rtPlaceDrawer(id){
  const drawer=document.getElementById('rtDrawer'),board=document.getElementById('rtBoard')
  const el=document.querySelector('[data-rt-node="'+id+'"]')
  if(!drawer||!board||!el)return
  const base=board.getBoundingClientRect(),r=el.getBoundingClientRect()
  const center=r.left-base.left+r.width/2
  const atLeft=center>board.clientWidth/2
  drawer.classList.toggle('at-left',atLeft)
  drawer.classList.toggle('at-right',!atLeft)
}
// 重绘一律走这里：**先同步画一次，再排一次 rAF**。
// 同步那次是保底——脚本里 shellTabJs 排在 rtLoad 之后（首屏面板还没 on，宽为 0），
// 而页面处于后台时浏览器把 rAF 和 ResizeObserver 一起冻住，只挂 rAF ＝ 节点全在、
// 一条线没有、控制台干干净净。rAF 那次负责等排版稳定后校正坐标。
function rtSchedule(){
  rtDraw()
  requestAnimationFrame(rtDraw)
  // 第三次兜底：视口变化后排版要几帧才稳，而 rAF 在后台页被冻结时压根不回调，
  // 于是只剩同步那一次——它量到的是过渡中的布局，线会停在旧坐标上（实测残留过一条）。
  clearTimeout(RT_SETTLE);RT_SETTLE=setTimeout(rtDraw,140)
}
function rtBind(){
  if(RT_BOUND)return
  const board=document.getElementById('rtBoard');if(!board)return
  // 委托挂在外层 card 上，不是画板上：详情卡已经挪到画板外面，
  // 继续挂画板会让「关闭」和上下游 chip 一个都点不动。
  const wrap=document.getElementById('rtWrap')||board
  RT_BOUND=true
  wrap.addEventListener('click',function(ev){
    if(ev.target.closest('#rtDrawerClose')){RT_SEL='';const d=document.getElementById('rtDrawer');if(d){d.classList.remove('on');d.setAttribute('aria-hidden','true')}rtApply();return}
    if(ev.target.closest('.rt-chip'))return
    const el=ev.target.closest('[data-rt-node]')
    if(el)rtOpen(el.dataset.rtNode)
  })
  window.addEventListener('resize',rtSchedule)
  window.addEventListener('h:tabchange',function(ev){
    if(ev.detail&&ev.detail.id==='runtime')rtSchedule()
  })
  // ResizeObserver 盯的是「盒子真的有尺寸了」这件事本身，不依赖谁来通知——
  // 面板由隐藏转可见时它会补一次，事件路径漏了也兜得住。
  if(window.ResizeObserver)new ResizeObserver(rtSchedule).observe(board)
  // 回到前台未必带来尺寸变化，ResizeObserver 不一定补，所以显式再来一次。
  document.addEventListener('visibilitychange',function(){if(!document.hidden)rtSchedule()})
}
// 画板本体：按 band 分列，节点进列，线等排完版再量坐标画。
function rtRenderBoard(){
  const cols=document.getElementById('rtCols'),board=document.getElementById('rtBoard');if(!cols||!board)return
  cols.replaceChildren()
  RT_BANDS.forEach(function(band,bi){
    const col=memEl('div','rt-col')
    col.append(memEl('div','rt-band',band))
    RT_NODES.filter(function(n){return n.band===bi}).forEach(function(n){
      const b=memEl('button','rt-node'+(n.mech?' is-mech':''));b.type='button';b.dataset.rtNode=n.id
      b.setAttribute('aria-pressed','false')
      const top=memEl('span','rt-node-top')
      top.append(memEl('b',null,n.label))
      const st=RT_ST[n.status]||RT_ST.mute
      top.append(memEl('span','badge '+st[1],st[0]))
      b.append(top)
      b.append(memEl('span','rt-node-v',n.value||''))
      if(n.note)b.append(memEl('span','rt-node-n',n.note))
      col.append(b)
    })
    cols.append(col)
  })
  // 跨列与回流线走画板底部的专用通道，这里一次性把地方留出来。
  // 刻意放在 rtRenderBoard 而不是 rtDraw：rtDraw 里改 padding 会触发
  // ResizeObserver → 再进 rtDraw → 再改 padding，形成布局回环。
  const laneCount=RT_EDGES.filter(function(e){
    const f=RT_NODES.find(function(n){return n.id===e.from}),t=RT_NODES.find(function(n){return n.id===e.to})
    return !f||!t||t.band!==f.band+1
  }).length
  board.style.paddingBottom=(laneCount?laneCount*11+26:8)+'px'
  // 同列不相邻的线走列外右侧通道，右边也要留地方
  const outerCount=RT_EDGES.filter(function(e){
    const f=RT_NODES.find(function(n){return n.id===e.from}),t=RT_NODES.find(function(n){return n.id===e.to})
    return f&&t&&t.band===f.band
  }).length
  board.style.paddingRight=(outerCount?outerCount*12+22:0)+'px'
  rtSchedule()
}
// 逐项明细：画板下面按环节分组，内容与旧版清单一字不差，只是归了组。
function rtRenderList(){
  const box=document.getElementById('rtBox');if(!box)return
  box.replaceChildren()
  RT_NODES.forEach(function(n){
    if(!(n.rows||[]).length)return
    const g=memEl('div','rt-group');g.dataset.rtGroup=n.id
    const h=memEl('div','sect-t');h.append(memEl('span',null,n.label));g.append(h)
    ;(n.rows||[]).forEach(function(r){g.append(rtRow(r[0],r[1],r[2],r[3]))})
    box.append(g)
  })
}
async function rtLoad(){
  const box=document.getElementById('rtBox'); if(!box) return
  // 两个数据源：context 是执行机上量的装配实况；memory 的 ops 是「你改的东西
  // 现在排在队里第几个」——后者才回答得了「我刚保存的什么时候算数」。
  const [cr,mr]=await Promise.all([
    fetch('/api/context').then(r=>r.json()).catch(()=>null),
    fetch('/api/memory').then(r=>r.json()).catch(()=>null),
  ])
  const d=cr
  const fresh=document.getElementById('rtFresh')
  if(!d||!d.ok){ box.replaceChildren(memEl('div','tiny','读取失败，稍后再试。')); return }
  const c=d.context
  if(!c){ box.replaceChildren(memEl('div','tiny','还没有数据 —— 跟你的助手说句话，它干完一轮活就会上报。')); return }

  // 新鲜度要显眼：这一整屏都是快照，用户得先知道它有多旧才能判断后面的内容
  if(fresh)fresh.textContent='数据采集于 '+hWhen(c.generatedAt,true)+'　·　助手每干完一轮活会自动回传，通常一两分钟内更新'
  // 服务端要求原样显示这句：本屏是「平台喂了什么」，不是「模型收到了什么」
  const scope=document.getElementById('rtScope')
  if(scope&&c.scopeNote)scope.textContent=c.scopeNote

  const ch=c.conversationHead||{}, sp=c.systemPrompt||{}, ps=ch.profileSources||{}
  const managed=ch.agentsGlobal||ch.agentsWorkspace
  const sk=c.skills||{}, mm=c.memory||{}, tr=c.trace, fr=c.friction, ls=c.larkScopes
  const ops=(mr&&mr.ok&&mr.ops)||null
  const pending=(ops&&ops.pending)||[], doneList=(ops&&ops.done)||[]
  const profileState=(p,emptyText)=>!p||!p.exists?'没有这份文件':(p.chars?('已生效（'+p.chars+' 字）'):emptyText)
  const cnt=(v)=>v===null?'—':(v.length+' 个')
  const viaOf=(p)=>(p&&p.via)||sp.via||'—'

  // 平台托管段落缺失是「注意」不是「有问题」：下一轮对话通常自己补回来
  let managedRow=null,managedBad=false,managedMiss=0
  if(managed&&managed.blocks){
    const miss=Object.keys(managed.blocks).filter(k=>!managed.blocks[k])
    managedMiss=miss.length;managedBad=miss.length>0
    managedRow=miss.length
      ?['平台托管段落','有 '+miss.length+' 段缺失',true,'通常下一轮对话会自动补回来；一直不恢复请联系管理员。']
      :['平台托管段落','完整',false,'记忆读写、身份声明、默认工作方法都装好了。']
  }

  const v=mm.vectors
  const memRows=[
    ['记忆功能', mm.mcpConfigured===false?'没接上':(mm.mcpConfigured===null?'读不到':'正常'), mm.mcpConfigured===false,
      mm.mcpConfigured===false?'助手现在完全没有跨对话记忆，请联系管理员。':'助手能跨对话记住事情。'],
    ['自动记录', mm.memoryEnabled===false?'没开':(mm.memoryEnabled===null?(mm.nativeNa||'读不到'):'已开'), mm.memoryEnabled===false,
      mm.nativeNa?'这个引擎没有原生记忆，记忆靠平台这一侧捕获与检索。':'关掉的话它不会自己攒记忆。'],
  ]
  if(v)memRows.push(['按意思检索',
    v.missing?(v.withVector+'/'+v.total+' 条可用'):('全部 '+v.total+' 条可用'), Boolean(v.missing),
    v.missing?('有 '+v.missing+' 条还没建索引，助手按意思回忆时找不到它们——内容没丢，通常下次同步会补上。'):''])

  // 最近几次任务怎么跑的。前面几环回答「配置对不对」，这一环回答「实际跑起来什么样」，
  // 出问题时两边对照着看。
  const toolRows=[]
  let toolBad=false
  if(tr){
    if(!tr.ok){ toolRows.push(['读取','没拿到',true,tr.reason||'']); toolBad=true }
    else if(!(tr.tasks||[]).length){ toolRows.push(['记录','还没有',false,'跑一次任务后就会出现。']) }
    else tr.tasks.forEach(function(t){
      const bad=(t.tools||[]).filter(x=>!x.ok).length
      const slow=(t.tools||[]).filter(x=>x.ms>10000)
      const names=(t.tools||[]).map(x=>x.name+(x.ok?'':'(失败)')).join(' → ')
      // 标签列窄：相对时间放这儿，绝对时间（北京）放副行，别挤成两行
      const when=hAgo(t.startedAt)||'—'
      // 墙钟远大于模型耗时 = 时间花在工具或等待上，这是最常见的「怎么这么慢」
      const waitMs=Math.max(0,(t.wallMs||0)-(t.totalMs||0))
      let hint=''
      if(slow.length) hint='慢在：'+slow.map(x=>x.name+' '+(x.ms/1000).toFixed(0)+'秒').join('、')
      else if(waitMs>10000) hint='大部分时间不在模型上，花在工具执行或等待。'
      hint=(hint?hint+' ':'')+'（'+hCn(t.startedAt,true)+' 北京时间）'
      if(bad||slow.length)toolBad=true
      toolRows.push([when,
        (t.turns||0)+' 轮 · 共 '+((t.wallMs||0)/1000).toFixed(1)+'秒（模型 '+((t.totalMs||0)/1000).toFixed(1)+'秒）'
          + (bad?(' · '+bad+' 次工具失败'):''),
        Boolean(bad||slow.length),
        (names?('用了：'+names+'。 '):'')+hint])
    })
  }

  // 两周趋势。与上一环的分工：那边是「最近几次的细节」，这里是「一直以来怎么样」。
  // 「昨天开始就一直超时」这种只有拉长时间窗才看得出来。
  // 这里**不存也不显示任何对话正文** —— 只有成败、耗时、字数。
  const delRows=[]
  let delBad=false,delValue='还没有统计'
  if(fr&&fr.total){
    const KN={task_ok:'顺利完成',timeout:'超时',max_turns:'步骤太多被中止',stopped:'你手动停掉',task_error:'出错'}
    delBad=fr.okRate!=null&&fr.okRate<80
    delValue=fr.total+' 次任务'+(fr.okRate!=null?('，'+fr.okRate+'% 顺利'):'')
    delRows.push(['完成情况', fr.total+' 次任务'+(fr.okRate!=null?('，'+fr.okRate+'% 顺利完成'):''), delBad,
      fr.failed?('有 '+fr.failed+' 次没跑完。'):'没有失败。'])
    if(fr.p50Sec!=null)delRows.push(['通常多久','一半在 '+fr.p50Sec+' 秒内'+(fr.p90Sec!=null?('，九成在 '+fr.p90Sec+' 秒内'):''),
      false,'复杂任务本来就慢，这里只是给你一个基准。'])
    const badKinds=Object.keys(fr.byKind||{}).filter(k=>k!=='task_ok')
    if(badKinds.length)delRows.push(['没跑完的原因', badKinds.map(k=>(KN[k]||k)+' '+fr.byKind[k]+' 次').join('、'),true,
      '超时多半是任务太重或网络慢；反复出错请联系管理员。'])
    delRows.push(['统计口径','只记成败与耗时',false,
      '这份统计不保存你的提问和助手的回复，只有次数、秒数和字数。'])
  }

  // 飞书权限：技能说明它「知道怎么做」，权限决定它「能不能真去调那个接口」。
  // 两者缺一都会失败，而且失败长得一模一样，所以必须并排看。
  const scopeRows=[];let scopeStatus='mute',scopeValue='读不到权限状态'
  if(ls){
    if(ls.reachable===false){
      scopeValue='查不到';scopeStatus='mute'
      scopeRows.push(['权限自检','没查成',false,ls.error?('原因：'+ls.error):'稍后会自动重试。'])
    }else if(ls.ok){
      scopeValue='齐全';scopeStatus='ok'
      scopeRows.push(['常用能力权限','齐全',false,'日程、文档、消息这些常用动作它都调得动。'])
    }else{
      const miss=(ls.missingByDomain||[]).map(x=>x.domain+' '+x.count+' 项').join('、')
      scopeValue=miss?('缺 '+miss):'有缺口';scopeStatus='warn'
      scopeRows.push(['还缺的权限', miss||'有缺口', true,
        ls.needsConsole?'这部分只能由管理员在飞书开发者后台开通。':(ls.needsReauth?'重新点一次授权卡就能补上。':'')])
      if(ls.needsReauth)scopeRows.push(['你能自己解决的','重新授权即可',false,'助手会主动发授权卡，点一下就好。'])
      if(ls.needsConsole)scopeRows.push(['需要管理员的','后台开通',false,'找管理员开通后自动生效，不用你再操作。'])
    }
    if(ls.forbidden&&ls.forbidden.length)scopeRows.push(['刻意不给的',ls.forbidden.length+' 项',false,
      '人事、薪酬这类敏感权限按设计就不给助手，不是漏配。'])
  }

  const lastTask=(tr&&tr.ok&&(tr.tasks||[])[0])||null
  const memBad=mm.mcpConfigured===false
  const memWarn=Boolean(v&&v.missing)||mm.memoryEnabled===false
  const editable=['soul','global','workspace','rules'].filter(k=>ps[k]&&ps[k].exists).length

  RT_NODES=[
    // ── 泳道 0：你在哪儿改 ──────────────────────────────────────
    {id:'editWeb',band:0,label:'在这个后台改',status:'ok',
      value:editable+'/4 份配置已有内容',
      note:'人格与规则 · 我的记忆 两个页面',
      role:'你在「人格与规则」改人格与三份约定，在「我的记忆」增删记忆条目。改完不是直接写到实例上，而是先排进一条队列。',
      edit:'左栏「人格与规则」「我的记忆」',
      effect:'保存后进队列，执行面取走并落盘才算数——通常十几秒。',
      rows:[['可编辑的配置', editable+' / 4 份有内容', false, '人格 SOUL.md、全局约定、工作区约定、积累的规则。'],
        ['记忆条目', v?(v.total+' 条'):'—', false, '在「我的记忆」页增删改，同样走队列。']]},
    {id:'editChat',band:0,label:'在飞书跟它说',status:lastTask?'ok':'mute',
      value:lastTask?('最近一次 '+(hAgo(lastTask.startedAt)||'—')):'还没有任务记录',
      note:'说「以后…」会变成规则',
      role:'跟它说话有三个作用：发任务、纠正它（会被写成规则存下来）、以及对话内容被自动捕获成记忆。这条路不经过队列，直接发生在你的实例上。',
      edit:'飞书里跟你的 Bot 单聊',
      effect:'规则与记忆在这一轮结束后写入，下一轮对话就带上了。',
      rows:[['最近一次任务', lastTask?hWhen(lastTask.startedAt,true):'还没有', false,
        lastTask?'':'跟你的助手说句话，这一屏就会开始有数据。']],
      broken:'这一环不通时的表现是：消息发出去没有任何回应。先确认是不是发给了正确的 Bot。'},

    // ── 泳道 1：怎么送到你的实例 ────────────────────────────────
    {id:'queue',band:1,label:'改动排队中',status:pending.length?'warn':'ok',
      value:pending.length?(pending.length+' 条在队列里'):'队列是空的',
      note:pending.length?'还没落到你的实例上':'',
      role:'后台的每次保存先进这条队列，由你自己的实例来执行——控制面不直接碰你的文件。',
      effect:'队列清空即代表已经落到实例上。',
      rows:(function(){
        const rs=[]
        if(pending.length)pending.forEach(function(o){
          rs.push([o.kind||'操作', o.path||'—', true, '排队中'+(o.at?('，'+(hAgo(o.at)||'刚提交')+'提交'):'')])
        })
        else rs.push(['队列','空',false,'你保存的改动都已经落到实例上了。'])
        const bad=doneList.filter(x=>x&&x.ok===false)
        if(bad.length)rs.push(['最近失败', bad.length+' 条', true, '改动没能落盘，重试一次；反复失败请联系管理员。'])
        return rs
      })()},
    {id:'sync',band:1,label:'实例来取',status:'mech',mech:true,
      value:'改动每 10 秒取一次 · 技能每 60 秒同步',
      note:'代码里的固定节奏',
      role:'你的实例定时来问控制面「有没有我的新改动」，取走后在本地执行，再把结果推回后台。技能是另一条腿，节奏不同。',
      effect:'所以后台点保存到真正生效，正常在十几秒内。',
      rows:[['记忆与配置改动','每 10 秒取一次',false,'取走后立刻在你的实例上执行，并强制把最新状态推回后台。'],
        ['技能同步','每 60 秒一次',false,'平台层与部门层的技能变更走这条腿。'],
        ['这一屏的数据','每 30 秒上报一次',false,'所以你看到的采集时间通常是半分钟内的。']]},

    // ── 泳道 2：你的实例上落了什么 ──────────────────────────────
    {id:'persona',band:2,label:'人格 SOUL.md',
      status:(ps.soul&&ps.soul.exists)?'ok':'warn',
      value:profileState(ps.soul,'文件在，还没写内容'),
      role:(ps.soul&&ps.soul.label)?ps.soul.label+'：决定它怎么称呼你、说话风格、做事偏好。':'决定它怎么称呼你、说话风格、做事偏好。',
      edit:'「人格与规则」页，或直接对 Bot 说「以后你…」',
      effect:'落盘后下一轮对话即生效，不用重启。',
      rows:[['人格设定 SOUL.md', profileState(ps.soul,'文件存在，但你还没有填写约定'), !(ps.soul&&ps.soul.exists),
        (ps.soul&&ps.soul.exists)?'决定它怎么称呼你、说话风格、做事偏好。':'助手会用中性默认人格。'],
        ['进模型的通道', viaOf(ps.soul), false, '这一行是执行机上实测的注入方式，不同引擎不一样。']]},
    {id:'agreements',band:2,label:'全局约定 AGENTS.md',
      status:(ps.global&&!ps.global.exists)?'warn':(managedBad?'warn':'ok'),
      value:profileState(ps.global,'文件在，还没写内容'),
      note:managedMiss?('平台托管段落缺 '+managedMiss+' 段'):'',
      role:'不论用哪种引擎，平台都会按该引擎的真实通道注入这份约定。平台托管的几段（记忆读写、身份声明、默认工作方法）也住在这个文件里。',
      edit:'「人格与规则」页',
      effect:'落盘后下一轮对话即生效；托管段落被误删也会自动补回。',
      rows:managedRow?[['全局约定 AGENTS.md', profileState(ps.global,'文件存在，但你还没有填写约定'),
        Boolean(ps.global&&!ps.global.exists), '不论使用哪种引擎，平台都会按该引擎的真实通道注入。'],managedRow,
        ['进模型的通道', viaOf(ps.global), false, '']]
        :[['全局约定 AGENTS.md', profileState(ps.global,'文件存在，但你还没有填写约定'),
        Boolean(ps.global&&!ps.global.exists), '不论使用哪种引擎，平台都会按该引擎的真实通道注入。'],
        ['进模型的通道', viaOf(ps.global), false, '']]},
    {id:'workspace',band:2,label:'工作区约定',status:'ok',
      value:profileState(ps.workspace,'文件在，还没写内容'),
      role:'只在当前工作目录生效的规矩。与全局约定冲突时，这份优先。',
      edit:'「人格与规则」页',
      effect:'落盘后下一轮对话即生效。',
      rows:[['工作区约定', profileState(ps.workspace,'文件存在，但你还没有填写约定'), false, '只在当前工作目录生效的规矩。'],
        ['进模型的通道', viaOf(ps.workspace), false, '']]},
    {id:'rules',band:2,label:'它自己积累的规则',status:'ok',
      value:profileState(ps.rules,'还没有积累规则'),
      role:'你纠正它之后，它会把教训写成规则存在这里，下次自动带上——这是它「学会」的方式。',
      edit:'对 Bot 说「以后…」自动写入，也可在「人格与规则」页手改',
      effect:'落盘后下一轮对话即生效。',
      rows:[['它自己积累的规则', profileState(ps.rules,'还没有积累规则'), false, '你纠正它之后，它会把教训写成规则存在这里。'],
        ['进模型的通道', viaOf(ps.rules), false, '']]},
    {id:'skills',band:2,label:'技能',status:'ok',
      value:'我的 '+cnt(sk.l2)+' · 部门 '+cnt(sk.l1)+' · 平台 '+cnt(sk.l0),
      note:(sk.shadowedByL2||[]).length?('有 '+sk.shadowedByL2.length+' 个被你的副本覆盖'):'',
      role:'三层叠加：同名时你自己的版本优先，其次部门共享，最后平台提供的。',
      edit:'左栏「Skills」页添加或复制到我的',
      effect:'平台层与部门层每 60 秒同步一次；你自己的即时生效。',
      rows:(function(){
        const rs=[['我自己的', cnt(sk.l2), false, '同名时你的版本优先。'],
          ['部门共享的', cnt(sk.l1), false, sk.l1===null?'你的部门还没有共享技能库。':''],
          ['平台提供的', cnt(sk.l0), false, '']]
        if((sk.shadowedByL2||[]).length)rs.push(['被你的副本覆盖', sk.shadowedByL2.join('、'), false, ''])
        return rs
      })()},
    {id:'memory',band:2,label:'记忆库',status:memBad?'bad':(memWarn?'warn':'ok'),
      value:v?(v.missing?(v.withVector+'/'+v.total+' 条可按意思召回'):('全部 '+v.total+' 条可召回')):'—',
      role:'跨对话记住事情。开工时被检索出来，干完活新学到的再写回来——所以它既是上游也是下游。',
      edit:'「我的记忆」页增删改，或对话里自然产生',
      effect:'落盘即生效；按意思检索要等索引建好（通常下次同步）。',
      rows:memRows,
      broken:'「记忆功能没接上」时助手完全没有跨对话记忆，请联系管理员；只是索引缺失的话内容没丢，下次同步会补。'},

    // ── 泳道 3：开工时怎么装进去（harness）──────────────────────
    {id:'injectProfile',band:3,label:'配置注入',status:sp.wired===false?'bad':'ok',
      value:sp.via||'—',
      note:'人格与三份约定走这条',
      role:'开工前，平台把人格与三份约定按这条通道交给引擎。通道随引擎不同而不同，这里显示的是你这台实例实测的那条。',
      effect:'每次任务开工时重新装载，所以改完下一轮就带上了。',
      rows:[['注入方式', sp.via||'—', false, '执行机实测，不是文档描述。'],
        ['接线状态', sp.wired===false?'没接上':'已接线', sp.wired===false, sp.wired===false?'请联系管理员。':'']]},
    {id:'injectHead',band:3,label:'对话首部注入',status:managedBad?'warn':'ok',
      value:ch.via||'—',
      note:managedMiss?('托管段落缺 '+managedMiss+' 段'):'托管段落完整',
      role:'平台托管的那几段（记忆怎么读写、你是谁、默认工作方法）走这条通道进入每轮对话，与上面的配置注入是两条不同的路。',
      effect:'每轮对话重新注入；缺了通常下一轮自动补回。',
      rows:(function(){
        const rs=[['注入方式', ch.via||'—', false, '执行机实测。']]
        if(managedRow)rs.push(managedRow)
        if(ch.managedBlockNote)rs.push(['判定口径', '按引擎分别检查', false, ch.managedBlockNote])
        return rs
      })()},
    {id:'loadSkills',band:3,label:'技能装载',status:'ok',
      value:sk.via||'—',
      role:'引擎发现并装载三层技能目录的方式。同名时你自己的副本会盖住平台与部门的那一份。',
      effect:'每次任务开工时重新发现，新装的技能下一轮就能用。',
      rows:[['装载方式', sk.via||'—', false, '执行机实测，不同引擎机制不同。'],
        ['同名遮蔽', (sk.shadowedByL2||[]).length?(sk.shadowedByL2.join('、')):'无', false, '你的个人副本优先级最高。']]},
    {id:'recall',band:3,label:'记忆检索',status:memBad?'bad':(v&&v.missing?'warn':'ok'),
      value:mm.mcpConfigured===false?'没接上':(mm.mcpConfigured===null?'读不到':'已接线'),
      note:v?(v.missing?('有 '+v.missing+' 条按意思检索不到'):'全部可按意思召回'):'',
      role:'干活时助手主动去记忆库检索相关内容，不是把全部记忆塞进对话——所以「记了」和「这次用上了」是两回事。',
      effect:'实时检索，落盘的记忆立刻可被检索到（按意思检索需要索引）。',
      rows:[['检索通道', mm.mcpConfigured===false?'没接上':(mm.mcpConfigured===null?'读不到':'正常'), mm.mcpConfigured===false,
        mm.mcpConfigured===false?'助手现在完全没有跨对话记忆，请联系管理员。':'助手能主动查自己的记忆库。'],
        ['按意思检索', v?(v.missing?(v.withVector+'/'+v.total+' 条可用'):('全部 '+v.total+' 条可用')):'—', Boolean(v&&v.missing),
          (v&&v.missing)?'没建索引的那些，按关键词还能找到，按意思找不到——内容没丢。':'']]},
    {id:'scopes',band:3,label:'飞书权限',status:scopeStatus,
      value:scopeValue,
      note:'决定它能不能真去调接口',
      role:'技能说明它「知道怎么做」，权限决定它「能不能真去调那个接口」。两者缺一都会失败，而且失败长得一模一样，所以放在一起看。',
      effect:'管理员在开发者后台开通后自动生效；需要你重新授权的会主动发卡。',
      rows:scopeRows},

    // ── 泳道 4：跑起来 → 回到你 ─────────────────────────────────
    {id:'engine',band:4,label:'引擎',status:(c.engine&&c.engine.version)?'ok':'mute',
      value:(c.engine&&c.engine.version)||'读不到版本',
      note:(c.engine&&c.engine.runtime==='bwrap')?'跑在独立沙箱里':(c.engine&&c.engine.entry)||'',
      role:'真正跟模型对话的那个程序。上面几环的内容都在开工前交给它。它是第三方封装程序，我们拿不到它最终发给模型的完整内容。',
      rows:[['版本', (c.engine&&c.engine.version)||'读不到', false, '出问题时报给管理员用得上。'],
        ['运行方式', (c.engine&&c.engine.runtime)==='bwrap'?'独立沙箱':((c.engine&&c.engine.runtime)||'—'), false,
          '别人读不到你的文件，你也读不到别人的。']]},
    {id:'tools',band:4,label:'工具调用',status:toolBad?'warn':'ok',
      value:lastTask?((lastTask.turns||0)+' 轮 · '+((lastTask.wallMs||0)/1000).toFixed(1)+' 秒'):'还没有记录',
      note:'最近几次任务的真实耗时',
      role:'引擎干活时会调工具（读写文件、查记忆、发消息、建日程）。调不动多半不是它不会，而是缺权限。',
      rows:toolRows},
    {id:'writeback',band:4,label:'学到的写回去',status:'mech',mech:true,
      value:'任务结束后自动捕获',
      note:'不是每一轮都会产生新记忆',
      role:'一轮活干完，平台会判断这次有没有值得记下来的东西，有就写回你的记忆库。判断不出价值就不写——所以聊了很多但记忆没涨，是正常的。',
      effect:'写入后即时可检索；按意思检索的索引随后补上。',
      rows:[['触发时机','每次任务结束后',false,'由平台这一侧捕获，不依赖引擎自己有没有记忆功能。'],
        ['已积累', v?(v.total+' 条'):'—', false, '在「我的记忆」页可以逐条查看、修改、删除。']]},
    {id:'deliver',band:4,label:'结果发回飞书',status:delBad?'warn':(fr&&fr.total?'ok':'mute'),
      value:delValue,
      note:'最近两周',
      role:'算完不等于你收到。真正的完成是消息送达飞书并拿到回执。',
      rows:delRows,
      broken:'长期成功率偏低时，先看「没跑完的原因」；反复出错请联系管理员。'},
  ]
  RT_EDGES=[
    {from:'editWeb',to:'queue',label:'保存即入队'},
    {from:'queue',to:'sync',label:'等实例来取'},
    {from:'sync',to:'persona',label:'落盘'},
    {from:'sync',to:'agreements',label:'落盘'},
    {from:'sync',to:'workspace',label:'落盘'},
    {from:'sync',to:'rules',label:'落盘'},
    {from:'sync',to:'skills',label:'技能同步腿'},
    {from:'sync',to:'memory',label:'落盘'},
    {from:'editChat',to:'rules',label:'你纠正它，写成规则'},
    {from:'editChat',to:'memory',label:'对话被自动捕获'},
    {from:'editChat',to:'engine',label:'你发的任务'},
    {from:'persona',to:'injectProfile',label:'开工前装载'},
    {from:'agreements',to:'injectProfile',label:'开工前装载'},
    {from:'workspace',to:'injectProfile',label:'开工前装载'},
    {from:'rules',to:'injectProfile',label:'开工前装载'},
    {from:'agreements',to:'injectHead',label:'平台托管段落'},
    {from:'skills',to:'loadSkills',label:'发现三层目录'},
    {from:'memory',to:'recall',label:'可被检索'},
    {from:'injectProfile',to:'engine',label:'进模型'},
    {from:'injectHead',to:'engine',label:'进每轮对话'},
    {from:'loadSkills',to:'engine',label:'可调用'},
    {from:'recall',to:'engine',label:'召回内容'},
    {from:'engine',to:'tools',label:'调用工具'},
    {from:'scopes',to:'tools',label:'决定调不调得动'},
    {from:'engine',to:'writeback',label:'这次学到了什么'},
    {from:'writeback',to:'memory',label:'写回记忆库'},
    {from:'engine',to:'deliver',label:'产出结果'},
  ]
  rtBind();rtRenderBoard();rtRenderList();rtApply()
}

let MEM = null, MEM_SEL = -1, MEM_DRAFT = false, MEM_PENDING = null, MEM_ARCH_OPEN = false
// 冲突判决的界面在途/完成态（v1.37.1）：判决执行要过 10s 队列轮询 + mirror 回推，
// 二三十秒很正常。没有这两个态时，点完按钮到卡片消失之间整卡纹丝不动，
// 用户以为没点上（川哥真机反馈）。busy 从点击瞬间到 op 结算；done 是 5 秒确认横幅。
let MEM_CF_BUSY = null, MEM_CF_DONE = null
let MEM_META = { lifecycle:'long', cognitiveType:'semantic', kind:'fact', pinned:false, expOpen:false }
function memEl(tag, cls, text){ const e=document.createElement(tag); if(cls)e.className=cls; if(text!=null)e.textContent=text; return e }
function memIsMobile(){ const w=innerWidth||document.documentElement.clientWidth||1280; return w<=760 }
// B 的仪表带：四个数字各自把口径说清（旧版侧导航 12 / 状态条 9 条 / 同步 7 份
// 三个数各说各话，用户无从对齐）。「待校准」有待办时变暖色、点击滚到收件箱卡。
function memMetersRender(){
  const box = document.getElementById('memMeters'); if(!box) return
  box.replaceChildren()
  const pages = (MEM && MEM.pages) || []
  const nS = pages.filter(p=>/\\/sessions\\//.test(p.path||'')).length
  const nM = pages.length - nS
  const V = (MEM && MEM.vectors) || null
  const C = (MEM && MEM.conflicts) || null
  const nOpen = ((C && C.open) || []).length
  const nRes = ((C && C.resolved) || []).length
  const meter = (lb, vText, vSmall, nt, opts)=>{
    const m = memEl('div','memmeter'+((opts&&opts.warm)?' warm':''))
    m.append(memEl('div','lb',lb))
    const v = memEl('div','v',vText)
    if(vSmall){ const s=memEl('small',null,vSmall); v.append(s) }
    m.append(v)
    m.append(memEl('div','nt',nt))
    if(opts&&opts.onclick){ m.onclick=opts.onclick; m.title='点击查看' }
    return m
  }
  box.append(meter('记忆条目', String(nM), '', '你教它的 + 它自己攒的'))
  box.append(meter('会话存档', String(nS), '', '自动生成，可随时删'))
  if(V && V.total){
    // missing>0 走暖色：向量是中文语义检索唯一可靠的腿，「有没有索引」等价于
    // 「这条记忆助手还召回得到吗」——这个状态必须显著说出来（v1.13.5 真机故障教训）
    box.append(meter('语义索引', String(V.withVector), '/'+V.total,
      V.missing>0 ? (V.missing+' 条待补，下次同步自动建') : '全部可按意思召回',
      { warm: V.missing>0 }))
  } else {
    box.append(meter('语义索引', '—', '', '暂无数据'))
  }
  const scanBad = C && C.scanOk===false
  box.append(meter('待校准', String(nOpen), '',
    nOpen>0 ? '说法不一致，点这里处理' : (scanBad ? '检测暂不可用' : ('历史已校准 '+nRes+' 项')),
    { warm: nOpen>0, onclick: ()=>{ const t=document.getElementById('memConflicts'); if(t) t.scrollIntoView({behavior:'smooth',block:'center'}) } }))
}
function memTextEqual(actual, expected){
  const a = String(actual||''), e = String(expected||'')
  if(a===e) return true
  const m = /^---\\n([\\s\\S]*?)\\n---\\n?/.exec(a)
  return Boolean(m && /^tier\\s*:/m.test(m[1]) && a.slice(m[0].length)===e)
}
function memBusy(on, text){
  const memSave = document.getElementById('memSaveBtn')
  const memDel = document.getElementById('memDelBtn')
  const memNew = document.getElementById('memNewBtn')
  const profSave = document.getElementById('profSaveBtn')
  const profReset = document.getElementById('profResetBtn')
  if(memSave) memSave.disabled = on || (MEM_SEL < 0 && !MEM_DRAFT)
  if(memDel) memDel.disabled = on || MEM_SEL < 0 || MEM_DRAFT
  if(memNew) memNew.disabled = on
  if(profSave) profSave.disabled = on
  if(profReset) profReset.disabled = on
  const status = document.getElementById('profStatus')
  if(status) status.textContent = text || ''
  const memStatus = document.getElementById('memStatus')
  if(memStatus) memStatus.textContent = text || ''
}
async function memLoad(){
  const r = await fetch('/api/memory'); const d = await r.json().catch(()=>null)
  if(!d || !d.ok) return
  if(MEM_PENDING){
    const done = ((d.ops && d.ops.done) || []).find(x=>x.id===MEM_PENDING.id)
    if(done && !done.ok){
      const label = MEM_PENDING.label
      MEM_PENDING = null; memBusy(false, label+'失败，编辑内容已保留')
      alert(done.error || '保存失败')
      return
    }
    if(done && !MEM_PENDING.doneSeenAt) MEM_PENDING.doneSeenAt = Date.now()
    const verified = done && MEM_PENDING.verify(d.mirror)
    const settled = done && MEM_PENDING.acceptDone && Date.now()-MEM_PENDING.doneSeenAt>=1500
    if(!verified && !settled){
      memBusy(true, MEM_PENDING.label+'中，等待执行机确认…')
      return
    }
    const label = MEM_PENDING.label
    MEM_PENDING = null; memBusy(false, label+'成功')
  }
  MEM = d.mirror
  const list = document.getElementById('memList'); list.replaceChildren()
  const pages = (MEM && MEM.pages) || []
  // 记忆系统健康。判据与措辞都来自执行面 lib/memory-health.mjs（唯一真源），
  // 这一屏只负责显示 —— 不按 engine 猜，也不自己从布尔堆里判。
  const H = (MEM && MEM.health) || null
  const hBox = document.getElementById('memHealth'); hBox.replaceChildren()
  if(H && H.summary){
    // b-warn 是红色系、b-pend 是黄色系（见顶部 CSS 变量），够分四档，不必新增
    const CLS={ok:'badge b-ok',warn:'badge b-pend',error:'badge b-warn',unknown:'badge b-mute'}
    const NAME={ok:'记忆系统正常',warn:'记忆系统需注意',error:'记忆系统异常',unknown:'状态未知'}
    const lv=H.summary.level
    const b=memEl('span',CLS[lv]||'badge b-mute',NAME[lv]||'状态未知')
    b.title=H.summary.text+(H.checkedAt?'（检查于 '+hWhen(H.checkedAt,true)+'）':'')
    hBox.append(b)
  }
  // v1.37.0 混合版：A 的分组清单——记忆条目一张卡、会话存档一张卡（默认只露 1 条，
  // 其余折叠）。行只留「标题 + 固定 + 相对时间」，长期/语义等元数据下沉到编辑窗；
  // 旧版每行三行信息 + 技术路径裸奔，真机实测把 4 条真记忆淹在 5 条同名存档里。
  // （注意：本段身处外层模板字符串，注释里也绝不能出现反引号——会当场截断整页）
  // 只分组不动 MEM.pages 数组——memPick(i) 按原始索引取值。
  const isSession = (p)=>/\\/sessions\\//.test(p.path||'')
  const memIdx=[], archIdx=[]
  pages.forEach((p,i)=>{ (isSession(p)?archIdx:memIdx).push(i) })
  const mkRow = (i)=>{
    const p = pages[i]
    const it = memEl('div','memitem'+(isSession(p)?' arch':''))
    const t = memEl('div','mt')
    // 会话存档的 title 是文件名 slug（机器串），显示成「会话存档 · 日期」，
    // 原 slug 下沉到编辑窗的「来源与同步」里，要查还查得到
    const dm = isSession(p) ? (p.path||'').match(/(\\d{4})-(\\d{2})-(\\d{2})/) : null
    t.append(memEl('span',null, dm ? ('会话存档 · '+dm[2]+'-'+dm[3]) : p.title))
    it.append(t)
    if(p.pinned){ const pin=memEl('span','badge b-pend','固定'); pin.style.flex='none'; it.append(pin) }
    if(p.expired){ const ex=memEl('span','badge b-warn','已到期'); ex.style.flex='none'; it.append(ex) }
    if(p.hasVector===false){
      // 用词要点：内容并没有丢，能看能改。缺的只是「语义索引」——
      // 助手按意思回忆时召回不到它。说成"搜不到"会被当成内容出问题。
      const w = memEl('span','badge b-warn','未建索引'); w.style.flex='none'
      w.title = '这条内容是完整的，你能看也能改。缺的是语义索引：助手按意思回忆时召回不到它，除非你正好提到原文里的词。通常下一次同步会自动补上。'
      it.append(w)
    }
    const when = memEl('span','when', hAgo(p.updatedAt)||'')
    when.title = String(p.updatedAt||'').slice(0,16).replace('T',' ')
    it.append(when)
    it.dataset.idx = i
    it.onclick = ()=>memPick(i)
    return it
  }
  if(!pages.length){
    // 空列表有两种成因完全不同的情况，必须分开说。以前一律写「还没有记忆…多聊几轮」
    // ——于是记忆功能坏掉的用户被指导去多聊，越聊越攒不下，还以为是自己没聊够。
    const broken = H && H.summary && (H.summary.level==='error' || H.summary.level==='warn')
    const card = memEl('div','memgcard')
    card.append(memEl('div','tiny', broken
      ? (H.summary.text+' —— 这不是「还没攒下」，是记忆功能本身有问题，多聊也不会有。已同步给管理员。')
      : '还没有记忆。跟你的助手多聊几轮，或者直接说「记住：…」。'))
    list.append(card)
  }
  if(memIdx.length){
    const gh = memEl('div','memgh')
    const b = memEl('b','','它记住你的事'); gh.append(b, memEl('span',null, memIdx.length+' 条'))
    list.append(gh)
    const card = memEl('div','memgcard')
    memIdx.forEach(i=>card.append(mkRow(i)))
    list.append(card)
  }
  if(archIdx.length){
    const gh = memEl('div','memgh')
    gh.append(memEl('b','','会话存档'), memEl('span',null, archIdx.length+' 份 · 助手自动生成的对话要点'))
    const card = memEl('div','memgcard'+(MEM_ARCH_OPEN?' memarch-open':''))
    if(archIdx.length>1){
      const fold = memEl('span','fold', MEM_ARCH_OPEN?'收起':'展开')
      fold.onclick = ()=>{ MEM_ARCH_OPEN=!MEM_ARCH_OPEN; card.classList.toggle('memarch-open',MEM_ARCH_OPEN); fold.textContent=MEM_ARCH_OPEN?'收起':'展开' }
      gh.append(fold)
    }
    list.append(gh)
    card.append(mkRow(archIdx[0]))
    if(archIdx.length>1){
      const extra = memEl('div','memarchx')
      archIdx.slice(1).forEach(i=>extra.append(mkRow(i)))
      card.append(extra)
    }
    list.append(card)
  }
  // 数据新鲜度：这一屏是执行机推上来的**快照**，不是实时查询。
  // 不说清楚的话，看到的数字可能是十几分钟前的，而用户会当成现状去判断
  // ——修好了以为没修好、坏了以为还好，两个方向都会错。
  const freshBox = document.getElementById('memFresh'); freshBox.replaceChildren()
  if(MEM && MEM.generatedAt){
    const ageMin = Math.max(0, Math.round((Date.now() - Date.parse(MEM.generatedAt)) / 60000))
    const stale = ageMin >= 20
    const f = memEl('span', stale ? 'badge b-warn' : 'badge b-mute',
      ageMin < 1 ? '刚刚更新' : ('数据更新于 ' + ageMin + ' 分钟前'))
    f.title = '这一屏是执行机定期推上来的快照，不是实时查询。'
      + (stale ? '已经有一会儿没更新了——你刚做的改动可能还没反映到这里。' : '')
    freshBox.append(f)
  }
  memMetersRender()
  const pend = document.getElementById('memPend'); pend.replaceChildren()
  const po = (d.ops && d.ops.pending) || []
  const dn = ((d.ops && d.ops.done) || []).filter(x=>!x.ok)
  if(po.length) pend.append(memEl('span','badge b-pend', po.length+' 个改动待下发（通常十几秒）'))
  dn.slice(0,3).forEach(x=>pend.append(memEl('span','badge b-warn',(x.path||'')+' 失败：'+(x.error||''))))
  profRender()
  const q = document.getElementById('memQuar'); q.replaceChildren()
  const qs = (MEM && MEM.quarantined) || []
  if(qs.length){
    const h = memEl('div','sect-t'); h.innerHTML = ${JSON.stringify(I.shield)}
    h.append(memEl('span',null,'隐私卡口拦截（未进入记忆库）'))
    h.style.marginTop='16px'
    q.append(h)
    q.append(memEl('p','tiny sect-d','以下内容命中敏感词被拦在执行机，没有同步进记忆。如属误拦请联系管理员。'))
    qs.forEach(x=>{ q.append(memEl('div','tiny mono','· '+x.path+'（命中：'+(x.hit||[]).join('、')+'）')) })
  }
  memConflictsRender()
  memSyncRender()
  if(!MEM_DRAFT && MEM_SEL>=0 && MEM_SEL<pages.length) memPick(MEM_SEL)
}
// ── 记忆校准（H-D3）：SOUL.md 与长期记忆对同一件事说法不一致时，请用户仲裁。
// 判决下发执行机：赢家版本写进输家载体（两处改一致），输家原文留档可查。
// scanOk=false 必须显式说「检测暂不可用」——那不是「无冲突」（故障不得伪装成正常）。
function memConflictsRender(){
  const box = document.getElementById('memConflicts'); if(!box) return
  box.replaceChildren()
  const C = MEM && MEM.conflicts
  if(!C) return
  const open = C.open || []
  const resolved = C.resolved || []
  if(MEM_CF_DONE && Date.now() > MEM_CF_DONE.until) MEM_CF_DONE = null
  // 判决完成后的 5 秒确认横幅：从「正在校准…」直接跳到卡片消失太突兀，
  // 用户不确定刚才那下算不算数
  if(MEM_CF_DONE){
    const d = memEl('div','memcf-done',
      MEM_CF_DONE.choice==='dismiss'
        ? '已忽略，这条不再提示。'
        : '已校准，两处说法已改成一致；被替换的原文在「已校准」历史里留档。')
    box.append(d)
  }
  if(!open.length && !resolved.length && C.scanOk) return
  if(!C.scanOk){
    const w = memEl('span','badge b-warn','冲突检测暂不可用')
    w.title = (C.error||'') + (C.lastOkScanAt ? ('；上次成功检测：'+hWhen(C.lastOkScanAt,true)) : '')
    const wrap = memEl('div',null); wrap.style.margin='0 0 10px'; wrap.append(w)
    wrap.append(memEl('span','tiny',' 稍后会自动重试；这不代表没有冲突。'))
    box.append(wrap)
  }
  // C 的收件箱形态：暖色外框 + 半透明内芯 + 两版本并排 + pill 按钮。
  // 位置已提到仪表带下方首屏内——它是全页唯一要用户做决定的东西。
  open.forEach((c,ci)=>{
    const cf = memEl('div','memcf')
    const inner = memEl('div','inner')
    inner.append(memEl('div','cap','需要你确认 · '+(ci+1)+'/'+open.length))
    inner.append(memEl('p','q',(c.topic||'同一件事两处说法不一致')+'：'))
    const vs = memEl('div','vs')
    const side = (srcLabel, excerpt)=>{
      const s = memEl('div',null)
      s.append(memEl('div','src',srcLabel))
      s.append(memEl('div','ex',excerpt||''))
      return s
    }
    const memWhen = c.memory && c.memory.updatedAt ? ('（更新于 '+hAgo(c.memory.updatedAt)+'）') : ''
    vs.append(side('长期记忆里'+memWhen+' · '+(c.memory&&c.memory.path||''), c.memory&&c.memory.excerpt))
    vs.append(side('人格设定 SOUL.md 里', c.soul&&c.soul.excerpt))
    inner.append(vs)
    const busyHere = MEM_CF_BUSY && MEM_CF_BUSY.id === c.id
    const busyElse = (MEM_CF_BUSY && MEM_CF_BUSY.id !== c.id) || Boolean(MEM_PENDING)
    if(busyHere){
      // 在途态替换按钮区：判决要过队列下发 + 执行机写回 + 快照回推，二三十秒正常
      const prog = memEl('div','prog')
      const sp = memEl('span','spin'); prog.append(sp)
      prog.append(memEl('span',null, MEM_CF_BUSY.choice==='dismiss'
        ? ' 正在忽略这条…'
        : ' 正在校准：写回两处并等执行机确认，通常二三十秒。完成后这张卡会自动消失，你可以先做别的。'))
      inner.append(prog)
    } else {
      const btns = memEl('div',null)
      btns.style.cssText='display:flex;gap:8px;flex-wrap:wrap;align-items:center'
      const mk=(label,cls,fn)=>{
        const b=memEl('button',cls,label); b.onclick=fn
        if(busyElse){ b.disabled=true; b.title='有一个改动正在下发，等它完成再操作' }
        return b
      }
      btns.append(mk('以记忆为准','btn sm',()=>memResolve(c,'memory')))
      btns.append(mk('以 SOUL.md 为准','btn sm ghost',()=>memResolve(c,'soul')))
      btns.append(mk('都不对，我来写','btn sm ghost',()=>{
        const v = prompt('输入正确的说法（两处都会改成这个）：', c.memory&&c.memory.excerpt||'')
        if(v && v.trim()) memResolve(c,'custom',v.trim())
      }))
      btns.append(mk('不是冲突，忽略','btn sm ghost',()=>memResolve(c,'dismiss')))
      if(c.detectedAt){ const dt = memEl('span','tiny','发现于 '+hAgo(c.detectedAt)); dt.style.opacity='.65'; btns.append(dt) }
      inner.append(btns)
    }
    cf.append(inner)
    box.append(cf)
  })
  if(resolved.length){
    const d = document.createElement('details'); d.style.margin='0 0 10px'
    const s = document.createElement('summary'); s.className='tiny'; s.style.cursor='pointer'
    s.textContent = '已校准 '+resolved.length+' 项（被替换的原文有留档）'
    d.append(s)
    const CN = {memory:'以记忆为准', soul:'以 SOUL.md 为准', custom:'手动改写', dismiss:'忽略'}
    resolved.forEach(r=>{
      d.append(memEl('div','tiny mono','· '+(r.topic||r.id)+' — '+(CN[r.choice]||r.choice)
        +(r.decidedAt ? ('  '+String(r.decidedAt).slice(5,16).replace('T',' ')) : '')))
    })
    box.append(d)
  }
}
function memResolve(c, choice, custom){
  if(MEM_PENDING || MEM_CF_BUSY) return
  const body = {action:'resolve-conflict', conflictId:c.id, choice}
  if(choice==='custom') body.custom = custom
  const LB = {memory:'按记忆校准', soul:'按 SOUL.md 校准', custom:'按你的版本校准', dismiss:'忽略该冲突'}
  // 点击瞬间先进入在途态再发请求——反馈不能等 fetch 往返
  MEM_CF_BUSY = { id:c.id, choice }
  memConflictsRender()
  memOp(body,{
    label: LB[choice]||'校准',
    acceptDone:true,
    verify:(mirror)=>{ const cf=mirror&&mirror.conflicts; return Boolean(cf && !(cf.open||[]).some(x=>x.id===c.id)) },
  }).then((ok)=>{
    const was = MEM_CF_BUSY; MEM_CF_BUSY = null
    if(ok && was){
      MEM_CF_DONE = { choice:was.choice, until:Date.now()+5000 }
      setTimeout(memConflictsRender, 5300)
    }
    memConflictsRender()
    memMetersRender()
  })
}
// 同步账本：助手自己攒的记忆是怎么进到这个库里来的。
// 没有这块时，用户看到「它没记住我说的话」完全无从判断是没同步、被卡口拦了，
// 还是同步了但没索引到（后者看上面的「检索索引」徽标）。
function memSyncRender(){
  const box = document.getElementById('memSync'); if(!box) return
  box.replaceChildren()
  const L = MEM && MEM.syncLedger
  if(!L) return
  const h = memEl('div','sect-t'); h.append(memEl('span',null,'同步记录')); h.style.marginTop='16px'
  box.append(h)
  const when = L.lastSyncAt ? String(L.lastSyncAt).slice(0,16).replace('T',' ') : '还没同步过'
  box.append(memEl('p','tiny sect-d',
    '助手在对话里攒下的记忆会定期同步进这个库。上次同步：'+when+
    '；已同步 '+L.synced+' 份，被隐私卡口拦下 '+L.quarantined+' 份。'))
  const rec = L.recent || []
  if(rec.length){
    const d = document.createElement('details'); d.style.marginTop='6px'
    const s = document.createElement('summary')
    s.className='tiny'; s.style.cursor='pointer'
    s.textContent = '看最近同步的 '+rec.length+' 份'
    d.append(s)
    rec.forEach(x=>{
      d.append(memEl('div','tiny mono','· '+x.path+(x.at ? '  '+String(x.at).slice(5,16).replace('T',' ') : '')))
    })
    box.append(d)
  }
}
// 编辑窗的元数据圆片（生命周期 / 类别 / 认知 / 固定 / 到期）。
// 旧版是 4 个下拉 + 2 个勾选常驻一整行；圆片把同一组能力压进一行流式排布，
// 功能全集不减（memSave 读的就是 MEM_META + 到期输入框）。
function memMetaRender(){
  const box = document.getElementById('memMetaOpts'); if(!box) return
  box.replaceChildren()
  const disabled = MEM_SEL < 0 && !MEM_DRAFT
  box.className = 'mopts' + (disabled ? ' dis' : '')
  const opt = (label, on, fn, title)=>{
    const o = memEl('span','mopt'+(on?' on':''), label)
    if(title) o.title = title
    o.onclick = fn
    return o
  }
  const LIFE=[['short','短期'],['mid','中期'],['long','长期']]
  const COG=[['episodic','情景'],['semantic','语义']]
  const KIND=[['fact','事实'],['rule','规则'],['decision','决策'],['gotcha','踩坑']]
  // H-0065：新建时默认「自动」档（三个分类字段都空 = 保存后由 AI 判断，
  // 结果带 AI 分类徽章，随时可改）。编辑既有记忆不提供自动档——显式提交
  // 即人工确认，自动路径从此不再覆盖。
  const autoOn = MEM_DRAFT && !MEM_META.lifecycle && !MEM_META.cognitiveType && !MEM_META.kind
  if(MEM_DRAFT){
    box.append(opt('AI 自动', autoOn, ()=>{ MEM_META.lifecycle=''; MEM_META.cognitiveType=''; MEM_META.kind=''; memMetaRender() }, '保存后由 AI 判断保留期/类型/类别，拿不准时会用保守默认；之后随时可手动改'))
  }
  box.append(memEl('span','mlb','保留'))
  LIFE.forEach(([v,l])=>box.append(opt(l, MEM_META.lifecycle===v, ()=>{ MEM_META.lifecycle=v; if(MEM_DRAFT){ MEM_META.cognitiveType=MEM_META.cognitiveType||'semantic'; MEM_META.kind=MEM_META.kind||'fact' } memMetaRender() }, '这条记忆保留多久')))
  box.append(memEl('span','mlb','类型'))
  COG.forEach(([v,l])=>box.append(opt(l, MEM_META.cognitiveType===v, ()=>{ MEM_META.cognitiveType=v; if(MEM_DRAFT){ MEM_META.lifecycle=MEM_META.lifecycle||'long'; MEM_META.kind=MEM_META.kind||'fact' } memMetaRender() }, '情景=具体经历；语义=一般知识')))
  box.append(memEl('span','mlb','类别'))
  KIND.forEach(([v,l])=>box.append(opt(l, MEM_META.kind===v, ()=>{ MEM_META.kind=v; if(MEM_DRAFT){ MEM_META.lifecycle=MEM_META.lifecycle||'long'; MEM_META.cognitiveType=MEM_META.cognitiveType||'semantic' } memMetaRender() })))
  box.append(memEl('span','mlb',''))
  box.append(opt('固定不清理', MEM_META.pinned, ()=>{ MEM_META.pinned=!MEM_META.pinned; memMetaRender() }, '固定后不参与自动清理'))
  const expOn = MEM_META.expOpen
  const g = memEl('span','mopt'+(expOn?' on':' ghost'), expOn?'到期时间 ×':'+ 设到期时间')
  g.onclick = ()=>{
    MEM_META.expOpen = !MEM_META.expOpen
    if(!MEM_META.expOpen){ document.getElementById('memExpires').value=''; document.getElementById('memAutoExpire').checked=false }
    document.getElementById('memExpRow').style.display = MEM_META.expOpen?'flex':'none'
    memMetaRender()
  }
  box.append(g)
}
function memPick(i){
  MEM_DRAFT = false
  MEM_SEL = i
  const p = MEM.pages[i]; if(!p) return
  const title=document.getElementById('memTitle'); title.hidden=true; title.value=''
  const label=document.getElementById('memDT'); label.hidden=false; label.textContent = p.title || p.path
  const db = document.getElementById('memDTbadges'); db.replaceChildren()
  if(p.pinned) db.append(memEl('span','badge b-pend','固定'))
  if(p.expired) db.append(memEl('span','badge b-warn','已到期'))
  // H-0065 分类来源徽章：AI 分的标出来（带置信度），让「谁定的分类」可见
  if(p.classifySource==='auto'){
    const b=memEl('span','badge b-ok','AI 分类')
    if(p.classifyConfidence!=null) b.title='AI 自动分类，置信度 '+Math.round(p.classifyConfidence*100)+'%；改动任一分类项即转为手动'
    db.append(b)
  } else if(p.classifySource==='manual'){
    db.append(memEl('span','badge','手动分类'))
  }
  document.getElementById('memPath').textContent =
    (p.note ? p.note+'  —  ' : '') + (/\\/sessions\\//.test(p.path||'') ? '会话存档 · 自动生成' : '记忆条目')
    + (p.updatedAt ? (' · 更新于 '+hAgo(p.updatedAt)) : '')
  const ta = document.getElementById('memBody'); ta.value = p.content; ta.disabled = false
  MEM_META = {
    lifecycle: p.lifecycle||'long',
    cognitiveType: p.cognitiveType||'semantic',
    kind: p.kind||'fact',
    pinned: Boolean(p.pinned),
    expOpen: Boolean(p.expiresAt),
  }
  document.getElementById('memAutoExpire').checked = Boolean(p.autoExpire)
  document.getElementById('memExpires').value = p.expiresAt ? new Date(p.expiresAt).toISOString().slice(0,16) : ''
  document.getElementById('memExpRow').style.display = MEM_META.expOpen ? 'flex' : 'none'
  memMetaRender()
  const rt=[]
  if(p.createdAt) rt.push('创建 '+String(p.createdAt).slice(0,16).replace('T',' '))
  if(p.lastAccessedAt) rt.push('最近使用 '+String(p.lastAccessedAt).slice(0,16).replace('T',' '))
  rt.push('被使用 '+Number(p.accessCount||0)+' 次')
  document.getElementById('memRuntimeMeta').textContent=rt.join(' · ')
  document.getElementById('memSrc').textContent = p.workspace+'/'+p.project+' · '+p.path
    + (p.updatedAt ? (' · '+String(p.updatedAt).slice(0,16).replace('T',' ')+' 同步') : '')
  document.getElementById('memSaveBtn').disabled = Boolean(MEM_PENDING)
  document.getElementById('memSaveBtn').textContent = '保存修改'
  document.getElementById('memDelBtn').hidden = false
  document.getElementById('memDelBtn').disabled = Boolean(MEM_PENDING)
  document.querySelectorAll('#memList .memitem').forEach((e)=>{ e.classList.toggle('on', Number(e.dataset.idx)===i) })
  // 手机端：编辑窗以底部弹层弹出——旧版点了条目页面纹丝不动（编辑器在首屏外），
  // 用户以为没反应。桌面端 .open 无副作用（媒体查询外 memdwrap 恒为 sticky 常驻）。
  if(memIsMobile()) document.getElementById('memDwrap').classList.add('open')
}
function memNew(){
  if(MEM_PENDING) return
  MEM_DRAFT = true; MEM_SEL = -1
  document.querySelectorAll('#memList .memitem').forEach((e)=>e.classList.remove('on'))
  const label=document.getElementById('memDT'); label.hidden=true
  const title=document.getElementById('memTitle'); title.hidden=false; title.value=''; title.focus()
  document.getElementById('memDTbadges').replaceChildren()
  document.getElementById('memPath').textContent='新建一条由你主动维护的长期记忆；保存后会写入当前 Bot 的隔离记忆库。'
  const ta=document.getElementById('memBody'); ta.value=''; ta.disabled=false
  MEM_META={lifecycle:'',cognitiveType:'',kind:'',pinned:false,expOpen:false}
  document.getElementById('memAutoExpire').checked=false
  document.getElementById('memExpires').value=''
  document.getElementById('memExpRow').style.display='none'
  document.getElementById('memRuntimeMeta').textContent='创建后，助手会在后续任务中按语义召回这条内容。不选分类时由 AI 自动判断，保存后可随时修改。'
  document.getElementById('memSrc').textContent='default/main · 安全路径由平台生成'
  document.getElementById('memSaveBtn').textContent='创建记忆'
  document.getElementById('memSaveBtn').disabled=false
  document.getElementById('memDelBtn').hidden=true
  memMetaRender()
  if(memIsMobile()) document.getElementById('memDwrap').classList.add('open')
}
async function memOp(body, options){
  if(MEM_PENDING) return false
  const r = await fetch('/api/memory-op',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  const d = await r.json().catch(()=>({}))
  if(!d.ok){ alert(d.error||'操作失败'); return false }
  if(options && options.onQueued) options.onQueued(d)
  if(options && options.applyLocal) options.applyLocal()
  MEM_PENDING = {
    id:d.id,
    label:(options&&options.label)||'保存',
    verify:(options&&options.verify)||(()=>true),
    acceptDone:Boolean(options&&options.acceptDone),
    doneSeenAt:0,
  }
  memBusy(true, MEM_PENDING.label+'中，等待执行机确认…')
  for(let i=0;i<120 && MEM_PENDING;i++){
    await new Promise(resolve=>setTimeout(resolve,1500))
    await memLoad()
  }
  if(MEM_PENDING) memBusy(true, '仍在排队，页面会继续自动核对；请勿重复提交')
  return !MEM_PENDING
}
async function memSave(){
  const p = MEM && MEM.pages[MEM_SEL]
  if(!p && !MEM_DRAFT) return
  const content = document.getElementById('memBody').value
  const lifecycle=MEM_META.lifecycle
  const cognitiveType=MEM_META.cognitiveType
  const memoryKind=MEM_META.kind
  const pinned=MEM_META.pinned
  const autoExpire=document.getElementById('memAutoExpire').checked
  const rawExpires=MEM_META.expOpen ? document.getElementById('memExpires').value : ''
  const expiresAt=rawExpires ? new Date(rawExpires).toISOString() : null
  const tier={short:'working',mid:'episodic',long:'semantic'}[lifecycle]||'semantic'
  if(MEM_DRAFT){
    const title=document.getElementById('memTitle').value.trim()
    if(!title){ alert('请先填写记忆标题'); return }
    if(!content.trim()){ alert('请填写要记住的内容'); return }
    let createdPath=''
    const expected='# '+title+'\\n\\n'+content.trim()+'\\n'
    // H-0065 自动档：三个分类字段都空 → 一个都不提交（tier 也不带），
    // 执行面据「无显式字段」触发 AI 分类。带上任何一个都算人工定档。
    const createPayload={action:'create',title,content,pinned,expiresAt,autoExpire}
    if(lifecycle||cognitiveType||memoryKind){
      createPayload.tier=tier
      if(lifecycle) createPayload.lifecycle=lifecycle
      if(cognitiveType) createPayload.cognitiveType=cognitiveType
      if(memoryKind) createPayload.memoryKind=memoryKind
    }
    const ok=await memOp(createPayload,{
      label:'创建记忆',
      onQueued:(d)=>{ createdPath=d.path||'' },
      verify:(mirror)=>Boolean(createdPath&&(mirror&&mirror.pages||[]).some(x=>x.path===createdPath&&memTextEqual(x.content,expected))),
    })
    if(ok){
      MEM_DRAFT=false
      const i=((MEM&&MEM.pages)||[]).findIndex(x=>x.path===createdPath)
      if(i>=0) memPick(i)
    }
    return
  }
  await memOp({action:'edit',path:p.path,workspace:p.workspace,project:p.project,content,pinned,tier,lifecycle,cognitiveType,memoryKind,expiresAt,autoExpire},{
    label:'保存记忆',
    applyLocal:()=>{ Object.assign(p,{content,pinned,tier,lifecycle,cognitiveType,kind:memoryKind,expiresAt,autoExpire}) },
    verify:(mirror)=>Boolean((mirror&&mirror.pages||[]).some(x=>x.path===p.path&&x.workspace===p.workspace&&x.project===p.project&&memTextEqual(x.content,content)&&x.lifecycle===lifecycle&&x.cognitiveType===cognitiveType&&x.kind===memoryKind&&Boolean(x.pinned)===pinned)),
  })
}
function memDel(){
  const p = MEM && MEM.pages[MEM_SEL]; if(!p || MEM_DRAFT) return
  if(!confirm('确认删除「'+p.title+'」？执行机侧有 git 快照可由管理员找回。')) return
  memOp({action:'delete',path:p.path,workspace:p.workspace,project:p.project},{
    label:'删除记忆',
    applyLocal:()=>{
      MEM.pages.splice(MEM_SEL,1); MEM_SEL=-1
      const ta=document.getElementById('memBody'); ta.value=''; ta.disabled=true
      document.getElementById('memDT').textContent='先选一条'
      document.getElementById('memDTbadges').replaceChildren()
      document.getElementById('memPath').textContent='从左侧选择任一条目查看与编辑'
      document.getElementById('memSrc').textContent=''
      document.getElementById('memRuntimeMeta').textContent=''
      memMetaRender()
      document.getElementById('memDwrap').classList.remove('open')
    },
    verify:(mirror)=>!(mirror&&mirror.pages||[]).some(x=>x.path===p.path&&x.workspace===p.workspace&&x.project===p.project),
  })
}
// ── 助手配置文件（SOUL.md + 两个 AGENTS.md）────────────────────
let PROF_SEL = 'soul'
function profList(){ return (MEM && MEM.profiles) || [] }
function profRender(){
  const list = profList()
  const tabs = document.getElementById('profTabs'); tabs.replaceChildren()
  if(!list.length){
    tabs.append(memEl('span','tiny','配置文件尚未就绪（首次与助手对话后自动创建）'))
    return
  }
  if(!list.some(f=>f.key===PROF_SEL)) PROF_SEL = list[0].key
  list.forEach(f=>{
    const b = memEl('button','btn sm'+(f.key===PROF_SEL?'':' ghost'), f.label)
    b.onclick = ()=>{ PROF_SEL = f.key; profRender() }
    tabs.append(b)
  })
  const cur = list.find(f=>f.key===PROF_SEL)
  if(!cur) return
  const d = document.getElementById('profDesc'); d.replaceChildren()
  d.append(memEl('span',null,cur.desc))
  const sc = memEl('span','badge b-mute',cur.scope); sc.style.marginLeft='6px'
  d.append(sc)
  document.getElementById('profPath').textContent = '~/'+cur.rel + (cur.exists?'':'（尚未创建）')
  const ta = document.getElementById('profBody')
  if(document.activeElement !== ta) ta.value = cur.content || ''
}
function profSave(){
  const cur = profList().find(f=>f.key===PROF_SEL); if(!cur) return
  const content = document.getElementById('profBody').value
  memOp({action:'profile',profileKey:cur.key,content},{
    label:'保存配置',
    applyLocal:()=>{ cur.content=content; cur.exists=true },
    verify:(mirror)=>Boolean((mirror&&mirror.profiles||[]).some(x=>x.key===cur.key&&x.content===content)),
  })
}
function profReset(){
  const cur = profList().find(f=>f.key===PROF_SEL); if(!cur) return
  if(!confirm('把「'+cur.label+'」恢复成默认模板？\\n当前内容会先备份成 '+cur.rel+'.bak')) return
  const before = MEM && MEM.generatedAt
  memOp({action:'profile-reset',profileKey:cur.key},{
    label:'恢复默认',
    acceptDone:true,
    verify:(mirror)=>Boolean(mirror && (mirror.generatedAt!==before || (mirror.profiles||[]).some(x=>x.key===cur.key&&x.content!==cur.content))),
  })
}
// 手机端弹层：点遮罩空白处收起（编辑窗本体的点击不冒泡关闭）
;(function(){
  const dw = document.getElementById('memDwrap')
  if(dw) dw.addEventListener('click', (e)=>{ if(e.target===dw) dw.classList.remove('open') })
})()
memMetaRender()
memLoad(); setInterval(memLoad, 45000)
rtLoad()
`

function engineModePanel(appId, grok=false, version=null) {
  const id = grok ? 'grok' : 'agy'
  return `<div id="${id}-engine" data-app="${escapeHtml(appId)}" style="padding:12px 0;border-bottom:1px solid var(--line)">
    <div style="display:flex;align-items:center;flex-wrap:wrap;gap:8px">
      <label for="${id}-mode"><b>${grok ? "Grok Build " : ""}执行模式</b></label>
      <select id="${id}-mode" class="in" style="width:auto;max-width:100%" disabled>
        <option value="default">Default · ${grok ? "CLI 默认权限" : "逐次确认"}</option>
        <option value="accept-edits">Accept Edits · 自动编辑</option>
        <option value="plan">Plan · 先做计划</option>
        <option value="turbo">Turbo · 自动执行</option>
      </select>
      <button type="button" id="${id}-save-mode" class="btn sm" disabled>保存模式</button>
    </div>
    <p class="tiny" id="${id}-mode-help"></p>
    <p class="tiny" role="status" id="${id}-mode-status">正在读取当前模式…</p>
    <p class="tiny">与飞书私聊同步，从下次任务生效。发送 <code>/mode</code> 查看或切换，例如 <code>/mode accept-edits</code>。</p>
    ${grok ? `<p class="tiny">仅本人私聊生效。命令行无人值守，需要人工确认的操作可能被拒绝。</p>
    <p class="tiny">Grok CLI · ${version ? '当前 ' + escapeHtml(version.current) + ' · 检测到 ' + escapeHtml(version.latest || '未知') : '等待站点上报'}
    ${version?.checkedAt ? ' · 上次检查 ' + new Date(version.checkedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}) : ''}
    · 共享版本由管理员统一更新</p>` : `    <div style="display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:14px">
      <b>Antigravity CLI</b>
      <span class="mono" id="agy-versions">正在读取版本…</span>
      <button type="button" id="agy-update" class="btn ghost sm" disabled>立即更新</button>
    </div>
    <p class="tiny" id="agy-update-status" role="status"></p>
    <p class="tiny">系统自动检测新版，点击确认后才会安装。<span id="agy-update-time"></span></p>
`}
  </div>`
}

function engineModeScript(grok=false) {
  const id = grok ? 'grok' : 'agy'
  return `
;(function () {
  const panel = document.getElementById('${id}-engine')
  if (!panel) return
  const field = id => document.getElementById('${id}-' + id)
  const mode = field('mode'), save = field('save-mode'), update = field('update')
  const help = field('mode-help'), feedback = field('mode-status'), status = field('update-status')
  const hints = {
    'default':'编辑工作区文件或执行命令前按权限规则确认。',
    'accept-edits':'允许自动编辑工作区文件。执行命令仍按权限规则确认。',
    'plan':'先分析需求并拟定计划，适合在改动前核对方案。',
    'turbo':'Turbo 自动允许工具、工作流和已授权的飞书操作，包括添加协作者等高风险操作，不再逐项确认。可能执行命令、修改或删除文件。'
  }
  ${grok ? "hints.default='使用 Grok CLI 默认权限。'; hints['accept-edits']='自动接受工作区编辑，其他操作遵循 CLI 权限。'" : ''}
  let view = null, busy = false, dirty = false
  function controls() {
    mode.disabled = busy || !view
    save.disabled = mode.disabled || !dirty
    if (update) update.disabled = busy || !view?.canUpdate
    help.textContent = view ? hints[mode.value] : ''
    help.style.color = mode.value === 'turbo' ? 'var(--warn-fg)' : ''
  }
  function render(result, op) {
    view = result
    if (!dirty || op === 'mode' || mode.value === view.mode) {
      mode.value = view.mode
      dirty = false
    }
    const current = Array.from(mode.options).find(opt => opt.value === view.mode)
    feedback.textContent = (op === 'mode' ? '已保存，' : '') + '当前模式为 ' + current.textContent +
      (dirty ? '。所选模式尚未保存。' : '')
    if (!update) return
    const r = view.report
    field('versions').textContent = r ? '当前 ' + (r.current || '未知') + ' · 最新 ' + (r.latest || '未知') : '等待版本上报'
    field('update-time').textContent = r ? '上次检测 ' + new Date(r.checkedAt).toLocaleString('zh-CN') : ''
    update.textContent = view.pending ? '等待更新完成' : '立即更新'
    if (view.pending) status.textContent = (r?.status === 'updating' ? '正在更新至 ' : '已提交更新至 ') + view.pending + (view.stale ? '，等待新的状态上报。' : '。')
    else if (!r) status.textContent = '尚未收到执行端的自动检测结果。'
    else if (view.stale) status.textContent = '版本信息已过期，请等待下一次自动检测。'
    else if (r.status === 'error') status.textContent = r.message || '更新或检测失败，请等待下一次自动检测。'
    else if (r.status === 'checking') status.textContent = '正在检测新版本…'
    else if (r.status === 'updating') status.textContent = '正在更新…'
    else status.textContent = view.canUpdate ? '发现新版本。' : r.status === 'success' ? '更新完成。' : '已是最新版本。'
  }
  async function send(body) {
    if (busy) return
    busy = true
    controls()
    try {
      const r = await api('${grok ? '/api/grok/mode' : '/api/antigravity/engine'}',{appId:panel.dataset.app,...body})
      if (!r.ok) throw Error(r.error || '读取失败')
      render(r,body.op)
    } catch (err) {
      view = null
      feedback.textContent = err.message + '，请刷新后核对。'
      if (status) status.textContent = '暂时无法确认版本状态。'
    } finally {
      busy = false
      controls()
    }
  }
  mode.onchange = () => { dirty = mode.value !== view.mode; render(view,'get'); controls() }
  save.onclick = () => {
    const body = {op:'mode',mode:mode.value}
    if (body.mode === 'turbo') {
      if (!window.confirm('为当前助手开启 Turbo？' + hints.turbo + '此设置将持续生效，直到你切换模式。')) return
      body.confirmTurbo = true
    }
    send(body)
  }
  if (update) update.onclick = () => {
    if (!view?.canUpdate) return
    const version = view.report.latest
    if (window.confirm('确认更新 Antigravity CLI 至 ' + version + '？')) send({op:'update',version})
  }
  send({op:'get'})
  setInterval(() => { if (!document.hidden && document.activeElement !== mode) send({op:'get'}) },15000)
})()
`
}

function agyConsolePanel(catalog, preference, ready, active, appId) {
  const date = stamp => new Intl.DateTimeFormat('zh-CN', { timeZone:'Asia/Shanghai', month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit', hour12:false }).format(stamp)
  const labels = { 'Gemini Models':'Gemini', 'Claude and GPT models':'Claude 和 GPT', 'Weekly Limit Remaining':'每周额度', 'Five Hour Limit Remaining':'五小时额度' }
  const label = name => escapeHtml(Object.hasOwn(labels,name) ? labels[name] : name)
  const offered = ready ? catalog.models.filter(m => m.id.startsWith('gemini-')) : catalog.models
  const saved = offered.some(m => m.id === preference)
  const groups = catalog.quota.map(g => `<div style="flex:1;min-width:14rem">
    <b>${label(g.label)}</b>${g.buckets.map(b => {
      const percent = new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:1}).format(b.remaining)
      return `<div style="margin:.55rem 0"><div>${label(b.label)} · 剩余 ${percent}</div><progress max="1" value="${b.remaining}" aria-label="${label(g.label)} ${label(b.label)}" style="width:100%;accent-color:var(--accent)"></progress>${b.resetAt ? '<div class="tiny">重置时间 '+date(b.resetAt)+'（北京时间）</div>' : ''}</div>`
    }).join('')}</div>`).join('')
  return `<details open id="agy-console" style="margin:1rem 0"><summary><strong>Antigravity 控制台</strong></summary>
    ${ready ? engineModePanel(appId) : ''}
    <div id="agy-read-state">
    <div class="tiny" style="margin:.5rem 0">北京时间 · 模型目录 ${date(catalog.modelsAt || catalog.checkedAt)} · 额度 ${date(catalog.quotaAt || catalog.checkedAt)}${catalog.stale ? ' · 请在下方「在本页操作」查询模型以更新目录' : ''}</div>
    <details open><summary>模型与设置</summary>
      <label for="agy-pref">本助手的 Antigravity 模型</label>
      <select class="in" id="agy-pref" data-active="${active?'1':'0'}" ${catalog.stale ? 'disabled' : ''}>
        <option value="">跟随官方默认</option>${offered.map(m => `<option value="${escapeHtml(m.id)}" ${m.id === preference ? 'selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}
      </select> <button class="btn ghost sm" type="button" onclick="saveAgyPreference(this)" ${catalog.stale ? 'disabled' : ''}>保存模型偏好</button>
      <p class="tiny" id="agy-pref-status" role="status">${preference && !saved ? '请从本助手可用的模型中重新选择。' : active ? '保存后从本助手的下一次任务生效。' : ready ? '模型偏好保存在本助手。选择上方 Antigravity 后生效。' : '偏好仅保存在本助手，启用引擎前继续使用当前模型。'}</p>
    </details>
    <details open><summary>账户额度 <code>/usage</code></summary>
      <div style="display:flex;gap:1.5rem;flex-wrap:wrap;margin:.75rem 0">${groups}</div>
    </details>
    </div>
    <details><summary>原生命令与设置</summary>
      <p class="tiny">在本页查询模型或额度后，总览会自动更新。</p>
      <a class="btn ghost sm" href="https://agy-seat-01.kidshub.cn:8443/cli-console/" target="_blank" rel="noopener noreferrer">打开本人席位控制台</a>
      <button class="btn ghost sm" type="button" onclick="const frame=this.nextElementSibling;frame.src='https://agy-seat-01.kidshub.cn:8443/cli-console/';frame.hidden=false;this.disabled=true">在本页操作</button>
      <iframe id="agy-seat-frame" hidden title="本人的 Antigravity 原生设置与额度" referrerpolicy="no-referrer" style="width:100%;height:34rem;border:0"></iframe>
    </details>
  </details>`
}

export function dashboardPage(user, extras = {}) {
  const trialUntil = Number(process.env.H_AGY_SEAT01_CLI_TRIAL_UNTIL) * 1000
  const agyCatalog = extras.agyVerifySeat === true && extras.agyCatalog
  const showSeatCliLogin = extras.agyVerifySeat === true && Number.isSafeInteger(trialUntil)
    && trialUntil > Date.now() && trialUntil - Date.now() <= 4 * 3600_000
  // H-P3.3：本部门负责人可发布到公司部门层（服务端 canWriteLayer 复核）
  const isLeader = Boolean(user.org) && (user.role === 'leader' || user.role === 'admin')
  const engine = sanitizeEngine(user.engine)
  // A verified runner may have no native console on the seat-01 domain.
  const standaloneMode = extras.agyExecutionReady && extras.agyVerifySeat === false && !extras.agyCatalog && engine==='antigravity'
  // Phase A · 同一个人的多个助手（server 按 personId 给的，≥2 才渲染切换器；
  // 单助手 / 身份未齐的用户看到的页面与从前逐字节一致）。切换真正的授权判定
  // 在服务端 /api/agent-switch（samePerson 门），这里只是入口。
  const agents = extras.agents || []
  const agentSwitcher =
    agents.length > 1
      ? `<div style="padding:4px 10px 10px;border-bottom:1px solid var(--line);margin-bottom:8px">
  <div class="tiny" style="letter-spacing:.05em;color:var(--text-3);margin-bottom:4px">我的助手 · ${agents.length}</div>
  ${agents
    .map((a) => {
      // 行标签用 **Bot 名**：这里列的是同一个人的多个 Bot，人名（a.name）
      // 每行都一样，区分它们的只有 Bot 自己的名字（川哥真机反馈，v1.16.1）
      const label = escapeHtml(a.botName || a.name || a.uid)
      const eng = engineLabel(sanitizeEngine(a.engine))
      return a.uid === user.uid
        ? `<div style="display:flex;align-items:center;gap:6px;padding:3px 0"><b style="font-size:13px">${label}</b><span class="badge b-ok" style="font-size:10.5px">当前</span></div>`
        : `<div style="display:flex;align-items:center;gap:6px;padding:3px 0"><a href="#" style="font-size:13px" onclick="swAgent(this,'${escapeHtml(a.uid)}');return false">${label}</a><span class="tiny" style="color:var(--text-3)">${eng}</span></div>`
    })
    .join('')}
<script>async function swAgent(el,u){try{var r=await fetch('/api/agent-switch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uid:u})});if(r.ok){location.reload()}else{el.textContent='切换失败'}}catch(e){el.textContent='切换失败'}}</script>
</div>`
      : ''
  const mySkills = extras.mySkills || []
  const sharedSkills = extras.sharedSkills || []
  const schedules = extras.schedules || []
  // 管理台同构：我的 + 共享合并成**一张** Skills 表，用「归属」列区分；
  // 搜索 + 三维筛选（归属 / 层级 / 状态）+ 10 条一页（multica skill-list 模式）。
  const myNames = new Set(mySkills.map((s) => s.name))
  const allRows = [
    ...mySkills.map((s) => ({ s, mine: true, shadowed: false })),
    // 共享版被同名个人副本遮蔽 → 标「已被我的副本覆盖」（沙箱 L2 优先）
    ...sharedSkills.map((s) => ({ s, mine: false, shadowed: myNames.has(s.name) })),
  ]
  const userTable = skillsTable({
    id: 'skUser',
    headers: [
      '<span class="lbl-full">名称 / 功能简介</span><span class="lbl-sm">名称</span>',
      '归属',
      { label: '来源', hide: 'sm' },
      { label: '状态', hide: 'sm' },
      '',
    ],
    dims: [
      {
        key: 'own',
        label: '归属',
        keepEmpty: true, // 同管理台：个人 skill 为 0 时也要看得见这个筛选
        options: [
          { v: 'mine', label: '我创建的' },
          { v: 'shared', label: '共享给我的' },
        ],
      },
      {
        key: 'layer',
        label: '层级',
        options: [
          { v: 'user', label: '个人' },
          { v: 'org', label: '公司部门' },
          { v: 'platform', label: '系统全局' },
        ],
      },
      {
        key: 'state',
        label: '状态',
        options: [
          { v: 'live', label: '使用中' },
          { v: 'shadowed', label: '已被覆盖' },
        ],
      },
    ],
    emptyHtml:
      '<div style="text-align:center;padding:26px 0"><div class="muted">还没有可用的 skill</div><div class="tiny" style="margin-top:4px">点右上「添加」：搜市场 / 贴链接 / 自己写 / 传本地文件</div></div>',
    rows: allRows.map(({ s, mine, shadowed }) => {
      const keyj = escapeHtml(s.key)
      const summary = skillSummary(s)
      const layerK = s.layer === 'platform' ? 'platform' : s.layer.startsWith('org:') ? 'org' : 'user'
      return {
        data: {
          own: mine ? 'mine' : 'shared',
          layer: layerK,
          state: shadowed ? 'shadowed' : 'live',
        },
        search: `${s.name} ${summary}`,
        cells: [
          `<td style="white-space:normal"><b>${escapeHtml(s.name)}</b>
<div class="tiny skdesc"${mine ? ` id="md_${keyj.replace(/[^A-Za-z0-9_-]/g, '_')}" data-raw="${escapeHtml(s.summaryZh || '')}"` : ''}>${escapeHtml(summary)}</div></td>`,
          `<td>${mine ? '<span class="badge b-pend">我创建的</span>' : layerBadgeHtml(s.layer)}</td>`,
          `<td class="muted col-sm-hide" style="font-size:12.5px">${originLabel(s.origin)}</td>`,
          `<td class="col-sm-hide">${
            shadowed
              ? '<span class="badge b-mute" title="你有同名个人副本，实际生效的是你的副本">已被覆盖</span>'
              : '<span class="badge b-ok">使用中</span>'
          }</td>`,
          `<td><div style="display:flex;gap:6px">
<button class="btn ghost sm" onclick="svOpen('${keyj}','${escapeHtml(s.name)}')" title="看看它让助手怎么做事">查看</button>${
            mine
              ? `<button class="btn ghost sm" onclick="editMySummary('${keyj}')">简介</button>
<button class="btn ghost sm" onclick="shareSkill('${keyj}','${escapeHtml(s.name)}')" title="分享给公司同事，对方确认后生效">分享</button>
<button class="btn danger sm" onclick="rmMySkill('${keyj}')">移除</button>`
              : `<button class="btn ghost sm" onclick="forkSkill('${keyj}','${escapeHtml(s.name)}')"${shadowed ? ' disabled title="你已有同名副本"' : ''}><span class="lbl-full">复制到我的</span><span class="lbl-sm">复制</span></button>`
          }</div></td>`,
        ],
      }
    }),
  })
  const memCount = extras.memory?.totals?.pages ?? ''
  const body = `
${shellTop(
    I.bot(22),
    '我的 Agent',
    `<span class="badge b-info">${engineLabel(engine)} 引擎</span>
  ${
    user.org
      ? `<span class="badge b-mute">部门·${escapeHtml(user.orgLabel || user.org)}</span>`
      : extras.authzEnabled
        ? // 只有该 Bot 真配了回调白名单才给链接——否则点进去是飞书的报错页
          `<a class="badge b-pend" href="/feishu/authz/start" style="text-decoration:none" title="授权后自动读取你的飞书部门">部门待认领 · 去授权</a>`
        : `<span class="badge b-pend" title="平台会自动识别；识别不到可让管理员手填，不影响使用">部门待认领</span>`
  }`,
  )}
<div class="cols">
${shellRail(
    [
      { id: 'overview', label: '总览', icon: I.grid },
      { id: 'memory', label: '我的记忆', icon: I.brain, n: memCount },
      { id: 'profile', label: '人格与规则', icon: I.sliders },
      { id: 'skills', label: 'Skills', icon: I.box, n: allRows.length },
      { id: 'schedule', label: '定时任务', icon: I.bolt, n: schedules.filter((x) => x.enabled !== false).length },
      { id: 'runtime', label: '它怎么工作', icon: I.sliders },
    ],
    `${agentSwitcher}<div style="padding:4px 10px;line-height:1.6">
    ${
      // 之前这里只有 uid + appId 两串哈希，用户看不到"我是谁"。姓名放第一行，
      // 技术标识降成灰色小字——它们是排障用的，不该是用户看到的主要信息。
      nameIsReal(user)
        ? `<div style="font-size:13px;font-weight:600">${escapeHtml(user.name || '')}</div>`
        : `<div style="font-size:13px;font-weight:600">${escapeHtml(user.name || user.uid)}<span class="tiny" style="font-weight:400;color:var(--text-3)"> · 识别中</span></div>
           <div class="tiny" style="color:var(--text-3);margin-top:1px">正在读取你的飞书姓名，通常十几分钟内自动更新</div>`
    }
    <div class="tiny mono" style="color:var(--text-3);word-break:break-all;margin-top:4px">账号 ${escapeHtml(user.uid)}${user.appId ? `<br>Bot ${escapeHtml(user.appId)}` : ''}</div>
  </div>`,
  )}
<div class="panes">

${shellPane('overview', {
    title: '总览',
    desc: '绑定你自己的订阅，Agent 用你的额度对话。平台不接触密码，令牌加密存储。',
    body: `${
      extras.authz === 'nodept'
        ? `<div class="card" style="margin-bottom:14px"><b>授权成功，但没读到部门</b><div class="tiny" style="margin-top:6px;line-height:1.8">飞书返回的资料里没有部门信息——多半是这个机器人的<b>通讯录数据范围</b>还没开通。可以让管理员在控制台手填，不影响使用。</div></div>`
        : extras.authz === 'ok'
          ? `<div class="card" style="margin-bottom:14px"><b class="ok">部门已自动填好</b><div class="tiny" style="margin-top:6px">之后你就能看到本部门共享的 skills 了。</div></div>`
          : ''
    }
<div class="statbar">
  ${[
    ['可用 Skills', allRows.length],
    ['我创建的', mySkills.length],
    ['记忆条目', extras.memory?.totals?.pages ?? '—'],
    ['累计任务', user.usageCount || 0],
    ['最近活跃', user.lastActiveAt ? escapeHtml(user.lastActiveAt.slice(5, 16).replace('T', ' ')) : '—', true],
  ]
    .map(
      ([label, v, txt], i) => `<div${i ? ' class="sep"' : ''}>
  <div class="tiny" style="letter-spacing:.05em">${label}</div>
  <div class="mono statnum${txt ? ' txt' : ''}">${v}</div></div>`,
    )
    .join('')}
</div>
<div class="card">
  <div class="sect">
    <div class="sect-t">${I.key} 订阅绑定</div>
    <p class="tiny sect-d"><b>订阅归你个人：绑一次，你的所有助手都能用</b>；对话引擎按助手各选。授权走各家官方页面完成，平台只保存加密后的令牌。</p>
    ${Object.values(PROVIDERS)
      .map((p) => providerRow(p.id, p.label, (extras.subs && extras.subs[p.id]) || user[p.id], p.desc))
      .join('\n    ')}
    ${agyCatalog ? `<div class="row" id="agy-binding" data-provider="antigravity-catalog">
      <div><b>Google Antigravity</b> <span class="badge ${agyCatalog.stale ? 'b-pend' : 'b-ok'}">${agyCatalog.stale ? '已授权 · 待更新' : '已授权'}</span>
        <div class="tiny">本人席位已读到 ${agyCatalog.models.length} 个模型，额度见下方控制台。</div></div>
      <div><button class="btn ghost sm" type="button" onclick="const panel=document.getElementById('agy-console');panel.open=true;panel.scrollIntoView()">查看控制台</button>${showSeatCliLogin ? ' <a class="btn ghost sm" href="https://agy-seat-01.kidshub.cn:8443/cli-login/" target="_blank" rel="noopener noreferrer">重新授权</a>' : ''}</div></div>` : showSeatCliLogin ? `<div class="row" data-provider="antigravity-cli-trial">
      <div><b>Google Antigravity</b><div class="tiny">在个人席位运行官方 CLI。授权后可以继续使用当前助手引擎。</div></div>
      <a class="btn sm" href="https://agy-seat-01.kidshub.cn:8443/cli-login/" target="_blank" rel="noopener noreferrer">本人 Google 授权</a></div>` : extras.agyVerifySeat === true ? `<div class="row" data-provider="antigravity-verification">
      <div><b>Google Antigravity</b><div class="tiny">验证本人能否进入专属席位。Google 授权待开放，当前助手引擎保持原设置。</div></div>
      <a class="btn sm" href="/antigravity/verify-seat" target="_blank" rel="noopener noreferrer">验证本人席位</a></div>` : extras.agyLoginReachable === true ? `<div class="row" data-provider="antigravity">
      <div><b>Google Antigravity</b><div class="tiny">在本人的独立页面授权，不改变当前助手引擎。</div></div>
      <a class="btn sm" href="/antigravity/personal-login" target="_blank" rel="noopener noreferrer">本人 Google 授权</a></div>` : ''}
    ${(() => {
      // v1.48.0 · grok 的第二种绑定：自定义接口地址（URL + API key）。
      // 灰度关着时**整段不渲染**——给没开放的用户看见一个点了会 403 的入口，
      // 比不给入口更糟。allowed 由服务端算好传进来，前端拿不到放开的办法。
      const eb = extras.endpointBinding || {}
      if (!eb.allowed) return ''
      const bound = eb.mode === 'endpoint'
      // v1.62.0 · 第三态：配置保存着但当前走订阅（线路切换只改指针不清凭据）
      const saved = !bound && Boolean(eb.hasEndpointCreds)
      const modelCount = (eb.models || []).length
      const state = bound
        ? `<div class="tiny" style="margin-top:6px">已绑定 <span class="mono">${escapeHtml(eb.baseUrl)}</span> · 读到 ${modelCount} 个模型${eb.current ? ' · 当前用 <span class="mono">' + escapeHtml(eb.current) + '</span>' : ' · <span class="warn">还没选模型，助手暂时跑不了</span>'}</div>`
        : saved
          ? `<div class="tiny" style="margin-top:6px">配置保留着（<span class="mono">${escapeHtml(eb.baseUrl)}</span>），当前走订阅；可在下方「对话引擎」一键切回</div>`
          : ''
      return `<div class="row" style="align-items:flex-start;flex-direction:column">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <b>自定义接口地址</b>
        ${bound ? '<span class="badge b-ok">已绑定</span>' : saved ? '<span class="badge b-mute">已保存 · 未启用</span>' : '<span class="badge b-mute">未绑定</span>'}
        <button class="btn sm" onclick="epOpen()">${bound || saved ? '换一个' : '绑定'}</button>
        ${bound || saved ? '<button class="btn ghost sm" onclick="epClear()">解绑</button>' : ''}
      </div>
      <div class="tiny" style="margin-top:4px">把 grok 指向任意 OpenAI 兼容的接口，用你自己的额度。绑定后必须自己选一个模型——自定义接口没有默认模型。</div>
      ${state}
      <div id="epbox" style="display:none;margin-top:8px;width:100%;max-width:520px">
        <div class="tiny" style="margin-bottom:6px">接口地址（必须 https，形如 <span class="mono">https://api.example.com/v1</span>，平台会请求它的 <span class="mono">/models</span> 来验证并读取模型列表）</div>
        <input id="epurl" class="in" style="width:100%" placeholder="https://api.example.com/v1" value="${escapeHtml(eb.baseUrl || '')}">
        <div class="tiny" style="margin:8px 0 6px">API key（加密保存，不会回显，也不会写到执行机磁盘上）</div>
        <input id="epkey" class="in" type="password" style="width:100%" placeholder="粘贴 key" autocomplete="off">
        <div class="tiny" style="margin:8px 0 6px">上下文窗口（可选，token 数）。自定义接口不会告诉平台这个值，不填就按引擎兜底的 256000 算——比真实值小的话，对话会提前一半被自动压缩，而且没有任何提示。例：grok-4.5 填 <span class="mono">500000</span>。</div>
        <input id="epcw" class="in" type="text" inputmode="numeric" style="width:100%" placeholder="留空 = 用引擎默认 256000" value="${eb.contextWindow ? String(eb.contextWindow) : ''}">
        <div style="margin-top:8px;display:flex;align-items:center;gap:8px">
          <button class="btn sm" onclick="epSubmit()">验证并保存</button>
          <button class="btn ghost sm" onclick="epOpen()">取消</button>
          <span class="tiny" id="epmsg"></span>
        </div>
      </div>
    </div>`
    })()}
  </div>
  <div class="sect">
    <div class="sect-t">${I.bolt} 对话引擎</div>
    <p class="tiny sect-d">切换约 20 秒生效，需要已绑定对应订阅。</p>
    <div class="radio" style="margin-top:0;max-width:420px">
      ${Object.keys(PROVIDERS)
        .map(
          (id) =>
            `<label><input type="radio" name="engine" value="${id}" ${engine === id ? 'checked' : ''} onchange="setEngine('${id}')"><span>${engineLabel(id)}</span></label>`,
        )
        .join('\n      ')}
      ${agyCatalog ? (extras.agyExecutionReady
        ? `<label><input type="radio" name="engine" value="antigravity" ${engine==='antigravity'?'checked':''} onchange="setEngine('antigravity')"><span>Antigravity</span></label>`
        : '<label title="助手兼容验收进行中"><input type="radio" name="engine" value="antigravity" disabled><span>Antigravity · 待验收</span></label>') : ''}
    </div>
    ${extras.grokModeReady ? engineModePanel(user.appId,true,extras.grokVersion) : ''}
    ${agyCatalog ? agyConsolePanel(agyCatalog,user.antigravityModelPreference || '',extras.agyExecutionReady,engine==='antigravity',user.appId)
      : standaloneMode ? engineModePanel(user.appId) : ''}
    ${(() => {
      // v1.62.0 · grok 线路一键切换（订阅 ⇄ 自定义接口）。只在**两份配置都在**
      // 时渲染——只有一份时没得切，入口噪音比没有入口更糟。切换只改指针，
      // 凭据双方保留（与上方「解绑」是两个动作）。
      const eb = extras.endpointBinding || {}
      if (engine !== 'xai' || !eb.allowed) return ''
      if (!(eb.hasSubCreds && eb.hasEndpointCreds)) return ''
      const onEndpoint = eb.mode === 'endpoint'
      return `<div style="margin-top:10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <span class="tiny">线路</span>
      <div class="radio" style="margin:0">
        <label><input type="radio" name="xaichannel" ${onEndpoint ? '' : 'checked'} onchange="switchChannel('subscription')"><span>订阅版</span></label>
        <label><input type="radio" name="xaichannel" ${onEndpoint ? 'checked' : ''} onchange="switchChannel('endpoint')"><span>自定义接口</span></label>
      </div>
      <span class="tiny" id="chMsg"></span>
    </div>`
    })()}
    ${(() => {
      // P0b（2026-08-03）· grok（xai 订阅型）模型选择：列表来自 Bot 上报的
      // models_cache（CLI 每任务自己刷新——grok-4.6 上线后自动出现，平台零维护）。
      // 教训同 v1.19.0：scaffold 钉死 grok-code-fast-1 下架后 CLI 静默降级到
      // 非推理档，全租户智力降级还零观测。空选择 = 平台默认（当前 grok-4.7）。
      // v1.48.0 · 自定义端点模式走另一份列表：模型来自控制面直接问网关拿的
      // `/models`，不是执行面上报的 models_cache。且**没有「平台默认」这个选项**
      // ——真机实测不指定时 grok 按网关返回顺序取第一个，抓到过它选中
      // `gpt-image-2`（图像模型）。答非所问比直接报错难查得多，所以必须显式选。
      const eb = extras.endpointBinding || {}
      if (engine === 'xai' && eb.allowed && eb.mode === 'endpoint') {
        const list = eb.models || []
        if (!list.length) {
          return '<div class="tiny" style="margin-top:9px">模型：绑定的接口没返回模型列表，请重新绑定</div>'
        }
        const chosen = eb.current || ''
        const cw = Number(eb.contextWindow) || 0
        // v1.64.0：列表不会自己更新（只在绑定/刷新时抓一次）。摆出快照时间 +
        // 刷新按钮，否则网关新上了模型，用户在下拉里找不到又无从判断原因。
        const snap = String(eb.modelsAt || '').slice(0, 10)
        return `<div style="margin-top:10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="tiny">模型</span>
      <select onchange="setEndpointModel(this.value)">
        <option value=""${chosen ? '' : ' selected'}>请选择（必选）</option>
        ${list.map((id) => `<option value="${escapeHtml(id)}"${chosen === id ? ' selected' : ''}>${escapeHtml(id)}</option>`).join('')}
      </select>
      <button class="btn ghost sm" onclick="refreshEndpointModels()">刷新列表</button>
      <span class="tiny" id="epmMsg">${chosen ? (snap ? '列表读取于 ' + escapeHtml(snap) + ' · 接口新上的模型要点刷新才出现' : '') : '自定义接口没有默认模型，选一个才能开始用'}</span></div>
    <div style="margin-top:8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="tiny">上下文窗口</span>
      <input id="epcw2" class="in" type="text" inputmode="numeric" style="width:130px" placeholder="留空=256000" value="${cw ? String(cw) : ''}">
      <button class="btn ghost sm" onclick="setEndpointContext()">保存</button>
      <span class="tiny" id="epcwMsg">${cw ? '当前按 ' + cw + ' token 算自动压缩' : '未设置，按引擎兜底 256000 算——比真实窗口小的话会白白少用一半上下文'}</span></div>`
      }
      if (engine === 'xai') {
        const gm = extras.grokModel || {}
        const list = Array.isArray(gm.available) ? gm.available : []
        const chosen = gm.current || ''
        const def = gm.defaultModel || 'grok-4.7'
        if (!list.length) {
          return `<div id="grokModelPending" style="margin-top:10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="tiny">模型</span>
      <select disabled><option>正在同步可选模型…</option></select>
      <span class="tiny" id="gmPendingMsg">当前默认 ${escapeHtml(chosen || def)} · 新助手首次完成一条对话后自动出现，本页会自动更新</span></div>`
        }
        return `<div style="margin-top:10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="tiny">模型</span>
      <select onchange="setGrokModel(this.value)">
        <option value=""${chosen ? '' : ' selected'}>平台默认（${escapeHtml(def)}）</option>
        ${list.map((id) => `<option value="${escapeHtml(id)}"${chosen === id ? ' selected' : ''}>${escapeHtml(id)}</option>`).join('')}
      </select><span class="tiny" id="gmMsg"></span></div>`
      }
      // v1.19.0 · apikey 型引擎的模型选择：列表来自厂商 /models 动态发现，
      // 默认「自动·最新」——钉死旧模型的教训（M3 出了还在跑 M2.1）
      if (engine === 'antigravity') return ''
      const pv = PROVIDERS[engine]
      if (pv?.authType !== 'apikey') return ''
      const st = (extras.subs && extras.subs[engine]) || {}
      const list = (st.models || []).map((m) => m.id)
      if (!list.length)
        return '<div class="tiny" style="margin-top:9px">模型：自动（绑定订阅后读取厂商最新列表）</div>'
      const bad = new Set(pv.knownBadDefaults || [])
      const autoPick = list.find((id) => !bad.has(id)) || list[0]
      const chosen = (user.engineModels && user.engineModels[engine]) || ''
      return `<div style="margin-top:10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="tiny">模型</span>
      <select onchange="setEngineModel('${engine}',this.value)">
        <option value=""${chosen ? '' : ' selected'}>自动 · 最新（${escapeHtml(autoPick)}）</option>
        ${list.map((id) => `<option value="${escapeHtml(id)}"${chosen === id ? ' selected' : ''}>${escapeHtml(id)}</option>`).join('')}
      </select><span class="tiny" id="emMsg"></span></div>`
    })()}
    <div class="tiny" id="engineMsg" style="margin-top:9px"></div>
  </div>
</div>`,
  })}

${shellPane('memory', {
    title: '我的记忆',
    desc: '助手会按会话节奏自动沉淀记忆，不是即时的。这里可以查看、修改、删除；改完排队下发到执行机，通常十几秒生效。内容仅你本人与平台管理员可见。',
    body: memoryPaneBody(),
  })}

${shellPane('profile', {
    title: '人格与规则',
    desc: '这几份文件决定助手的说话方式和行为规矩，可以直接改。保存后下一轮对话生效（通常十几秒下发）。改坏了点「恢复默认」还原，每次保存前系统也会自动留一份 .bak。',
    body: profilePaneBody(),
  })}

${shellPane('skills', {
    title: `Skills（${allRows.length}）`,
    desc: '共享的自动可用；「复制到我的」会生成带来源注释的个人副本，可自行调整，同名时你的副本优先生效。安全扫描后约 1 分钟同步，个人层上限 50 个。',
    actions: `<button class="btn sm" onclick="mkOpen()">${I.plus} 添加</button>`,
    // H-0028：收件箱（同事分享待处理）在表格上方——要行动的信息不能折叠在下面；
    // 发出管理在表格下方。两个容器都由 loadShares() 动态填充，无内容时不占位。
    body: `<div id="shareInbox"></div>
<div class="card" style="padding:16px 20px">${userTable}</div>
<div id="shareOut"></div>`,
  })}

${shellPane('schedule', {
    title: '定时任务',
    desc: '到点让助手自动干活，结果直接发到你的飞书。适合每日晨报、定时提醒、例行检查。',
    body: `<div class="card" style="padding:15px 20px 18px">
<div class="sect-t">${I.bolt} 我的定时任务 · ${schedules.filter((x) => x.enabled !== false && !['delivered', 'failed', 'missed', 'cancelled'].includes(x.status)).length}/5 启用中</div>
${
  schedules.length
    ? schedules
        .map((x) => {
          const on = x.enabled !== false
          const nj = escapeHtml(x.name)
          const once = x.kind === 'once'
          const status = String(x.status || (on ? 'active' : 'cancelled'))
          const when = once
            ? `一次 ${escapeHtml(String(x.runAt || '').replace('T', ' ').replace('.000Z', 'Z'))}`
            : `每天 ${escapeHtml(x.hhmm || '')}`
          const recipientLabel = once
            ? ` · 收件人：${escapeHtml(x.recipientName || (x.recipient === 'self' ? '本人' : x.recipient || '未知'))}`
            : ''
          const statusLabel = {
            pending: '待执行', delivered: '已送达', failed: '失败', missed: '已错过',
            cancelled: '已取消', active: on ? '启用' : '已停',
          }[status] || status
          const statusClass = status === 'delivered' || status === 'active' || status === 'pending'
            ? 'b-ok'
            : status === 'failed' || status === 'missed'
              ? 'b-warn'
              : 'b-mute'
          return `<div style="display:flex;align-items:flex-start;gap:10px;padding:10px 0;border-bottom:1px solid var(--line)">
  <div style="min-width:0;flex:1">
    <div><b>${nj}</b> <span class="tiny mono" style="color:var(--text-3)">${when}${recipientLabel}</span>
      <span class="badge ${statusClass}" style="font-size:10.5px">${escapeHtml(statusLabel)}</span>${x.expectDelivery === true ? '<span class="badge b-ok" style="font-size:10.5px" title="任务完成后平台核对是否真的发出了消息，没发会自动补跑一次">送达保障</span>' : ''}</div>
    <div class="tiny" style="margin-top:3px;color:var(--text-2);word-break:break-all">${escapeHtml(String(x.prompt || '').slice(0, 120))}${String(x.prompt || '').length > 120 ? '…' : ''}</div>
  </div>
  <div style="display:flex;gap:6px;flex:none">
    ${once
      ? (status === 'pending' ? `<button class="btn danger sm" onclick="schedCancel('${escapeHtml(x.id || '')}')">取消</button>` : '')
      : `<button class="btn ghost sm" onclick="schedToggle('${nj}',${on ? 'false' : 'true'})">${on ? '停用' : '启用'}</button>
    <button class="btn danger sm" onclick="schedDel('${nj}')">删除</button>`}
  </div>
</div>`
        })
        .join('')
    : '<div class="tiny" style="padding:14px 0;color:var(--text-3)">还没有定时任务。下面新建一个试试——比如每天 09:00 的晨报。</div>'
}
<div style="margin-top:14px">
  <div class="sect-t" style="font-size:13px">新建 / 修改</div>
  <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
    <input id="schName" placeholder="任务名（如：晨报）" maxlength="20" style="flex:1;min-width:140px" oninput="(function(v){var t=document.getElementById('schExpectHint');if(t)t.textContent=/晨报|日报|周报|月报|简报|早报|晚报|速报/.test(v)&&!/闸|检查|巡检|审批|校验|核对|补发|监控|提醒|确认|对账|复核/.test(v)?'像是报类任务：如果任务里会让 AI 自己发飞书消息，再勾「送达保障」':''})(this.value)">
    <input id="schTime" type="time" value="09:00" style="flex:none;width:110px">
  </div>
  <textarea id="schPrompt" placeholder="到点让助手做什么？例：汇总我记忆里进行中的项目，给出今天建议关注的三件事。" maxlength="2000" style="width:100%;height:76px;margin-top:8px"></textarea>
  <label class="tiny" style="display:flex;gap:6px;align-items:center;margin-top:8px;cursor:pointer">
    <input type="checkbox" id="schExpect" style="margin:0">
    送达保障：任务完成后平台核对是否真的发出了消息；没发自动补跑一次，仍失败会告诉你原因（晨报/日报类任务名默认开启）
  </label>
  <div style="margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
    <button class="btn sm" onclick="schedSave()">保存</button>
    <span class="tiny" id="schedMsg"></span>
  </div>
  <p class="tiny" style="margin-top:8px;color:var(--text-3)">同名保存会覆盖旧配置；到点后助手用你当前选的引擎执行，结果发到你与它的单聊。改动约 1 分钟内生效。</p>
</div>
</div>`,
  })}
${shellPane('runtime', {
    title: '它怎么工作',
    desc: '你改的东西怎么送到助手身上、开工时经哪条通道装进模型、跑完又怎么写回来。点任意一环看它的实测值与生效时机 —— 这一屏是执行机上量出来的真值，不是说明书。哪一环塌了会直接标出来。',
    body: `<div class="card" id="rtWrap" style="padding:16px 20px">
      <div class="rt-top">
        <div class="tiny" id="rtFresh">加载中…</div>
        <div class="tiny rt-hint" id="rtHint">点任意一环，看它读到什么、又交给谁</div>
      </div>
      <div class="tiny rt-flow-hint" id="rtFlowHint" hidden>屏幕较窄，已按从上到下的顺序排列并<b>暂不画连线</b>——点任意一环仍能看到它的上下游。横屏或用电脑打开可看到完整的流程图。</div>
      <div class="rt-board" id="rtBoard">
        <svg class="rt-lines" id="rtLines" aria-hidden="true"><defs><marker id="rtArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path class="rt-arrowhead" d="M 0 0 L 10 5 L 0 10 z"></path></marker></defs><g id="rtEdges"></g></svg>
        <div class="rt-cols" id="rtCols"></div>
        <aside class="rt-drawer" id="rtDrawer" aria-live="polite" aria-hidden="true">
          <button type="button" class="rt-drawer-close" id="rtDrawerClose" aria-label="关闭详情">×</button>
          <div id="rtDrawerBody"></div>
        </aside>
      </div>
      <div id="rtBox" class="tiny rt-list">加载中…</div>
      <p class="tiny sect-d" id="rtScope" style="margin-top:14px">说明：助手背后的引擎是第三方的封装程序，我们拿不到它最终发给模型的完整内容。这里显示的是平台这一侧交给它的东西——足以判断「你写的规则有没有被送进去」，但不等于模型收到的全部。</p>
    </div>
<style>
.rt-top{display:flex;align-items:baseline;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:12px}
.rt-top #rtFresh{opacity:.75}
.rt-hint{display:inline-flex;align-items:center;min-height:26px;padding:0 9px;border:1px solid var(--line);border-radius:7px;background:color-mix(in srgb,var(--surface) 90%,var(--bg));color:var(--text-3);white-space:nowrap}
.rt-board{position:relative;padding:4px 0 6px;overflow:hidden}
.rt-lines{position:absolute;left:0;top:0;overflow:visible;pointer-events:none;z-index:0}
.rt-arrowhead{fill:context-stroke}
.rt-edge-halo{fill:none;stroke:var(--bg);stroke-width:5;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke;transition:opacity .2s}
.rt-edge{fill:none;stroke:color-mix(in srgb,var(--text-3) 52%,transparent);stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;marker-end:url(#rtArrow);vector-effect:non-scaling-stroke;transition:stroke .2s,stroke-width .2s}
.rt-edge-group{transition:opacity .2s}
.rt-edge-group.is-dim{opacity:.08}
.rt-edge-group.is-in .rt-edge{stroke:#2f6fed;stroke-width:2.8}
.rt-edge-group.is-out .rt-edge{stroke:#7c5ce7;stroke-width:2.8}
.rt-cols{position:relative;z-index:1;display:grid;grid-template-columns:minmax(0,.94fr) minmax(0,1fr) minmax(0,1.12fr) minmax(0,.97fr) minmax(0,.97fr);gap:0 38px;align-items:stretch}
.rt-col{display:flex;flex-direction:column;justify-content:center;gap:9px;min-width:0}
.rt-band{position:absolute;top:0;padding-bottom:3px;color:var(--text-3);font-size:10.5px;letter-spacing:.04em}
.rt-col{position:relative;padding-top:22px}
.rt-node{display:flex;flex-direction:column;align-items:stretch;gap:5px;padding:10px 11px;text-align:left;color:var(--text);font:inherit;border:1px solid var(--line-2);border-radius:10px;background:color-mix(in srgb,var(--surface) 96%,var(--bg));box-shadow:0 3px 10px rgba(20,20,20,.04);cursor:pointer;transition:border-color .18s,box-shadow .18s,opacity .18s,transform .16s}
.rt-node:hover{border-color:color-mix(in srgb,var(--accent) 44%,var(--line-2));box-shadow:0 7px 20px rgba(20,20,20,.08);transform:translateY(-1px)}
.rt-node:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.rt-node-top{display:flex;align-items:flex-start;justify-content:space-between;gap:6px;flex-wrap:wrap}
.rt-node-top b{flex:1 1 auto;min-width:0;font-size:12.5px;line-height:1.45}
.rt-node .badge{flex:none;font-size:10px;padding:1px 6px}
.rt-node-v{color:var(--text-2);font-size:11.5px;line-height:1.5;overflow-wrap:anywhere}
.rt-node-n{color:var(--text-3);font-size:10.5px;line-height:1.5}
.rt-node.is-dim{opacity:.16}
.rt-node.is-selected{border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 15%,transparent),0 10px 26px rgba(20,20,20,.1)}
.rt-node.is-up{border-color:#2f6fed;box-shadow:0 0 0 2px color-mix(in srgb,#2f6fed 12%,transparent)}
.rt-node.is-down{border-color:#7c5ce7;box-shadow:0 0 0 2px color-mix(in srgb,#7c5ce7 12%,transparent)}
.rt-drawer{position:absolute;top:26px;display:none;width:min(336px,calc(100% - 28px));max-height:calc(100% - 40px);overflow:auto;padding:15px 16px;border:1px solid var(--line-2);border-radius:12px;background:color-mix(in srgb,var(--surface) 97%,transparent);box-shadow:0 18px 46px rgba(20,20,20,.17);backdrop-filter:blur(14px);z-index:6}
.rt-drawer.on{display:block}
/* 落在离所选卡片远的那一侧，别盖住刚点的那张 */
.rt-drawer.on.at-right{right:12px;animation:rtInR .22s cubic-bezier(.16,1,.3,1)}
.rt-drawer.on.at-left{left:12px;animation:rtInL .22s cubic-bezier(.16,1,.3,1)}
@keyframes rtInR{from{opacity:0;transform:translateX(20px)}to{opacity:1;transform:none}}
@keyframes rtInL{from{opacity:0;transform:translateX(-20px)}to{opacity:1;transform:none}}
.rt-drawer-close{position:absolute;right:9px;top:6px;border:0;background:transparent;color:var(--text-2);font-size:21px;line-height:1;cursor:pointer}
.rt-dt{padding-right:26px;font-size:15.5px;font-weight:700;letter-spacing:-.01em}
.rt-dr{margin-top:7px;color:var(--text-2);font-size:11.5px;line-height:1.7}
.rt-chips{display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin-top:11px}
.rt-chips-t{color:var(--text-3);font-size:10.5px}
.rt-chip{border:1px solid var(--line-2);border-radius:6px;padding:3px 7px;background:var(--surface);color:var(--text-2);font:inherit;font-size:10.5px;cursor:pointer;transition:border-color .16s,color .16s}
.rt-chip.up:hover{border-color:#2f6fed;color:#2f6fed}
.rt-chip.down:hover{border-color:#7c5ce7;color:#7c5ce7}
.rt-drows{margin-top:12px;padding-top:4px;border-top:1px solid var(--line)}
.rt-broken{margin-top:11px;padding:9px 10px;border-radius:8px;background:color-mix(in srgb,var(--accent) 6%,var(--surface));color:var(--text-2);font-size:11px;line-height:1.65}
.rt-edit,.rt-effect{margin-top:9px;padding-left:9px;border-left:2px solid var(--line-2);color:var(--text-2);font-size:11px;line-height:1.6}
.rt-effect{border-left-color:color-mix(in srgb,var(--accent) 45%,var(--line-2))}
.rt-mech{margin-top:10px;color:var(--text-3);font-size:10.5px;line-height:1.6}
.rt-node.is-mech{border-style:dashed;background:color-mix(in srgb,var(--surface) 88%,var(--bg))}
.rt-row,.rtrow{display:flex;gap:10px;padding:7px 0;border-bottom:1px solid var(--line);align-items:baseline;flex-wrap:wrap}
.rtrow-l{min-width:150px;opacity:.75;font-size:11px}
.rtrow-v{flex:1;min-width:170px;font-size:13px}
.rtrow-h{opacity:.7;margin-top:3px;font-size:11px;line-height:1.6}
.rt-flow-hint{margin:0 0 10px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:color-mix(in srgb,var(--accent) 4%,var(--surface));color:var(--text-2);line-height:1.6}
.rt-list{margin-top:18px}
.rt-group{padding:2px 10px 6px;margin:0 -10px;border-radius:9px;transition:background .25s,box-shadow .25s}
.rt-group.is-focus{background:color-mix(in srgb,var(--accent) 5%,transparent);box-shadow:inset 3px 0 0 var(--accent)}
.rt-group .sect-t{margin-top:14px}
@media(max-width:1120px){.rt-cols{grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 26px}.rt-drawer{position:static;width:auto;max-height:none;margin-top:14px;box-shadow:none;backdrop-filter:none;background:color-mix(in srgb,var(--accent) 3%,var(--surface))}.rt-drawer.on.at-right,.rt-drawer.on.at-left{left:auto;right:auto;animation:rtIn .2s cubic-bezier(.16,1,.3,1)}@keyframes rtIn{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}}
@media(max-width:640px){.rt-cols{grid-template-columns:1fr;gap:14px}.rtrow-l{min-width:0;flex:1 0 100%}}
</style>`,
  })}

</div></div>

<footer>H 平台 · 会话 24 小时有效 · 遇到问题回飞书 Bot 反馈</footer>
${marketModal({
    title: '添加 Skill',
    apiBase: '/api',
    // H-P3.3：只有本部门负责人才看得到「发布到部门层」这一项。
    // 前端隐藏只是 UI，服务端 canWriteLayer 才是真校验（永不信前端）。
    layerPickerHtml:
      isLeader
        ? `<div style="display:flex;gap:6px;align-items:center;margin-bottom:10px">
      <span class="tiny">装到</span>
      <select id="skLayer" style="padding:5px 8px;font-size:12.5px">
        <option value="user">我的个人层</option>
        <option value="org">公司部门层·${escapeHtml(user.orgLabel || user.org || '')}（全部门可见）</option>
      </select></div>`
        : '',
    pickLayerJs: isLeader
      ? `
  const sel=document.getElementById('skLayer')
  return sel && sel.value==='org' ? ${JSON.stringify(`org:${user.org || ''}`)} : undefined`
      : 'return undefined',
  })}
${skillViewModal('/api')}
<style>
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{text-align:left;padding:9px 6px;border-bottom:1px solid var(--line);white-space:nowrap;vertical-align:middle}
tbody tr{transition:background .12s}
tbody tr:hover{background:color-mix(in srgb,var(--line) 30%,transparent)}
tbody tr:last-child td{border-bottom:0}
th{color:var(--text-3);font-weight:600;font-size:11.5px;letter-spacing:.05em}
.skdesc{white-space:normal;line-height:1.5;margin-top:1px;max-width:420px}
.statbar{margin-bottom:14px}
${STATBAR_CSS}
${SKILLS_TABLE_CSS}
${MEMORY_CSS}
${MARKET_CSS}
${SKILL_VIEW_CSS}</style>

<div id="modal"><div class="panel">
<h1 id="mTitle" style="font-size:16px">绑定中…</h1>
<p class="muted" style="font-size:13px">1. 打开下方链接（跳到官方登录页）<br>2. 用<b>你自己的账号</b>登录并确认授权<br>3. 核对页面显示的代码与下方一致</p>
<p style="text-align:center"><span class="kbd mono" id="mCode">------</span></p>
<p style="text-align:center"><a class="btn" id="mLink" href="#" target="_blank" rel="noopener">打开授权页面</a></p>
<p class="muted" id="mState" style="text-align:center"><span class="spin"></span> 等待授权完成…</p>
<p style="text-align:center"><button class="btn ghost sm" onclick="closeModal()">关闭</button></p>
</div></div>

<script>
let pollTimer = null
async function api(path, body, method) {
  const m = method || 'POST'
  const res = await fetch(path, m === 'GET'
    ? undefined
    : { method: m, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
  if (res.status === 401) { location.href = '/'; throw new Error('未登录') }
  return res.json()
}
window.addEventListener('message', async event => {
  const frame = document.getElementById('agy-seat-frame')
  if (!frame || event.source !== frame.contentWindow || event.origin !== 'https://agy-seat-01.kidshub.cn:8443' ||
      event.data?.type !== 'h-agy-readback') return
  try {
    const answer = await api('/api/antigravity/catalog-readback',{body:event.data.body,signature:event.data.signature})
    if (!answer.ok) throw Error()
    const response = await fetch('/dashboard',{cache:'no-store'})
    if (!response.ok) throw Error()
    const page = new DOMParser().parseFromString(await response.text(),'text/html')
    for (const selector of ['#agy-read-state','#agy-binding']) {
      const next = page.querySelector(selector)
      const previous = document.querySelector(selector)
      if (next && previous) previous.replaceWith(next)
    }
  } catch {
    const status = document.getElementById('agy-pref-status')
    if (status) status.textContent = '席位查询结果可在下方查看，总览同步未完成。'
  }
})
${standaloneMode || (agyCatalog && extras.agyExecutionReady) ? engineModeScript() : ''}
${extras.grokModeReady ? engineModeScript(true) : ''}
async function saveAgyPreference(button) {
  const feedback = document.getElementById('agy-pref-status')
  const select = document.getElementById('agy-pref')
  const model = select.value
  button.disabled = true
  select.disabled = true
  try {
    const result = await api('/api/antigravity/model-preference', {model})
    feedback.textContent = result.ok && result.model === model ? (select.dataset.active==='1' ? '已保存，从下一次任务生效。' : '已保存模型偏好。要启用，请在上方选择 Antigravity。') : result.error || '保存失败'
  } catch { feedback.textContent = '未收到保存结果，请刷新核对' }
  finally { button.disabled = false; select.disabled = false }
}
async function setEngine(engine) {
  const el = document.getElementById('engineMsg')
  var names = { antigravity:'Antigravity', xai:'Grok', grok: 'Grok', kimi: 'Kimi（直连）', zhipu: 'GLM 智谱（直连）', minimax: 'MiniMax（直连）' }
  try {
    const r = await api('/api/engine', { engine })
    el.textContent = r.ok ? '已切换为 ' + (names[engine] || engine) + '，≤18s 生效' : (r.error || '失败')
    if (r.ok) setTimeout(() => location.reload(), 900)
  } catch (e) { el.textContent = '网络错误：' + e.message }
}
async function setEngineModel(p, m) {
  const el = document.getElementById('emMsg')
  try {
    const r = await api('/api/engine-model', { provider: p, model: m })
    el.textContent = r.ok ? (m ? '已固定为 ' + m : '已恢复自动最新') + '，≤18s 生效' : (r.error || '失败')
  } catch (e) { el.textContent = '网络错误：' + e.message }
}
async function setGrokModel(m) {
  const el = document.getElementById('gmMsg')
  try {
    const r = await api('/api/model', { model: m })
    el.textContent = r.ok ? (m ? '已切换为 ' + m : '已恢复平台默认') + '，下一个任务生效' : (r.error || '失败')
  } catch (e) { el.textContent = '网络错误：' + e.message }
}
function epOpen() {
  const box = document.getElementById('epbox')
  box.style.display = box.style.display === 'none' ? 'block' : 'none'
  document.getElementById('epmsg').textContent = ''
}
async function epSubmit() {
  const msg = document.getElementById('epmsg')
  const url = document.getElementById('epurl').value.trim()
  const key = document.getElementById('epkey').value.trim()
  if (!url) { msg.textContent = '请填接口地址'; return }
  if (!key) { msg.textContent = '请粘贴 API key'; return }
  msg.textContent = '正在验证…'
  try {
    const r = await api('/api/subscribe-endpoint', { url: url, key: key, contextWindow: document.getElementById('epcw').value.trim() })
    if (r.ok) {
      msg.textContent = '绑定成功，读到 ' + (r.models || []).length + ' 个模型，请在下面选一个'
      setTimeout(function () { location.reload() }, 1200)
    } else msg.textContent = r.error || '绑定失败'
  } catch (e) { msg.textContent = '网络错误：' + e.message }
}
async function epClear() {
  if (!confirm('解绑会清掉保存的接口地址和 key，助手回到订阅绑定方式。只是想临时切回订阅的话，用下方「对话引擎」里的线路切换即可。确定解绑？')) return
  try {
    const r = await api('/api/subscribe-endpoint-clear', {})
    if (r.ok) location.reload()
    else alert(r.error || '解绑失败')
  } catch (e) { alert('网络错误：' + e.message) }
}
async function switchChannel(target) {
  const el = document.getElementById('chMsg')
  el.textContent = '正在切换…'
  try {
    const r = await api('/api/subscribe-endpoint-mode', { target: target })
    if (r.ok) {
      el.textContent = '已切换，约 20 秒生效'
      setTimeout(function () { location.reload() }, 900)
    } else {
      el.textContent = r.error || '切换失败'
      setTimeout(function () { location.reload() }, 1600)
    }
  } catch (e) { el.textContent = '网络错误：' + e.message }
}
async function setEndpointModel(m) {
  const el = document.getElementById('epmMsg')
  if (!m) { el.textContent = '自定义接口没有默认模型，选一个才能开始用'; return }
  try {
    const r = await api('/api/endpoint-model', { model: m })
    el.textContent = r.ok ? '已切换为 ' + m + '，下一个任务生效' : (r.error || '失败')
  } catch (e) { el.textContent = '网络错误：' + e.message }
}
async function refreshEndpointModels() {
  const el = document.getElementById('epmMsg')
  el.textContent = '正在问接口要最新模型列表…'
  try {
    const r = await api('/api/endpoint-models-refresh', {})
    if (!r.ok) { el.textContent = r.error || '刷新失败（列表保持原样）'; return }
    const added = (r.added || []).join('、')
    if (r.dropped) {
      el.textContent = '你之前选的模型已经不在这个接口里了，请重新选一个'
    } else if (added) {
      el.textContent = '新增 ' + added + '（共 ' + (r.models || []).length + ' 个），正在刷新页面…'
    } else {
      el.textContent = '接口没有新模型（共 ' + (r.models || []).length + ' 个）'
      return
    }
    setTimeout(function () { location.reload() }, 1600)
  } catch (e) { el.textContent = '网络错误：' + e.message }
}
async function setEndpointContext() {
  const el = document.getElementById('epcwMsg')
  const v = document.getElementById('epcw2').value.trim()
  el.textContent = '保存中…'
  try {
    const r = await api('/api/endpoint-context', { contextWindow: v })
    if (!r.ok) { el.textContent = r.error || '保存失败'; return }
    el.textContent = r.contextWindow
      ? '已设为 ' + r.contextWindow + ' token，下一个任务生效'
      : '已清空，回到引擎兜底 256000'
  } catch (e) { el.textContent = '网络错误：' + e.message }
}
function renderGrokModelState(state) {
  const box = document.getElementById('grokModelPending')
  if (!box || !state || !Array.isArray(state.available) || !state.available.length) return false
  box.innerHTML = ''
  const label = document.createElement('span')
  label.className = 'tiny'
  label.textContent = '模型'
  const select = document.createElement('select')
  const fallback = document.createElement('option')
  fallback.value = ''
  fallback.textContent = '平台默认（' + (state.defaultModel || 'grok-4.7') + '）'
  fallback.selected = !state.current
  select.appendChild(fallback)
  state.available.forEach(function(id) {
    const option = document.createElement('option')
    option.value = id
    option.textContent = id
    option.selected = state.current === id
    select.appendChild(option)
  })
  select.onchange = function() { setGrokModel(select.value) }
  const status = document.createElement('span')
  status.className = 'tiny'
  status.id = 'gmMsg'
  status.textContent = '已同步 ' + state.available.length + ' 个可选模型'
  box.append(label, select, status)
  return true
}
let grokModelPollCount = 0
async function pollGrokModelState() {
  const pending = document.getElementById('grokModelPending')
  if (!pending) return
  grokModelPollCount += 1
  let broken = ''
  try {
    const res = await fetch('/api/model-state', { cache: 'no-store' })
    if (res.status === 401) { location.href = '/'; return }
    const state = await res.json()
    if (res.ok && state.ok && state.engine === 'xai' && renderGrokModelState(state)) return
    if (!res.ok) broken = '模型接口异常 HTTP ' + res.status
  } catch (e) { broken = '模型接口不可达' }
  const msg = document.getElementById('gmPendingMsg')
  // 接口报错时禁止继续说「还在同步」——那是把平台故障说成助手还没干活，用户
  // 只会一直等。2026-08-05 /api/model-state 因跨块引用恒 500，页面就是这么
  // 静默骗人的（服务端 500，界面显示「首次对话后自动出现」）。
  if (msg && broken) msg.textContent = broken + ' · 暂时取不到列表，请把这行告诉管理员'
  else if (msg && grokModelPollCount > 1) msg.textContent = '模型列表仍在同步 · 新助手首次完成一条对话后会自动出现'
  if (grokModelPollCount < 30) setTimeout(pollGrokModelState, 10000)
}
void pollGrokModelState()
async function schedSave() {
  const el = document.getElementById('schedMsg')
  const name = document.getElementById('schName').value.trim()
  const hhmm = document.getElementById('schTime').value
  const prompt = document.getElementById('schPrompt').value.trim()
  if (!name || !prompt) { el.textContent = '任务名和内容都要填'; return }
  try {
    const r = await api('/api/schedule-save', { name, hhmm, prompt, enabled: true, expectDelivery: document.getElementById('schExpect').checked })
    el.textContent = r.ok ? '已保存' : (r.error || '失败')
    if (r.ok) setTimeout(() => location.reload(), 600)
  } catch (e) { el.textContent = '网络错误：' + e.message }
}
async function schedToggle(name, enabled) {
  try { const r = await api('/api/schedule-save', { name, enabled: enabled === true || enabled === 'true' }); if (r.ok) location.reload() } catch (e) {}
}
async function schedDel(name) {
  if (!confirm('删除定时任务「' + name + '」？')) return
  try { const r = await api('/api/schedule-delete', { name }); if (r.ok) location.reload() } catch (e) {}
}
async function schedCancel(id) {
  if (!confirm('取消这条一次性提醒？')) return
  try {
    const r = await api('/api/schedule-cancel', { id })
    if (r.ok) location.reload()
    else alert(r.error || '取消失败')
  } catch (e) { alert('网络错误：' + e.message) }
}
function keyOpen(p) {
  const box = document.getElementById('keybox_' + p)
  box.style.display = box.style.display === 'none' ? 'block' : 'none'
  document.getElementById('keymsg_' + p).textContent = ''
}
async function keySubmit(p) {
  const msg = document.getElementById('keymsg_' + p)
  const key = document.getElementById('keyin_' + p).value.trim()
  if (!key) { msg.textContent = '请先粘贴 key'; return }
  msg.textContent = '验证中…'
  try {
    const r = await api('/api/subscribe-key', { provider: p, key })
    if (r.ok) { msg.textContent = r.warn ? ('已保存：' + r.warn) : '绑定成功'; setTimeout(() => location.reload(), 900) }
    else msg.textContent = r.error || '绑定失败'
  } catch (e) { msg.textContent = '网络错误：' + e.message }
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
        document.getElementById('mState').innerHTML = '<span class="ok">绑定成功</span>'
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
async function rmMySkill(key) {
  if (!confirm('移除这个 skill？你的 Agent 将不再使用它')) return
  const r = await api('/api/skill', { action: 'remove', key })
  if (r.ok) location.reload()
  else alert(r.error || '移除失败')
}
async function editMySummary(key) {
  const el = document.getElementById('md_' + key.replace(/[^A-Za-z0-9_-]/g, '_'))
  const v = prompt('给这个 skill 写一句中文简介（只你自己看得到）：', (el && el.dataset.raw) || '')
  if (v === null) return
  const r = await api('/api/skill', { action: 'summary', key, summaryZh: v.trim() })
  if (r.ok) location.reload()
  else alert(r.error || '保存失败')
}
async function forkSkill(key, name) {
  if (!confirm('复制「' + name + '」到我的 Skills？会附来源注释，之后可自行调整；同名时你的副本优先生效。')) return
  const r = await api('/api/skill', { action: 'fork', key })
  if (r.ok) location.reload()
  else alert(r.error || '复制失败')
}
// ── H-0028 指定用户分享 ──────────────────────────────────────
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  })
}
async function shareSkill(key, name) {
  const t = await api('/api/share-targets', null, 'GET')
  if (!t.ok) { alert(t.error || '无法读取同事列表'); return }
  if (!t.targets.length) { alert('暂无其他已激活用户可分享'); return }
  const old = document.getElementById('shareDlg')
  if (old) old.remove()
  const wrap = document.createElement('div')
  wrap.id = 'shareDlg'
  wrap.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:1000;display:flex;align-items:center;justify-content:center'
  const rows = t.targets.map(function (x) {
    const dept = x.orgLabel ? '<span class="tiny" style="opacity:.6;margin-left:auto">' + esc(x.orgLabel) + '</span>' : ''
    return '<label style="display:flex;gap:8px;align-items:center;padding:7px 4px;cursor:pointer"><input type="radio" name="shareTo" value="' + esc(x.uid) + '"><span>' + esc(x.name) + '</span>' + dept + '</label>'
  }).join('')
  wrap.innerHTML = '<div style="background:var(--bg-1,#fff);color:inherit;border-radius:12px;max-width:340px;width:92%;padding:18px 20px;max-height:70vh;overflow:auto">'
    + '<b>分享「' + esc(name) + '」给同事</b>'
    + '<div class="tiny" style="margin:6px 0 10px;opacity:.75">对方在自己后台确认后生效；你更新时对方未修改的副本自动跟随，也可随时撤回。内容会先过隐私扫描。</div>'
    + rows
    + '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px">'
    + '<button class="btn ghost sm" onclick="document.getElementById(&quot;shareDlg&quot;).remove()">取消</button>'
    + '<button class="btn sm" id="shareGo">分享</button></div></div>'
  document.body.appendChild(wrap)
  document.getElementById('shareGo').onclick = async function () {
    const sel = wrap.querySelector('input[name=shareTo]:checked')
    if (!sel) { alert('先选一位同事'); return }
    const r = await api('/api/skill', { action: 'share', key: key, toUid: sel.value })
    if (r.ok) { wrap.remove(); alert('已发出，等对方确认'); loadShares() }
    else alert(r.error || '分享失败')
  }
}
async function shareDecideUi(id, accept) {
  if (!accept && !confirm('拒绝这次分享？')) return
  const r = await api('/api/skill', { action: 'share-decide', id: id, accept: accept })
  if (r.ok) location.reload()
  else alert(r.error || '操作失败')
}
async function shareRevokeUi(id, name) {
  if (!confirm('撤回「' + name + '」的分享？对方未修改的副本会被移除；改过的会保留但不再跟随你的更新。')) return
  const r = await api('/api/skill', { action: 'share-revoke', id: id })
  if (r.ok) loadShares()
  else alert(r.error || '撤回失败')
}
async function loadShares() {
  const inbox = document.getElementById('shareInbox')
  const out = document.getElementById('shareOut')
  if (!inbox || !out) return
  const r = await api('/api/skill-shares', null, 'GET')
  if (!r.ok) return
  const pend = (r.incoming || []).filter(function (s) { return s.status === 'pending' })
  inbox.innerHTML = pend.length
    ? '<div class="card" style="padding:14px 20px;margin-bottom:14px;border-left:3px solid var(--accent,#3b82f6)">'
      + '<div class="sect-t">同事分享待确认（' + pend.length + '）</div>'
      + pend.map(function (s) {
        return '<div style="display:flex;gap:10px;align-items:center;padding:7px 0;flex-wrap:wrap">'
          + '<b>' + esc(s.name) + '</b><span class="tiny" style="opacity:.75">来自 ' + esc(s.fromName) + '</span>'
          + '<span style="flex:1"></span>'
          + '<button class="btn sm" onclick="shareDecideUi(&quot;' + esc(s.id) + '&quot;,true)">接受</button>'
          + '<button class="btn ghost sm" onclick="shareDecideUi(&quot;' + esc(s.id) + '&quot;,false)">拒绝</button></div>'
      }).join('') + '</div>'
    : ''
  const mineOut = (r.outgoing || []).filter(function (s) { return s.status !== 'rejected' })
  const stLabel = { pending: '待确认', accepted: '对方使用中', revoked: '已撤回' }
  out.innerHTML = mineOut.length
    ? '<div class="card" style="padding:14px 20px;margin-top:14px">'
      + '<div class="sect-t">我发出的分享（' + mineOut.length + '）</div>'
      + mineOut.map(function (s) {
        const st = stLabel[s.status] || s.status
        const note = s.status === 'accepted' && !s.copyPresent ? '（对方已移除副本）' : s.status === 'revoked' && s.copyPresent ? '（对方保留了修改版）' : ''
        return '<div style="display:flex;gap:10px;align-items:center;padding:7px 0;flex-wrap:wrap">'
          + '<b>' + esc(s.name) + '</b><span class="tiny" style="opacity:.75">给 ' + esc(s.toName) + ' · ' + esc(st) + esc(note) + '</span>'
          + '<span style="flex:1"></span>'
          + (s.status === 'pending' || s.status === 'accepted'
            ? '<button class="btn ghost sm" onclick="shareRevokeUi(&quot;' + esc(s.id) + '&quot;,&quot;' + esc(s.name) + '&quot;)">撤回</button>'
            : '')
          + '</div>'
      }).join('') + '</div>'
    : ''
}
loadShares()
${SKILLS_TABLE_JS}
${MEMORY_JS}
${shellTabJs(['overview', 'memory', 'profile', 'skills', 'schedule', 'runtime'])}
</script>`
  return page('我的 Agent · H 平台', body, { shell: true })
}
