import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buildBwrapArgs, buildSandboxEnv } from './sandbox.mjs'
import { createTenantLarkCli } from './tenant-lark-cli.mjs'

const exec = promisify(execFile)
const dayInShanghai = ms => new Date(ms + 8*3600000).toISOString().slice(0,10)
const fields = ['责任人 (B2)','主任务描述 (O)；子任务拆解 (P2)','任务进展','任务状态']
const text = v => typeof v === 'string' ? v : Array.isArray(v) ? v.map(x => x?.text || '').join('') : ''

async function pages(fetchPage) {
  const all = [], seen = new Set()
  let token
  do {
    const p = await fetchPage(token)
    if (!Array.isArray(p.items)) throw Error('飞书分页响应不完整')
    all.push(...p.items)
    if (!p.has_more) return all
    token=p.page_token
    if (!token || seen.has(token)) throw Error('飞书分页游标无效')
    seen.add(token)
  } while (token)
}

// Filtering by owner at the Feishu API can discard the view restriction. Read
// only the owner column in the saved view, then hydrate its matching records.
export async function readOwnerTasks({api, recordPath, owner}) {
  const belongs = row => row.fields?.[fields[0]]?.some(person => person.id === owner)
  const members = await pages(cursor => api('GET', recordPath, {
    view_id: 'vewtyrXFIV', user_id_type: 'open_id', page_size: 500,
    field_names: JSON.stringify([fields[0]]), ...(cursor ? {page_token:cursor} : {}),
  }))
  const ids = new Set(members.filter(belongs).map(row => row.record_id))
  const tasks = []
  for (const id of ids) {
    if (typeof id !== 'string' || !id) throw Error('本人任务缺少记录 ID')
    const {record} = await api('GET', recordPath + '/' + encodeURIComponent(id), {user_id_type:'open_id'})
    if (record?.record_id !== id || !belongs(record)) throw Error('P2 记录或责任人已变化，请重新核对')
    tasks.push(fields.slice(1).map(key => text(record.fields[key])))
  }
  return tasks
}

// is-workday.sh is a predicate: 0 means working day, 1 means day off.
// Require the corresponding receipt before treating either exit as a result.
export async function checkWorkday(day, invoke) {
  let code = 0, stdout
  try {
    stdout = (await invoke()).stdout
  } catch (err) {
    if (err.code !== 1 || err.killed || err.signal) {
      throw Error('工作日历查询失败，请核对日期和工时 Skill', {cause: err})
    }
    code = 1
    stdout = err.stdout
  }
  const last = typeof stdout === 'string' && stdout.trimEnd().split(/\r?\n/).at(-1)
  const match = /^WORKDAY_STATUS: date=(\d{4}-\d\d-\d\d) dow=[1-7] kind=(workday|makeup|holiday|weekend) workday=(yes|no)$/.exec(last)
  const working = code === 0
  if (!match || match[1] !== day || (match[3] === 'yes') !== working ||
      (match[2] === 'workday' || match[2] === 'makeup') !== working) {
    throw Error('工作日历回执与请求日期或退出状态不符')
  }
  return working
}

