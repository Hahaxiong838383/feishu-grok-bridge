// 公告文案模板加载器（P1 收尾，2026-08-08）。
//
// announcement-template.mjs 只认**已解析的对象**，谁来把它从磁盘读进来一直是空的。
// 这个模块补上那一棒，仅此而已——校验规则一条都不在这里，全在 validateTemplate。
//
// ## 为什么模板目录在 control-plane/ 下，而 release-announcements/ 在仓根
//
// 两者被**不同的机器**读：
//   - release-announcements/<契约版本>.json  由 ops/announce-release.mjs 读，跑在 dev198（整树部署，仓根可达）
//   - announcement-templates/<id>.json       由控制面进程读，跑在 aliyun-hk（**只 rsync control-plane/ 子树**）
//
// 放仓根的话生产上是 ENOENT——而且本地全绿，因为开发机上仓根就在那儿。
// 这正是 2026-08-06 那次 `control-plane/server.mjs` 引 `../lib/` 的同一个坑
// （953 个测试全过、隔离实例一启动就崩）。control-plane/test/deploy-boundary.test.mjs
// 守的是 import，守不住 fs.readFile 的路径——所以这条只能靠位置本身正确。
//
// ## 两类东西的区别（别合并目录）
//
//   清单 = 「这个契约版本上线要发什么」，按版本命名，一次性
//   模板 = 「事故恢复通报长什么样」，按 templateId 命名，跨版本反复用
//
// 合在一起的话 manifestFileName() 生成的文件名会和 templateId 撞。
//
// ## 不做缓存
//
// 模板随代码部署、进程生命周期内不会变，缓存本可以省 IO。但事故通报的频率
// 应该低到 IO 成本可忽略，而缓存会引入「读到旧版本」这一类只在生产出现的问题。
// 用不着的复杂度不加。

import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { validateTemplate } from './announcement-template.mjs'

export const TEMPLATE_DIR = 'announcement-templates'

// control-plane/lib/ → control-plane/
const CONTROL_PLANE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// templateId 会变成文件名。ID_RE 的字符集里本来就没有 / 和 \，所以路径穿越
// 现在进不来——但那是**借来的**约束：ID_RE 属于 release-manifest，它的用途是
// 「公告 id」，哪天有人为了加命名空间放宽它（`a/b` 这种），这里就会静默变成
// 任意文件读取。所以自己再挡一道，且不靠字符黑名单——basename 回来必须逐字
// 等于原值，任何路径成分都会在这里现形。
function assertPlainFileName(templateId) {
  const id = String(templateId ?? '')
  if (!id) throw new Error('template id is required')
  // `.` 和 `..` 是 basename 的盲区——basename('..') === '..'，它俩会原样通过下面那道。
  // 当前拼上 `.json` 后退化成 `...json` 这种普通文件名，碰巧无害；但那是**调用方
  // 拼了后缀**才无害，守卫不该把自己的正确性寄托在下游行为上。显式拒掉。
  if (id === '.' || id === '..') {
    throw new Error(`template id must not contain any path component: ${id}`)
  }
  if (path.basename(id) !== id || path.isAbsolute(id)) {
    throw new Error(`template id must not contain any path component: ${id.slice(0, 40)}`)
  }
  return id
}

export function createAnnouncementTemplateLoader({ root = CONTROL_PLANE_ROOT, dir = TEMPLATE_DIR } = {}) {
  const baseDir = path.resolve(root, dir)

  function pathFor(templateId) {
    return path.join(baseDir, `${assertPlainFileName(templateId)}.json`)
  }

  // 找不到就抛，不返回 null。调用方是「要发一张卡」，模板缺失意味着卡发不出去——
  // 这种失败必须响亮。静默返回空值只会让它以「事故恢复了但没人收到通报」的形式
  // 在几天后出现，而那时已经没有现场了。
  async function load(templateId) {
    const id = assertPlainFileName(templateId)
    const file = pathFor(id)

    let raw
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') throw new Error(`announcement template not found: ${id}`)
      throw new Error(`cannot read announcement template ${id}: ${String(error?.message || error).slice(0, 120)}`)
    }

    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      throw new Error(`announcement template ${id} is not valid JSON: ${String(error?.message || error).slice(0, 120)}`)
    }

    // 第二个参数是「文件名声称的身份」。validateTemplate 会拿它和文件内容里的
    // templateId 对撞——防的是复制一份模板改了文件名却忘了改里面。
    return validateTemplate(parsed, id)
  }

  return { load, baseDir, pathFor }
}
