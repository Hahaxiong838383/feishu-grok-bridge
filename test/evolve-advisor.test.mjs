#!/usr/bin/env node
import assert from 'node:assert/strict'
import {
  parseEvolveDecision,
  buildDecisionPackage,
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
assert.match(card, /同意进化/)
ok('decision card')

console.log(`\nevolve-advisor: ${n} passed`)
