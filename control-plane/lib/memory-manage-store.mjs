/**
 * H-P1 · 记忆管理存储（控制面侧）：全文镜像 + 操作队列。
 *
 * 镜像：执行面推来的该用户 ai-memory 全文快照（正文已在执行面 scrub），
 *       一 uid 一文件 mode 600，仅本人会话与 admin 可读。
 * 队列：用户在后台发起的 编辑/删除/改SOUL 操作先排队；执行面轮询取走、
 *       在该用户自己的实例上执行、回报结果。控制面永远不直接碰 dev198。
 *
 * uid 一律来自会话/服务端调用方，绝不从客户端 body 取（防指到别人的库）。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { atomicWriteJson, withFileMutationQueue } from './file-mutation-queue.mjs'

const MAX_PENDING = 20
const MAX_DONE = 50

function safeUidFile(dir, uid, suffix) {
  // uid 由 store 保证格式，但文件名仍做白名单防御
  const safe = String(uid).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64)
  return path.join(dir, `${safe}.${suffix}.json`)
}

/** 队列/日志里的展示名：resolve-conflict 没有 path，别让它冒充「SOUL.md」。 */
function opDisplay(op) {
  if (op.kind === 'resolve-conflict') return `记忆校准 ${op.conflictId || ''}`.trim()
  return String(op.path || op.profileKey || 'SOUL.md')
}

export function createMemoryManageStore(dir, { log = () => {} } = {}) {
  const ready = fs.mkdir(dir, { recursive: true })

  async function readJson(file, fallback) {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'))
    } catch {
      return fallback
    }
  }
  async function writeJsonUnlocked(file, obj) {
    await ready
    await atomicWriteJson(file, obj, { mode: 0o600 })
  }
  async function writeJson(file, obj) {
    return withFileMutationQueue(file, () => writeJsonUnlocked(file, obj))
  }

  async function saveMirror(uid, mirror) {
    await writeJson(safeUidFile(dir, uid, 'mirror'), mirror)
  }
  async function getMirror(uid) {
    return readJson(safeUidFile(dir, uid, 'mirror'), null)
  }

  /**
   * 上下文装配实况（管理员白盒 B 档）。与 mirror 分开存：推送节奏不同，
   * 且它是**管理员**视角的运维数据，不进用户后台。
   */
  async function saveContext(uid, report) {
    await writeJson(safeUidFile(dir, uid, 'context'), report)
  }
  async function getContext(uid) {
    return readJson(safeUidFile(dir, uid, 'context'), null)
  }

  /** 入队。返回 op（含 id）；队列满则拒绝（防执行面失联时无限积压）。 */
  async function enqueueOp(uid, op) {
    const file = safeUidFile(dir, uid, 'ops')
    return withFileMutationQueue(file, async () => {
      const st = await readJson(file, { pending: [], done: [] })
      if (st.pending.length >= MAX_PENDING) {
        return { ok: false, error: '待执行操作过多，请稍后（执行面可能暂时离线）' }
      }
      const item = { ...op, id: crypto.randomUUID().slice(0, 8), at: new Date().toISOString() }
      st.pending.push(item)
      await writeJsonUnlocked(file, st)
      log('memory op queued', uid, op.kind, opDisplay(op))
      return { ok: true, id: item.id }
    })
  }

  async function pendingOps(uid) {
    const file = safeUidFile(dir, uid, 'ops')
    return withFileMutationQueue(file, async () => (await readJson(file, { pending: [], done: [] })).pending)
  }

  /** 执行面回报结果：pending → done（带 ok/error），done 封顶滚动。 */
  async function applyResults(uid, results) {
    const file = safeUidFile(dir, uid, 'ops')
    return withFileMutationQueue(file, async () => {
      const st = await readJson(file, { pending: [], done: [] })
      const byId = new Map(results.map((r) => [String(r.id), r]))
      const still = []
      for (const op of st.pending) {
        const r = byId.get(String(op.id))
        if (r) {
          st.done.unshift({
            id: op.id,
            kind: op.kind,
            path: opDisplay(op),
            ok: Boolean(r.ok),
            error: r.ok ? undefined : String(r.error || '').slice(0, 160),
            doneAt: new Date().toISOString(),
          })
        } else {
          still.push(op)
        }
      }
      st.pending = still
      st.done = st.done.slice(0, MAX_DONE)
      await writeJsonUnlocked(file, st)
      return { applied: results.length, pending: still.length }
    })
  }

  /** 用户/管理台展示用的队列概览。 */
  async function status(uid) {
    const file = safeUidFile(dir, uid, 'ops')
    return withFileMutationQueue(file, async () => {
      const st = await readJson(file, { pending: [], done: [] })
      return {
        pending: st.pending.map((o) => ({ id: o.id, kind: o.kind, path: opDisplay(o), at: o.at })),
        done: st.done.slice(0, 10),
      }
    })
  }

  return {
    saveMirror,
    getMirror,
    saveContext,
    getContext,
    enqueueOp,
    pendingOps,
    applyResults,
    status,
  }
}
