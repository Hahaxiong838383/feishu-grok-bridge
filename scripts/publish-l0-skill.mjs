#!/usr/bin/env node
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseFrontmatter } from '../control-plane/lib/skills-scan.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'))
}

async function call(baseUrl, token, method, pathname, body) {
  const response = await fetch(`${String(baseUrl).replace(/\/$/, '')}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  })
  let data = null
  try {
    data = await response.json()
  } catch {
    // 下方统一报 HTTP 错误，不回显响应正文。
  }
  if (!response.ok || !data?.ok) {
    throw new Error(data?.error || `HTTP ${response.status}`)
  }
  return data
}

export async function publishL0Skill({
  file,
  name = '',
  summaryZh = '',
  baseUrl,
  token,
  sharedRoot = '/srv/h-platform/shared',
  manifestFile = '/srv/h-platform/.skills-manifest.json',
  timeoutMs = 95_000,
  pollMs = 1_000,
  verifyLocal = true,
}) {
  if (!baseUrl || !token) throw new Error('缺 H_CONTROL_URL/H_CONTROL_TOKEN')
  const content = await fs.readFile(file, 'utf8')
  const normalizedContent = content.replace(/\r\n/g, '\n').trim()
  const frontmatter = parseFrontmatter(normalizedContent)
  if (!frontmatter.name) throw new Error('SKILL.md 必须包含 frontmatter name')
  const skillName = String(name || frontmatter.name || '').trim()
  if (!skillName) throw new Error('Skill 缺 name')
  if (name && name !== frontmatter.name) throw new Error('参数 name 必须与 frontmatter name 一致')
  const expectedSha = crypto
    .createHash('sha256')
    .update(Buffer.from(normalizedContent, 'utf8'))
    .digest('hex')

  const published = await call(baseUrl, token, 'POST', '/internal/skills-publish', {
    name: skillName,
    content,
    summaryZh,
  })
  if (published.layer !== 'platform' || published.sha256 !== expectedSha) {
    throw new Error('控制面发布结果与本地内容不一致')
  }

  const deadline = Date.now() + timeoutMs
  let controlVisible = false
  let localVisible = !verifyLocal
  while (Date.now() < deadline) {
    const list = await call(baseUrl, token, 'GET', '/internal/skills')
    controlVisible = Boolean(
      list.skills?.some(
        (skill) => skill.key === skillName && skill.layer === 'platform' && skill.sha256 === expectedSha,
      ),
    )
    if (verifyLocal) {
      try {
        const localContent = await fs.readFile(
          path.join(sharedRoot, 'skills', skillName, 'SKILL.md'),
          'utf8',
        )
        const localSha = crypto.createHash('sha256').update(Buffer.from(localContent, 'utf8')).digest('hex')
        const manifest = await readJson(manifestFile)
        localVisible =
          localSha === expectedSha &&
          manifest?.installed?.[skillName]?.layer === 'platform' &&
          manifest.installed[skillName].sha256 === expectedSha
      } catch {
        localVisible = false
      }
    }
    if (controlVisible && localVisible) break
    await sleep(pollMs)
  }
  if (!controlVisible || !localVisible) {
    throw new Error(
      `L0 发布未完成验收：control=${controlVisible ? 'ok' : 'missing'} local=${localVisible ? 'ok' : 'missing'}`,
    )
  }
  return {
    name: skillName,
    sha256: expectedSha,
    changed: published.changed,
    controlVisible,
    localVisible,
  }
}

function parseArgs(argv) {
  const out = {}
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--file') out.file = argv[++index]
    else if (arg === '--name') out.name = argv[++index]
    else if (arg === '--summary') out.summaryZh = argv[++index]
    else if (arg === '--no-local-verify') out.verifyLocal = false
  }
  return out
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const args = parseArgs(process.argv.slice(2))
  if (!args.file) {
    console.error('用法: publish-l0-skill.mjs --file <SKILL.md> [--name slug] [--summary 中文简介]')
    process.exit(2)
  }
  try {
    const result = await publishL0Skill({
      ...args,
      baseUrl: process.env.H_CONTROL_URL,
      token: process.env.H_CONTROL_TOKEN,
      sharedRoot: process.env.H_SHARED_ROOT || '/srv/h-platform/shared',
      manifestFile: process.env.H_SKILLS_MANIFEST || '/srv/h-platform/.skills-manifest.json',
    })
    console.log(
      `L0 发布验收通过 name=${result.name} sha256=${result.sha256.slice(0, 12)} control=ok local=ok changed=${result.changed}`,
    )
  } catch (err) {
    console.error(`L0 发布失败：${String(err.message || err).slice(0, 240)}`)
    process.exit(1)
  }
}
