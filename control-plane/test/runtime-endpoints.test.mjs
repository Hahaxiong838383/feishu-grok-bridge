import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('运行指标写入口受 SERVICE_TOKEN 保护，管理台只读接口受管理员会话保护', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  const internal = source.slice(source.indexOf("if (p.startsWith('/internal/'))"), source.indexOf("// ── admin", source.indexOf("if (p.startsWith('/internal/'))")))
  assert.match(internal, /bearerOk\(req, SERVICE_TOKEN\)/)
  assert.match(internal, /p === '\/internal\/runtime-report'/)
  assert.match(internal, /runtimeMetrics\.ingest\(body\.report\)/)
  assert.match(source, /H_RUNTIME_SITES \|\| 'dev198,mini'/)
  const admin = source.slice(source.indexOf("const isAdmin = sessions.verifyAdminCookie"))
  assert.match(admin, /if \(!isAdmin\) return json\(res, 401/)
  assert.match(admin, /p === '\/admin\/api\/runtime'/)
  assert.match(admin, /runtimeMetrics\.view\(\)/)
})
