import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { dashboardPage } from '../lib/html.mjs'

const serverSource = await fs.readFile(new URL('../server.mjs', import.meta.url), 'utf8')
const dashboard = dashboardPage(
  { uid: 'u1', name: '测试用户', engine: 'grok', appId: 'cli_1', xai: {}, kimi: {} },
  { mySkills: [], sharedSkills: [] },
)

test('行为规则文件在服务端可编辑白名单中', () => {
  assert.match(serverSource, /PROFILE_KEYS\s*=\s*\[[^\]]*'rules'/s)
})

test('保存后等待执行结果和新镜像，不立即用旧快照覆盖编辑框', () => {
  assert.ok(dashboard.includes('MEM_PENDING'))
  assert.ok(dashboard.includes('等待执行机确认'))
  assert.ok(dashboard.includes('verify(d.mirror)'))
  assert.ok(dashboard.includes('memTextEqual(x.content,content)'), '记忆保存未兼容 ai-memory 自动元数据头')
  assert.ok(dashboard.includes('acceptDone:true'), '恢复默认必须允许“本来就是默认”的无变化成功')
  assert.doesNotMatch(dashboard, /if\(!d\.ok\)[\s\S]{0,120}memLoad\(\); return true/)
})

test('记忆与配置保存按钮都有忙碌态控制', () => {
  for (const id of ['memNewBtn', 'memSaveBtn', 'memDelBtn', 'profSaveBtn', 'profResetBtn']) {
    assert.ok(dashboard.includes(`id="${id}"`), `缺少 ${id}`)
  }
  assert.ok(dashboard.includes('id="memStatus"'), '记忆页缺少保存状态回显')
  assert.ok(dashboard.includes('id="profStatus"'), '人格页缺少保存状态回显')
})

test('用户后台可新建记忆，路径由服务端生成并沿用执行机队列确认', () => {
  assert.ok(dashboard.includes('＋ 新建记忆'))
  assert.ok(dashboard.includes('function memNew()'))
  assert.ok(dashboard.includes("action:'create'"))
  assert.ok(dashboard.includes("onQueued:(d)=>{ createdPath=d.path||'' }"))
  assert.match(serverSource, /\['create', 'edit', 'delete'/)
  assert.match(serverSource, /grok\/manual\/\$\{new Date\(\)\.toISOString\(\)\.slice\(0, 10\)\}\/\$\{crypto\.randomUUID\(\)\.slice\(0, 8\)\}\.md/)
  assert.match(serverSource, /kind === 'create' && r\.ok \? \{ path: op\.path \}/)
})

test('人格配置索引只读展示，不混入可编辑正文', () => {
  assert.ok(dashboard.includes('这四份配置如何配合（平台维护，只读）'))
  assert.ok(dashboard.includes('不会混进下方编辑框'))
})
