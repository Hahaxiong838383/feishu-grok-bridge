#!/usr/bin/env node
// 记忆 tab 混合版语法门（铁律 6）：模板字符串会把 \n 解析成真实换行 →
// script 块静默不执行。渲染真实页面，逐个 script 块喂 node:vm 编译；
// 再断言新 DOM 锚与旧引用清零。任何一项失败 exit 1。
import vm from 'node:vm'
const { dashboardPage } = await import(new URL('../control-plane/lib/html.mjs', import.meta.url).href)
const { H_VERSION } = await import(new URL('../control-plane/lib/version.mjs', import.meta.url).href)

const html = dashboardPage(
  { uid: 'u-test', name: '测试', engine: 'grok', org: '', role: 'user' },
  { agents: [], mySkills: [], sharedSkills: [], schedules: [], memory: { totals: { pages: 9 } } },
)
let failed = false
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'OK ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
  if (!ok) failed = true
}

// 1) 每个 script 块必须能独立编译（语法级；不执行）
const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
check(blocks.length > 0, `提取到 ${blocks.length} 个 script 块`)
blocks.forEach((code, i) => {
  try {
    new vm.Script(code)
    check(true, `script#${i} 语法可编译 (${code.length} chars)`)
  } catch (e) {
    check(false, `script#${i} 语法错误`, e.message)
    const line = Number(/<anonymous>:(\d+)/.exec(e.stack || '')?.[1])
    if (line) console.log('  上下文:', code.split('\n').slice(line - 3, line + 2).join(' ⏎ '))
  }
})

// 2) 新 DOM 锚齐全
for (const anchor of ['id="memMeters"', 'id="memConflicts"', 'id="memDwrap"', 'id="memMetaOpts"',
  'id="memDT"', 'id="memSrc"', 'id="memExpRow"', 'class="memsplit"', 'memroot']) {
  check(html.includes(anchor), `DOM 锚存在: ${anchor}`)
}
// 3) 旧 DOM 引用清零（残留 getElementById 会在运行时 null.replaceChildren 崩掉整段脚本）
for (const stale of ['memCnt', 'memVec', 'memLifecycle', 'memCognitive', 'memKind', 'memPinned', 'memMetaControls', 'memgrid', 'class="memlist"']) {
  const hit = html.includes(stale)
  check(!hit, `旧引用已清: ${stale}`, hit ? '仍出现在页面里' : '')
}
// 4) JS 关键函数与调用点在输出里
for (const fn of ['function memMetersRender', 'function memMetaRender', 'function memIsMobile',
  'memMetersRender()', 'memMetaRender()', "classList.add('open')"]) {
  check(html.includes(fn), `JS 片段存在: ${fn}`)
}
// 5) 版本号已注入——取 version.mjs 单一真源，锚定顶栏 badge 文本节点 `>ver<`。
// 裸 includes(版本串) 会被源码注释里的版本标注撞中（html.mjs 有「（v1.37.1）」注释，
// 升到 v1.38.0 时旧断言靠它假绿过一次）；写死版本串则每次发版都要手改这里。
check(html.includes('>' + H_VERSION + '<'), `版本号 ${H_VERSION} 已注入页面（badge 文本）`)
// 6) 判决进度反馈（v1.37.1）：点击瞬间在途态、他卡禁用、完成横幅
for (const frag of ['MEM_CF_BUSY = { id:c.id, choice }', '正在校准：写回两处', 'busyElse', 'b.disabled=true',
  'memcf-done', '已校准，两处说法已改成一致', "MEM_CF_BUSY.choice==='dismiss'"]) {
  check(html.includes(frag), `进度反馈片段存在: ${frag.slice(0, 28)}`)
}
// 点击后必须先渲染在途态再发请求（反馈不等 fetch）——源码顺序断言
const resolveFn = html.match(/function memResolve[\s\S]*?\n}/)[0]
check(resolveFn.indexOf('memConflictsRender()') < resolveFn.indexOf('memOp('), 'memResolve 先渲染在途态再发 op')
check(resolveFn.includes('if(MEM_PENDING || MEM_CF_BUSY) return'), 'memResolve 有双在途拦截')

console.log(failed ? '—— 结论：存在失败项' : '—— 结论：语法门全过')
process.exit(failed ? 1 : 0)
