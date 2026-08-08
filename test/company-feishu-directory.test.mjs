import test from 'node:test'
import assert from 'node:assert/strict'

import { createCompanyFeishuDirectory } from '../lib/company-feishu-directory.mjs'

function response(body) {
  return { ok: true, status: 200, json: async () => body }
}

test('公司通讯录递归枚举部门并只输出最小员工字段', async () => {
  const calls = []
  const fetchImpl = async (url) => {
    const target = new URL(url)
    calls.push(target.pathname + target.search)
    if (target.pathname.endsWith('/tenant_access_token/internal')) {
      return response({ code: 0, tenant_access_token: 'token', expire: 7200 })
    }
    if (target.pathname.endsWith('/contact/v3/scopes')) {
      return response({ code: 0, data: { department_ids: ['od_root'] } })
    }
    if (target.pathname.includes('/departments/od_root/children')) {
      return response({ code: 0, data: { items: [{ open_department_id: 'od_child' }], has_more: false } })
    }
    if (target.searchParams.get('department_id') === 'od_root') {
      return response({ code: 0, data: { items: [{ open_id: 'ou_root_user', name: '根部门员工', department_ids: ['od_root'], email: 'hidden@example.com', mobile: '13800000000' }], has_more: false } })
    }
    if (target.searchParams.get('department_id') === 'od_child') {
      return response({ code: 0, data: { items: [{ open_id: 'ou_child_user', name: '子部门员工', department_ids: ['od_child'], email: 'hidden@example.com' }], has_more: false } })
    }
    throw new Error(`unexpected URL ${target}`)
  }
  const directory = createCompanyFeishuDirectory({
    appId: 'cli_test',
    appSecret: 's'.repeat(32),
    fetchImpl,
    now: () => 1_800_000_000_000,
  })
  const result = await directory.listPeople()
  assert.equal(result.scopeDepartmentCount, 1)
  assert.equal(result.departmentCount, 2)
  assert.deepEqual(result.people, [
    { personId: 'feishu:ou_root_user', displayName: '根部门员工', departmentKey: 'od_root', attributes: { source: 'feishu-directory', departmentIds: ['od_root'] } },
    { personId: 'feishu:ou_child_user', displayName: '子部门员工', departmentKey: 'od_child', attributes: { source: 'feishu-directory', departmentIds: ['od_child'] } },
  ])
  assert.equal(JSON.stringify(result).includes('hidden@example.com'), false)
  assert.equal(JSON.stringify(result).includes('13800000000'), false)
  assert.equal(calls.filter((value) => value.includes('tenant_access_token')).length, 1)
})