export function createHoursServices(config) {
  const spec=config.sandbox, cli=createTenantLarkCli(spec)
  const api=async (verb,route,args)=> {
    try { return await cli(['api',verb,route,'--as','user',verb==='GET'?'--params':'--data',JSON.stringify(args)]) }
    catch { throw Error('未能读取飞书日报数据') }
  }
  const scripts=spec.home+'/.grok/skills/gongshitianbao-skill/scripts/'
  function command(argv, mount) {
    const args=buildBwrapArgs(spec,{env:buildSandboxEnv(spec)})
    if (mount) args.push('--ro-bind',mount,'/tmp/h-workhour-rows.json')
    return exec(spec.bwrapBin,[...args,...argv],{env:{PATH:'/usr/bin:/bin'},timeout:60000,maxBuffer:4*1024*1024})
  }
  async function run(argv, mount) {
    try {
      const {stdout}=await command(argv, mount)
      return stdout
    } catch { throw Error('工时 Skill 调用未获成功回执，请核对当日记录') }
  }
  async function whms(op,body) {
    const raw=await run(['/opt/node/bin/node',scripts+'whms-openapi.js',op,JSON.stringify(body),'--data-only'])
    const response=JSON.parse(raw)
    if (response.code!==200 || !response.data) throw Error('工时接口未确认操作')
    return response.data
  }
  async function sources(day) {
    const owner=(await api('GET','/open-apis/authen/v1/user_info',{})).open_id
    if (owner!==config.boundOpenId) throw Error('日报的飞书授权身份不符')
    const found=await api('POST','/open-apis/wiki/v1/nodes/search',{query:'公司&部门目标',page_size:50})
    // Pin the verified wiki node. The catalog contains two similarly named P2 bases.
    const bases=found.items.filter(x=>x.obj_type===3 && typeof x.node_id==='string' &&
      createHash('sha256').update(x.node_id).digest('hex')==='e9abd2f054729534bc9297bc67060fbebbadff6e115b0443a1cc5c38183e864b')
    if (bases.length!==1) throw Error('未找到本任务已核验的 P2 知识库')
    const rt='/open-apis/bitable/v1/apps/'+encodeURIComponent(bases[0].obj_token)+'/tables'
    const tables=await pages(cursor=>api('GET',rt,{page_size:100,...(cursor?{page_token:cursor}:{})}))
    const table=tables.find(x=>x.table_id==='tblASENBC525282h') || tables.find(x=>x.name==='1. 全面任务管理表-2026')
    if (!table) throw Error('未找到 P2 主任务表')
    const tasks = await readOwnerTasks({api, recordPath:rt+'/'+encodeURIComponent(table.table_id)+'/records', owner})
    const tomorrow=dayInShanghai(Date.parse(day+'T12:00:00+08:00')+86400000)
    const events=await cli(['calendar','+agenda','--as','user','--start',day+'T00:00:00+08:00','--end',tomorrow+'T00:00:00+08:00'])
    if (!Array.isArray(events)) throw Error('无法核对当日日历')
    return {tasks,acceptedCalendar:events.filter(x=>x.self_rsvp_status==='accept' && x.status!=='cancelled').map(x=>x.summary)}
  }
  return {
    sources,
    workday:day=>checkWorkday(day,()=>command(['/bin/bash',scripts+'is-workday.sh',day])),
    total: async day=>{
      const r=await whms('daily-summary',{date:day})
      if (r.date!==day || r.totalHours==null || r.totalHours==='' || !Number.isFinite(Number(r.totalHours)) || Number(r.totalHours)<0) throw Error('当日工时余量无法确认')
      return Number(r.totalHours)
    },
    submit:async row=>{
      const dir=await mkdtemp(path.join(os.tmpdir(),'h-whms-'))
      try {
        const file=path.join(dir,'rows.json')
        await writeFile(file,JSON.stringify([row]),{mode:0o600})
        const output=await run(['/bin/bash',scripts+'submit-work-hour.sh','-r','/tmp/h-workhour-rows.json'],file)
        if (output.trim().split('\n').at(-1)!=='WHMS_STATUS: code=SUCCESS exit=0 request_sent=yes') throw Error('缺少工时提交成功回执')
      } finally { await rm(dir,{recursive:true,force:true}) }
    },
    pending:async day=>{
      const rows=[], seen=new Set()
      const monthStart=day.slice(0,7)+'-01'
      const fortnight=dayInShanghai(Date.parse(day+'T12:00:00+08:00')-13*86400000)
      const startDate=fortnight<monthStart ? fortnight : monthStart
      for(let page=1; ;page++){
        const r=await whms('approval-pending',{startDate,endDate:day,currentPage:page,pageSize:100})
        if (!Array.isArray(r.records) || !Number.isSafeInteger(r.total) || r.pageNum!==page || r.records.some(x=>seen.has(x.approvalRecordId))) throw Error('待审分页结果不完整')
        for(const x of r.records)seen.add(x.approvalRecordId)
        rows.push(...r.records)
        if(rows.length===r.total) return rows
        if(!r.records.length || rows.length>r.total) throw Error('待审列表发生变化')
      }
    },
    approve: ids=>whms('approval-action',{recordIds:ids,action:'approve'}),
  }
}

