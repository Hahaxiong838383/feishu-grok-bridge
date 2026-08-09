/**
 * v1.51.0 · Owner Bot 的 grok 自定义端点绑定 —— 元数据存储。
 *
 * 为什么不进 users store：owner 不是租户。users store 的每一条记录都会被
 * `/internal/users` 下发到执行面、被 h-user.mjs 同步器当作「要启动的 App」，
 * 塞一条 kind=owner 的伪用户进去，等于让整条租户链（四个逐字段白名单、
 * 热加载、hot-patch）都多出一个要小心绕开的特例。独立文件 + 独立接口，
 * 租户链一个字不用改（这是川哥定的 O2：不能动到租户）。
 *
 * 这里只存**非敏感元数据**（host / 模型列表 / 选中模型 / 上下文窗口）。
 * API key 走 vault（键 'owner'，与租户的 personId/uid 键空间形状不撞——
 * 租户 uid 恒为 u-<hash10>，person 为 p- 前缀）。
 */
import fs from 'node:fs/promises'

import { atomicWriteJson, withFileMutationQueue } from './file-mutation-queue.mjs'

const EMPTY = Object.freeze({ v: 1, bound: false })

function normalizeState(parsed) {
  if (!parsed || typeof parsed !== 'object' || !parsed.bound) return { ...EMPTY }
  return {
    v: 1,
    bound: true,
    baseUrl: String(parsed.baseUrl || ''),
    host: String(parsed.host || ''),
    model: String(parsed.model || ''),
    contextWindow: Number(parsed.contextWindow) || 0,
    models: Array.isArray(parsed.models) ? parsed.models : [],
    modelsAt: String(parsed.modelsAt || ''),
    boundAt: String(parsed.boundAt || ''),
  }
}

export function createOwnerEndpointStore(file, { log = () => {} } = {}) {
  async function load() {
    try {
      return normalizeState(JSON.parse(await fs.readFile(file, 'utf8')))
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        // 文件坏了按未绑定处理并 warn——owner 的 grok 有 auth.json 兜底，
        // 宁可静默回落官方端点，也不能让所有 owner 任务因解析错误全灭。
        log('owner endpoint store parse error', String(error?.message || error).slice(0, 140))
      }
      return { ...EMPTY }
    }
  }

  async function save(next) {
    return withFileMutationQueue(file, async () => {
      const state = normalizeState(next)
      await atomicWriteJson(file, state, { mode: 0o600 })
      await fs.chmod(file, 0o600)
      return state
    })
  }

  async function update(patch) {
    return withFileMutationQueue(file, async () => {
      let current
      try {
        current = normalizeState(JSON.parse(await fs.readFile(file, 'utf8')))
      } catch {
        current = { ...EMPTY }
      }
      const state = normalizeState({ ...current, ...patch })
      await atomicWriteJson(file, state, { mode: 0o600 })
      await fs.chmod(file, 0o600)
      return state
    })
  }

  async function clear() {
    return save({ ...EMPTY })
  }

  return { load, save, update, clear }
}
