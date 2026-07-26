/**
 * H · 平台告警的送达目标：平台自己出问题时，这条消息发给谁。
 *
 * ## 为什么要单独一份
 *
 * 现有的主动推送（补授权卡、升级确认卡、权限卡）都有**天然收件人** ——
 * 那条待办记录里就写着该找哪个用户的 open_id。**平台级告警没有**：
 * 「运维通道断了」这件事的收件人是管理员本人，而这个身份在配置里并不存在。
 * 现网 `ALLOW_OPEN_IDS` 是空的（owner Bot 靠"只有管理员一个人在用"来保证安全，
 * 不靠白名单），所以没有任何一处配置写着"管理员是谁"。
 *
 * 解法有两条腿：
 *
 * 1. **观察**：记下最近一次跟 owner Bot 单聊的会话，落盘保存。
 * 2. **兜底**：owner 凭据里的 `openId` 就是当初扫码授权的那个人（= 管理员本人，
 *    Bot 的白名单也是拿它建的）。飞书发消息支持 `receive_id_type=open_id` 直发，
 *    不需要先有 chat_id —— 所以**一条消息都没收到过也能告警**。
 *    这条是 2026-07-26 自检时补的：第一版只有观察，于是从装完机器到管理员
 *    开口之前那段时间告警发不出去，而那恰恰是最容易出问题的时候。
 *
 * 优先级：`H_ALERT_CHAT_ID`（显式指定）> 观察到的 owner 单聊 > owner 凭据 openId。
 * 全都没有 → **如实返回 null 让调用方记日志**，不假装发成功
 *（告警系统自己静默失败，正是本轮要治的那类病）。
 *
 * 只认单聊：群里发平台告警会打扰无关的人。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { evolveRoot } from './evolve-log.mjs'

/** 与 advisor-latest.json 等 bridge 自身状态同目录。 */
function targetFile(bridgeRoot) {
  return path.join(evolveRoot(bridgeRoot), 'alert-target.json')
}

/**
 * 读送达目标。
 *
 * 返回的是**发送参数**（receiveId + receiveIdType）而不是裸 chatId ——
 * 兜底那条走的是 open_id 直发，两者的 receive_id_type 不一样，
 * 让调用方去猜就迟早猜错。
 *
 * @param {string} bridgeRoot
 * @param {{fallbackOpenId?: string}} [opts] owner 凭据里的扫码人 open_id
 * @returns {Promise<{receiveId:string, receiveIdType:'chat_id'|'open_id', source:string}|null>}
 */
export async function loadAlertTarget(bridgeRoot, { fallbackOpenId = '' } = {}) {
  const forced = String(process.env.H_ALERT_CHAT_ID || '').trim()
  if (forced) return { receiveId: forced, receiveIdType: 'chat_id', source: 'env' }
  try {
    const o = JSON.parse(await fs.readFile(targetFile(bridgeRoot), 'utf8'))
    if (o?.chatId) {
      return { receiveId: String(o.chatId), receiveIdType: 'chat_id', source: 'observed' }
    }
  } catch {
    /* 没观察到就走兜底 */
  }
  const fb = String(fallbackOpenId || '').trim()
  if (fb) return { receiveId: fb, receiveIdType: 'open_id', source: 'owner-cred' }
  return null
}

/**
 * 记下一次 owner 单聊。**只在变化时落盘** —— 每条消息都写一次文件是白费 IO。
 * 内部吞掉全部异常：这是尽力而为的旁路，绝不能影响正在处理的那条消息。
 *
 * @param {string} bridgeRoot
 * @param {{chatId:string, openId?:string}} p
 */
export async function recordAlertTarget(bridgeRoot, { chatId, openId = '' }) {
  if (!chatId) return null
  try {
    const file = targetFile(bridgeRoot)
    let prev = null
    try {
      prev = JSON.parse(await fs.readFile(file, 'utf8'))
    } catch {
      /* 第一次跑，没有旧文件 */
    }
    if (prev?.chatId === chatId && prev?.openId === openId) return prev
    const row = { chatId: String(chatId), openId: String(openId || ''), at: new Date().toISOString() }
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, `${JSON.stringify(row, null, 2)}\n`, 'utf8')
    return row
  } catch {
    return null
  }
}
