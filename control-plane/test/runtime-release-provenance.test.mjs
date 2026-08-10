import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  RUNTIME_RELEASE_PROVENANCE_FILE,
  buildRuntimeReleaseProvenanceManifest,
  createRuntimeReleaseProvenanceInspector,
  inspectRuntimeReleaseProvenance,
} from '../lib/runtime-release-provenance.mjs'

async function fixture(t) {
  const appRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'h-release-provenance-'))
  t.after(() => fs.rm(appRoot, { recursive: true, force: true }))
  await fs.mkdir(path.join(appRoot, 'lib'), { recursive: true })
  await fs.writeFile(path.join(appRoot, 'server.mjs'), 'export const server = true\n')
  await fs.writeFile(path.join(appRoot, 'lib/version.mjs'), "export const H_VERSION = 'v1.57.0'\n")
  const manifest = await buildRuntimeReleaseProvenanceManifest({
    appRoot,
    files: ['server.mjs', 'lib/version.mjs'],
    sourceCommit: 'a'.repeat(40),
    releaseId: '20260810-170000-task6-r',
    version: 'v1.57.0',
    generatedAt: '2026-08-10T09:00:00Z',
  })
  const manifestPath = path.join(appRoot, RUNTIME_RELEASE_PROVENANCE_FILE)
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  return { appRoot, manifest, manifestPath }
}

test('runtime release provenance reports in_sync and exposes only the safe summary', async (t) => {
  const { appRoot, manifest, manifestPath } = await fixture(t)
  const summary = await inspectRuntimeReleaseProvenance({
    appRoot,
    manifestPath,
    now: () => new Date('2026-08-10T09:05:00Z'),
  })

  assert.deepEqual(summary, {
    sourceCommit: 'a'.repeat(40),
    releaseId: '20260810-170000-task6-r',
    fileSetHash: manifest.fileSetHash,
    state: 'in_sync',
    trackedFiles: 2,
    mismatchCount: 0,
    checkedAt: '2026-08-10T09:05:00.000Z',
  })
  assert.deepEqual(Object.keys(summary).sort(), [
    'checkedAt',
    'fileSetHash',
    'mismatchCount',
    'releaseId',
    'sourceCommit',
    'state',
    'trackedFiles',
  ])
})

test('runtime release provenance detects tampering and recovers after restore', async (t) => {
  const { appRoot, manifestPath } = await fixture(t)
  const target = path.join(appRoot, 'server.mjs')
  const original = await fs.readFile(target)

  assert.equal((await inspectRuntimeReleaseProvenance({ appRoot, manifestPath })).state, 'in_sync')
  await fs.writeFile(target, 'tampered\n')
  const drifted = await inspectRuntimeReleaseProvenance({ appRoot, manifestPath })
  assert.equal(drifted.state, 'drifted')
  assert.equal(drifted.mismatchCount, 1)

  await fs.writeFile(target, original)
  const restored = await inspectRuntimeReleaseProvenance({ appRoot, manifestPath })
  assert.equal(restored.state, 'in_sync')
  assert.equal(restored.mismatchCount, 0)
})

test('runtime release provenance cache avoids repeated hashing but supports forced verification', async (t) => {
  const { appRoot, manifestPath } = await fixture(t)
  let clock = new Date('2026-08-10T09:00:00Z')
  const inspector = createRuntimeReleaseProvenanceInspector({
    appRoot,
    manifestPath,
    cacheTtlMs: 10_000,
    now: () => clock,
  })
  assert.equal((await inspector.inspect()).state, 'in_sync')
  await fs.writeFile(path.join(appRoot, 'server.mjs'), 'tampered\n')
  clock = new Date('2026-08-10T09:00:05Z')
  assert.equal((await inspector.inspect()).state, 'in_sync')
  assert.equal((await inspector.inspect({ force: true })).state, 'drifted')
})

test('missing or internally inconsistent manifest fails closed as unverified', async (t) => {
  const { appRoot, manifest, manifestPath } = await fixture(t)
  await fs.rm(manifestPath)
  assert.deepEqual((await inspectRuntimeReleaseProvenance({ appRoot, manifestPath })).state, 'unverified')

  await fs.writeFile(manifestPath, JSON.stringify({
    ...manifest,
    fileSetHash: 'b'.repeat(64),
    privatePath: '/srv/h-control/app',
    error: 'must-not-leak',
  }))
  const summary = await inspectRuntimeReleaseProvenance({ appRoot, manifestPath })
  assert.equal(summary.state, 'unverified')
  assert.doesNotMatch(JSON.stringify(summary), /srv\/h-control|must-not-leak/)
})

test('manifest builder rejects traversal and symlinked runtime files', async (t) => {
  const { appRoot } = await fixture(t)
  await assert.rejects(
    buildRuntimeReleaseProvenanceManifest({
      files: ['server.mjs'],
      sourceCommit: 'a'.repeat(40),
      releaseId: '20260810-task6-r',
      version: 'v1.57.0',
    }),
    /app root is required/,
  )
  await assert.rejects(
    buildRuntimeReleaseProvenanceManifest({
      appRoot,
      files: ['../secret'],
      sourceCommit: 'a'.repeat(40),
      releaseId: '20260810-task6-r',
      version: 'v1.57.0',
    }),
    /inside app root/,
  )
  await fs.symlink(path.join(appRoot, 'server.mjs'), path.join(appRoot, 'linked-server.mjs'))
  await assert.rejects(
    buildRuntimeReleaseProvenanceManifest({
      appRoot,
      files: ['linked-server.mjs'],
      sourceCommit: 'a'.repeat(40),
      releaseId: '20260810-task6-r',
      version: 'v1.57.0',
    }),
    /regular file/,
  )
})
