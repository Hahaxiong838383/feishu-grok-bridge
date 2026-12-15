import { readFile } from 'node:fs/promises'

export async function readActiveSeatUser({ uid, appId, executionSite, boundOpenId }, file = '/srv/h-platform/users.json') {
  const { users } = JSON.parse(await readFile(file, 'utf8'))
  const user = users.find(row => row.uid === uid && row.appId === appId && row.executionSite === executionSite)
  if (!user || user.active !== true || user.feishuOpenId !== boundOpenId || user.engine !== 'antigravity') {
    throw new Error('当前助手未选用 Antigravity')
  }
  return user
}
