// 上线公告清单：把「什么时候发公告」从人肉决定改成随代码提交的事实。
//
// 需求（H-0029）原文是「每次有明确的新功能上线时，由 Bot 主动发送」。
// 第一版只做了发布工具，触发仍靠人跑 --confirm-publish——那是手动群发不是主动通知。
// 这里补的就是「明确」两个字的机器可判定形式：**清单文件存在与否**。
//
// 判定信号选行为契约版本号（不是 deploy commit）：契约版本本来就是
// 「用户可感知行为变了」的标记，改行为必须动它，改错别字不会动它；
// 用 commit 会把每次修 bug 都当成新功能推给用户。
//
// 三条 fail-closed：
//   ①清单里没有该版本 → 静默不发（**默认沉默，不是默认发**）
//   ②字段不合法 → 抛错，让部署红灯，绝不"尽力而为地发一半"
//   ③声明了 actionUrlEnv 却解析不出值 → 抛错，不静默把按钮吞掉

export const ID_RE = /^[a-z0-9][a-z0-9_.-]{3,63}$/i
const ENV_NAME_RE = /^[A-Z][A-Z0-9_]{2,63}$/
// 清单进 git，而反馈表单地址明令不得入库。这里只挡已知的敏感形状：
// 真要放这类链接，用 actionUrlEnv 在发布时解析。
export const FORBIDDEN_URL_SHAPES = ['/share/base/form/']

export const MANIFEST_DIR = 'release-announcements'

export function manifestFileName(contractVersion) {
  // 版本号直接做文件名，禁止路径穿越——它来自 healthz，属于外部输入
  const version = String(contractVersion || '')
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(version)) {
    throw new Error(`invalid contract version: ${version.slice(0, 40)}`)
  }
  return `${version}.json`
}

function text(value) {
  return String(value ?? '').trim()
}

function assertEntry(entry, index, seen) {
  const where = `announcements[${index}]`
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`${where} must be an object`)
  }
  const id = text(entry.announcementId)
  if (!ID_RE.test(id)) throw new Error(`${where}.announcementId is invalid: ${id.slice(0, 40)}`)
  if (seen.has(id)) throw new Error(`${where}.announcementId duplicated in manifest: ${id}`)
  seen.add(id)

  for (const key of ['title', 'purpose', 'expectedEffect']) {
    if (!text(entry[key])) throw new Error(`${where}.${key} is required`)
  }

  // 受众必须显式写。留空对象也行（= 全量），但那得是文件里白纸黑字，
  // 不能靠"字段缺失时默认全量"滑过去——这套自动化的每一次触发都是对真人推送。
  if (!entry.audience || typeof entry.audience !== 'object' || Array.isArray(entry.audience)) {
    throw new Error(`${where}.audience must be declared explicitly (use {} for everyone)`)
  }

  const hasLiteral = Boolean(text(entry.actionUrl))
  const hasEnv = Boolean(text(entry.actionUrlEnv))
  if (hasLiteral && hasEnv) {
    throw new Error(`${where}: actionUrl and actionUrlEnv are mutually exclusive`)
  }
  if (hasLiteral) {
    const url = text(entry.actionUrl)
    for (const shape of FORBIDDEN_URL_SHAPES) {
      if (url.includes(shape)) {
        throw new Error(`${where}.actionUrl contains "${shape}" — put it in an env var and use actionUrlEnv instead`)
      }
    }
  }
  if (hasEnv && !ENV_NAME_RE.test(text(entry.actionUrlEnv))) {
    throw new Error(`${where}.actionUrlEnv is not a valid env var name`)
  }
  return id
}

export function validateManifest(raw, contractVersion) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('manifest must be a JSON object')
  }
  // 文件名和内容各记一次版本号，两者必须一致。防的是复制上一版清单改文件名
  // 却忘了改里面——那会把旧公告挂到新版本上重新推一遍。
  const declared = text(raw.contractVersion)
  if (declared !== String(contractVersion)) {
    throw new Error(`manifest contractVersion ${declared || '(missing)'} does not match ${contractVersion}`)
  }
  const list = raw.announcements
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('manifest.announcements must be a non-empty array')
  }
  if (list.length > 20) throw new Error('manifest.announcements exceeds 20 entries')

  const seen = new Set()
  list.forEach((entry, index) => assertEntry(entry, index, seen))
  return list
}

// 把清单条目变成控制面 publish 的载荷。actionUrlEnv 在这一步解析——
// 解析不出来就抛错：作者明写了按钮，拿不到地址就不该悄悄发一张没按钮的卡。
export function toPublishPayload(entry, contractVersion, env = process.env) {
  const payload = {
    announcementId: text(entry.announcementId),
    title: text(entry.title),
    purpose: text(entry.purpose),
    expectedEffect: text(entry.expectedEffect),
    audience: entry.audience,
    behaviorContractVersion: String(contractVersion),
  }
  const actionText = text(entry.actionText)
  const envName = text(entry.actionUrlEnv)
  if (envName) {
    const resolved = text(env[envName])
    if (!resolved) {
      throw new Error(`${payload.announcementId}: actionUrlEnv ${envName} is declared but empty in this environment`)
    }
    payload.actionUrl = resolved
  } else if (text(entry.actionUrl)) {
    payload.actionUrl = text(entry.actionUrl)
  }
  if (actionText && payload.actionUrl) payload.actionText = actionText
  return payload
}
