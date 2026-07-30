#!/usr/bin/env node
import assert from 'node:assert/strict'
import {
  parseEvolveDecision,
  buildDecisionPackage,
  evolveDecisionButtons,
  evolveProposalButtons,
  formatDecisionCard,
} from '../lib/evolve-advisor.mjs'

let n = 0
function ok(m) {
  n++
  console.log('  ✓', m)
}

console.log('evolve-advisor')
assert.equal(parseEvolveDecision('同意进化').kind, 'agree')
assert.equal(parseEvolveDecision('同意进化 产品').role, 'pm')
assert.equal(parseEvolveDecision('应用提案').kind, 'apply')
assert.equal(parseEvolveDecision('跳过进化').kind, 'skip')
assert.equal(parseEvolveDecision('随便聊聊').kind, 'none')
ok('parse decisions')

const pkg = buildDecisionPackage({
  ready: true,
  score: 6,
  minScore: 4,
  reasons: ['近7天失败/错误摩擦 5 条（≥3）'],
  metrics: {
    days: 7,
    errors: 5,
    corrects: 0,
    maxTurns: 2,
    oks: 10,
    promptOk: 3,
    pendingProposals: 1,
  },
})
const card = formatDecisionCard(pkg)
assert.match(card, /预期收益/)
assert.match(card, /劣势/)
assert.match(card, /接受建议/)
assert.doesNotMatch(card, /回复\s*\*\*同意进化/)
ok('decision card')

const decisionButtons = evolveDecisionButtons({ decisionId: 'decision-1', role: 'pm' })
assert.deepEqual(decisionButtons.map((button) => button.value.cmd), [
  'evolve_accept',
  'evolve_detail',
  'evolve_ignore',
])
assert.ok(decisionButtons.every((button) => button.value.decisionId === 'decision-1'))
assert.ok(decisionButtons.every((button) => button.value.role === 'pm'))
ok('decision buttons')

const proposalButtons = evolveProposalButtons({ decisionId: 'decision-2', role: 'ai' })
assert.deepEqual(proposalButtons.map((button) => button.value.cmd), [
  'evolve_apply',
  'evolve_detail',
  'evolve_ignore',
])
assert.ok(proposalButtons.every((button) => button.value.decisionId === 'decision-2'))
assert.ok(proposalButtons.every((button) => button.value.role === 'ai'))
ok('proposal buttons')

console.log(`\nevolve-advisor: ${n} passed`)
