/**
 * H · 向量回填：给「有内容但没有语义索引」的记忆页补上向量。
 *
 * ## 为什么需要这个模块
 *
 * ai-memory 只在**新建页**时算向量。页面被重写时它新插一行 `is_latest=1`，
 * 向量仍留在被 `supersedes` 掉的旧行上、**不重算**。而 memory-sync 是**整页覆盖**
 * 写入 —— 于是同步得越勤，能被检索到的记忆反而越少。
 *
 * 实测（2026-07-26 两个生产实例）：某 workspace 的 MEMORY.md 有 10 个版本，
 * 只有最初那版带向量；「全局记忆 / 项目记忆」向量覆盖率 1/3 和 0/2，
 * 从没被重写过的页则正常。中文 FTS 走 unicode61 会把整段中文压成一个 token，
 * **向量是中文语义检索唯一可靠的腿**，所以这等于核心功能静默失效、且界面看不出。
 *
 * ## 实现：调官方 `ai-memory embed`，不自己写它的表
 *
 * 官方子命令说明就是「Compute + store embeddings for every **latest** page」，
 * 正好对症。关键是它**必须 pin 两个环境变量**才连得上本用户的实例：
 *
 *   AI_MEMORY_SERVER_URL   ← 少这个必 401。CLI 永远代理到某个 HTTP 地址，
 *                             且客户端那半不从 --data-dir/config 推导服务地址。
 *                             ⚠️ 这个变量**不在 `--help` 里**（踩了五次才找到，
 *                             线索其实写在 memory-sync.mjs 的文件头注释里）。
 *   AI_MEMORY_AUTH_TOKEN   ← 实例的 bearer
 *
 * 以及必须显式给 `--workspace/--project`：省略时它从 **cwd / git 仓名**推导，
 * 与我们钉死的 default/main 对不上（历史上因此 404 过）。
 *
 * **刻意不自己往 page_embeddings 插数据**：那样要精确复刻它的格式
 * （f32 小端 + L2 归一化 + 微秒时间戳 + 只喂 body 不含 title——都验过），
 * 但等于把我们绑死在它的 schema 上，它一升级就可能写脏数据。走官方命令，
 * 格式一致由它保证。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'

// 刻意**不**从 memory-sync 导入作用域常量：那会形成循环 import
// （sync → embed → sync）。ESM 能跑，但属于一改就炸的脆结构。
// 作用域由调用方传入，单一真源仍在 memory-sync。

const execFileAsync = promisify(execFile)

const MEMORY_ROOT = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory'
const AI_MEMORY_BIN =
  process.env.H_AI_MEMORY_BIN || path.join(process.env.HOME || '/home/chuan', '.local/bin/ai-memory')
const TIMEOUT_MS = Number(process.env.H_EMBED_TIMEOUT_MS || 180_000)

/**
 * 给该用户补齐缺失的页向量。
 *
 * 幂等：已经有当前 (provider, model, dim) 向量的页会被跳过（不传 --force）。
 * 失败不抛——调用方（同步管线）不该因为补索引失败而中断，但**必须能拿到
 * 原因去记日志**，否则又变成一个静默失效点。
 *
 * @param {string} uid
 * @param {{port:number, token:string}} mem 该用户实例的地址与凭据
 * @param {{workspace:string, project:string, log?:Function}} opts 作用域必须由调用方给，
 *        与写侧钉死的是同一对值（单一真源在 memory-sync）
 * @returns {Promise<{ok:boolean, embedded:number|null, reason?:string}>}
 */
export async function backfillEmbeddings(uid, mem, { workspace, project, log = () => {} } = {}) {
  if (!mem?.port || !mem?.token) return { ok: false, embedded: null, reason: 'no instance' }
  if (!workspace || !project) return { ok: false, embedded: null, reason: 'no scope' }
  const dataDir = path.join(MEMORY_ROOT, uid)

  try {
    const { stdout } = await execFileAsync(
      AI_MEMORY_BIN,
      [
        'embed',
        '--data-dir', dataDir,
        // 省略则按 cwd/git 仓名推导，与钉死的作用域对不上
        '--workspace', workspace,
        '--project', project,
      ],
      {
        timeout: TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          ...process.env,
          // 少了 SERVER_URL 必 401（该变量不在 --help 里）
          AI_MEMORY_SERVER_URL: `http://127.0.0.1:${mem.port}`,
          AI_MEMORY_AUTH_TOKEN: mem.token,
          AI_MEMORY_DATA_DIR: dataDir,
        },
      },
    )
    // 输出是 JSON，但混着 tracing 日志行——只取花括号那段，取不到不当失败
    let embedded = null
    const m = /\{[\s\S]*\}/.exec(stdout)
    if (m) {
      try {
        const j = JSON.parse(m[0])
        embedded = Number(j.embedded ?? j.would_embed ?? 0)
      } catch {
        /* 解析不了就只报成功，不编数字 */
      }
    }
    return { ok: true, embedded }
  } catch (err) {
    const detail = String(err.stderr || err.message || err).slice(0, 200)
    log('embed backfill 失败', uid, detail)
    return { ok: false, embedded: null, reason: detail }
  }
}
