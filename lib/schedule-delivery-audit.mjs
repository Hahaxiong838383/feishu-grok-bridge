/**
 * 晨报送达 watchdog 的对账面（2026-09-04 · 方案 A）。
 *
 * 判「任务真的把消息发出去了」不信 Bot 自述、不信任务 result——只认
 * lark-cli 审计日志（ro-bind wrapper 记的调用事实，见 sandbox.mjs 审计段）。
 * 事故背景：张雨琦晨报 grok 撞 500 后「泄气早退」，把中途独白当最终回复
 * 2 分钟交卷；runner 只认「正常退出=完成」，用户收到 173 字独白，晨报没发。
 *
 * 日志格式（TSV，实证 2026-09-04）：
 *   2026-09-04T03:10:27Z\tuid=u-9a037b10f7\tpid=620\tcmd=im +messages-send --as ...\tas=user
 * ⚠️ 格式是 wrapper 定的，不是 JSON——别拿 json.parse 去解析（当天踩过）。
 */
import fs from 'node:fs/promises'
import path from 'node:path'

/** 发送类子命令全集（2026-09-04 从两站全量 audit 实测枚举，别凭记忆加）。 */
const SEND_CMD_RE = /\bcmd=im \+(messages-send|messages-reply|send-file|send)\b/

/**
 * 数 audit 里 sinceMs 之后该 uid 的真实发送调用。
 * fail-open 语义由调用方掌握：文件不存在返回 {available:false}——调用方必须
 * 把「audit 不可用」与「0 次发送」区分开（阴性结果二义性）。
 */
export async function countDeliverySends({ auditDir, uid, sinceMs }) {
  const file = path.join(auditDir, `${uid}.log`)
  let raw
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { available: false, sends: 0 }
    throw error
  }
  let sends = 0
  for (const line of raw.split('\n')) {
    if (!SEND_CMD_RE.test(line)) continue
    const ts = Date.parse(line.slice(0, line.indexOf('\t')))
    if (Number.isFinite(ts) && ts >= sinceMs) sends += 1
  }
  return { available: true, sends }
}
