#!/usr/bin/env node
/**
 * Proactive evolve advisor CLI + notify via lark-cli (bot).
 * Default: score + print package. --notify sends Feishu DM if ready.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  scoreEvolveReadiness,
  buildDecisionPackage,
  formatDecisionCard,
  shouldNotify,
  loadAdvisorState,
  saveAdvisorState,
  parseEvolveDecision,
} from '../../lib/evolve-advisor.mjs'
import { evolveRoot } from '../../lib/evolve-log.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../..')

function has(flag) {
  return process.argv.includes(`--${flag}`)
}
function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`)
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]
  return def
}

function runNode(script, args = []) {
  return spawnSync(process.execPath, [path.join(__dirname, script), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: process.env,
  })
}

async function notifyFeishu(body, title) {
  const userId =
    process.env.EVOLVE_NOTIFY_OPEN_ID ||
    process.env.ALLOW_OPEN_IDS?.split(/[,\s]+/).filter(Boolean)[0] ||
    'ou_6bde3a204c8499a3b6c26677c7c9a070'
  const text = `${title}\n\n${body}`
  const r = spawnSync(
    'lark-cli',
    [
      'im',
      '+messages-send',
      '--as',
      'bot',
      '--user-id',
      userId,
      '--text',
      text.slice(0, 3500),
      '--format',
      'json',
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        LARK_CLI_NO_PROXY: '1',
        NO_PROXY: 'localhost,127.0.0.1,.feishu.cn,.larksuite.com',
      },
    },
  )
  return {
    status: r.status,
    stdout: r.stdout?.slice(0, 500),
    stderr: r.stderr?.slice(0, 300),
  }
}

async function main() {
  // sub: parse decision text
  if (has('parse')) {
    console.log(JSON.stringify(parseEvolveDecision(arg('text', '')), null, 2))
    return
  }

  // ensure mine exists for better scoring
  if (!has('no-mine')) {
    runNode('mine-friction.mjs', ['--days', arg('days', '7')])
  }

  const score = await scoreEvolveReadiness(ROOT, { days: Number(arg('days', '7')) })
  const pkg = buildDecisionPackage(score)
  const card = formatDecisionCard(pkg)
  const state = await loadAdvisorState(ROOT)
  const gate = await shouldNotify(ROOT, score, state, { force: has('force') })

  const out = {
    ok: true,
    score: score.score,
    ready: score.ready,
    notify: gate,
    package: pkg,
    cardPreview: card.slice(0, 500),
  }

  await fs.mkdir(evolveRoot(ROOT), { recursive: true })
  await fs.writeFile(
    path.join(evolveRoot(ROOT), 'advisor-latest.json'),
    `${JSON.stringify({ ...out, card }, null, 2)}\n`,
    'utf8',
  )

  if (has('notify') && gate.yes) {
    const n = await notifyFeishu(card, pkg.title)
    state.lastNotifyAt = new Date().toISOString()
    state.lastScore = score.score
    state.pending = {
      at: state.lastNotifyAt,
      score: score.score,
      reasons: score.reasons,
    }
    state.cooldownUntil = new Date(Date.now() + Number(process.env.EVOLVE_ADVISOR_COOLDOWN_MS || 86400000)).toISOString()
    await saveAdvisorState(ROOT, state)
    out.notified = n
  } else if (has('notify') && !gate.yes) {
    out.notified = { skipped: true, why: gate.why }
  }

  console.log(JSON.stringify(out, null, 2))
  if (has('print-card')) console.log('\n' + card)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
