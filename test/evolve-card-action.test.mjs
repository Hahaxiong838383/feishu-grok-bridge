import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveEvolveCardAction } from '../lib/evolve-card-action.mjs'

const allow = new Set(['ou_owner'])
const pending = { id: 'decision-1', role: 'pm' }

test('Owner 允许名单可使用四种进化按钮', () => {
  const expected = {
    evolve_accept: 'agree',
    evolve_detail: 'detail',
    evolve_ignore: 'skip',
    evolve_apply: 'apply',
  }
  for (const [cmd, kind] of Object.entries(expected)) {
    const result = resolveEvolveCardAction({
      kind: 'owner', allow, operatorOpenId: 'ou_owner',
      value: { decisionId: 'decision-1', role: 'ai' }, pending, cmd,
    })
    assert.equal(result.ok, true, cmd)
    assert.equal(result.decision.kind, kind, cmd)
    assert.equal(result.role, 'ai', cmd)
  }
})

test('租户本人也可使用按钮，但角色强制收口为 all', () => {
  const result = resolveEvolveCardAction({
    kind: 'user', allow, operatorOpenId: 'ou_owner',
    value: { decisionId: 'decision-1', role: 'ai' }, pending, cmd: 'evolve_accept',
  })
  assert.equal(result.ok, true)
  assert.equal(result.role, 'all')
})

test('未知身份、未授权操作者和过期卡均 fail-closed', () => {
  const common = {
    allow,
    operatorOpenId: 'ou_owner',
    value: { decisionId: 'decision-1' },
    pending,
    cmd: 'evolve_accept',
  }
  assert.equal(resolveEvolveCardAction({ ...common, kind: 'system' }).ok, false)
  assert.equal(resolveEvolveCardAction({ ...common, kind: 'owner', operatorOpenId: 'ou_other' }).ok, false)
  const stale = resolveEvolveCardAction({
    ...common,
    kind: 'owner',
    value: { decisionId: 'old-decision' },
  })
  assert.equal(stale.ok, false)
  assert.match(stale.content, /过期/)
})

test('处理中卡片拒绝重复点击，非法 role 回退 pending role', () => {
  const busy = resolveEvolveCardAction({
    kind: 'owner', allow, operatorOpenId: 'ou_owner',
    value: { decisionId: 'decision-1' },
    pending: { ...pending, inFlight: 'evolve_apply' },
    cmd: 'evolve_apply',
  })
  assert.equal(busy.ok, false)
  assert.match(busy.content, /处理中/)

  const role = resolveEvolveCardAction({
    kind: 'owner', allow, operatorOpenId: 'ou_owner',
    value: { decisionId: 'decision-1', role: 'bad' }, pending,
    cmd: 'evolve_detail',
  })
  assert.equal(role.role, 'pm')
})