async function approvePendingHours(services, day, beforeWrite) {
  const confirmed = new Map()
  const names = new Set()
  let staleReads = 0
  let waves = 0
  while (true) {
    const pending = await services.pending(day)
    const rows = pending.filter(row => row.actionable === true)
    if (!rows.length) {
      const people = names.size ? '（'+[...names].join('、')+'）' : ''
      return '已审批 '+confirmed.size+' 条'+people+'，剩余待审 '+pending.length+' 条'
    }
    const ids = rows.map(row => row.approvalRecordId)
    if (ids.some(id => !Number.isSafeInteger(id) || id <= 0) || new Set(ids).size !== ids.length) {
      throw Error('待审记录 ID 无效')
    }
    for (const row of rows) {
      const stage = row.approvalStage
      if (stage !== 'DIRECT_LEADER' && stage !== 'PROJECT_MANAGER') throw Error('待审记录的审批节点无法核对')
      if (confirmed.get(row.approvalRecordId) === 'PROJECT_MANAGER' && stage === 'DIRECT_LEADER') {
        throw Error('审批节点回退，请核对工时系统')
      }
    }
    // A successful action can expose the next role under the very same record ID.
    // Allow stale reads to settle, without ever sending an acknowledged stage twice.
    if (rows.some(row => confirmed.get(row.approvalRecordId) === row.approvalStage)) {
      if (++staleReads > 2) throw Error('工时系统已返回审批成功，同一节点仍显示待审；已停止重复提交')
      await new Promise(resolve => setTimeout(resolve, 500 * staleReads))
      continue
    }
    staleReads = 0
    if (++waves > 8) throw Error('待审队列持续变化，已停止本次审批，请核账')
    for (let i = 0; i < rows.length; i += 100) {
      const batch = rows.slice(i, i+100)
      const requested = batch.map(row => row.approvalRecordId)
      await beforeWrite()
      const result = await services.approve(requested)
      if (!Array.isArray(result?.failedItems) || result.failedItems.length ||
          !Array.isArray(result.successIds) || result.successIds.length !== requested.length ||
          !requested.every(id => result.successIds.includes(id))) {
        throw Error('审批仅部分确认，请核对工时系统')
      }
      for (const row of batch) {
        confirmed.set(row.approvalRecordId, row.approvalStage)
        if (row.submitterName) names.add(row.submitterName)
      }
    }
  }
}

// The trusted workflow owns every business write. Model output supplies only the report text.
export async function runHours({firedAt,services,describe,revalidate,claim,now=Date.now}) {
  const day=dayInShanghai(Date.parse(firedAt))
  const checkDate=()=>{ if(dayInShanghai(now())!==day) throw Error('跨日任务已停止，请核对工时记录') }
  checkDate()
  if (!await services.workday(day)) return '今天非工作日，不催工时'
  const facts=await services.sources(day)
  if (!facts.tasks.length && !facts.acceptedCalendar.length) throw Error('当天未取得本人 P2 任务或日历依据')
  const report=(await describe(facts)).trim()
  if (!report || report.length>400 || /[\r\n\u0000-\u001f]/.test(report)) throw Error('缺少可核对的单行日报')
  await revalidate();checkDate()
  // Claim before any side effect. A timeout or restart requires reconciliation, never a blind repeat.
  await claim(day)
  const total=await services.total(day)
  if (total<8) {
    await revalidate();checkDate()
    await services.submit({deptName:'产品',workDate:day,projectCode:'PR-KIDSHUB-001',projectStage:'项目立项阶段',rdStage:null,hours:8-total,report})
    if(await services.total(day)!==8) throw Error('工时已请求提交，回读未确认 8 小时')
  }
  await revalidate();checkDate()
  const hoursStatus = total < 8 ? '已提交并回读 8 小时' : '工时已满，跳过填报'
  try {
    const approvals = await approvePendingHours(services, day, async () => { await revalidate(); checkDate() })
    return [day+' 工作日', report, hoursStatus, approvals].join('\n')
  } catch (error) {
    throw Error(hoursStatus+'。'+error.message, {cause:error})
  }
}

export async function claimHoursDay(day) {
  const dir=path.join(os.homedir(),'.local/state/h-agy-execution/rayman-hours')
  await mkdir(dir,{recursive:true,mode:0o700})
  let f
  try { f=await open(path.join(dir,day+'.lock'),'wx',0o600) }
  catch(e){if(e.code==='EEXIST')throw Error('本日工时任务已有执行记录，请先核对填报和审批结果');throw e}
  try {await f.writeFile(new Date().toISOString());await f.sync()}finally{await f.close()}
}
