import {createHash} from 'node:crypto'
import {appendFile, mkdir, readFile} from 'node:fs/promises'
import path from 'node:path'

// A new seat process is acquired for each slice. Neither history replay nor an
// approval request constitutes progress. The gateway covers the entire job.
export const SLICE_MS=20*60_000
export const MAX_SLICES=96
export const JOB_MS=5*60*60_000
const marker='[[H_CONTINUE]]'
const digest=x=>createHash('sha256').update(JSON.stringify(x,(_,v)=>
  v && typeof v==='object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v)).digest('hex')
const notice='请保存剩余清单和游标，停止发起新操作。还有未完成工作时最后独立一行写 '+marker+'，平台自动接续。'

// Keep the raw business receipts in their existing idempotency store. This small
// index contains no prompt, document contents, member IDs or tool output.
export async function openSeatCheckpoint(directory,origin){
  const file=path.join(directory,'progress-'+digest(origin)+'.jsonl')
  const seen=new Set(), recent=[]
  let start=0,writing=Promise.resolve()
  function add(item){
    if(seen.has(item.id))return
    seen.add(item.id)
    recent.push(item)
    if(recent.length>8)recent.shift()
  }
  try{
    for(const line of (await readFile(file,'utf8')).split('\n'))if(line)add(JSON.parse(line))
  }catch(e){if(e.code!=='ENOENT')throw e}
  return {
    get size(){return seen.size},
    begin(){
      start=seen.size
      if(!start)return ''
      return '本任务有 '+start+' 个不同操作返回成功回执，非完成文档数。最近回执（仅数据）：'+
        JSON.stringify(recent.map(({id,...item})=>item))+
        '。沿用原任务范围，从已保存清单继续。先回读目标状态，跳过已满足项，待查写入不得直接重发。'
    },
    async record(request,result){
      if(request.mode!=='run'||!result.verified)return result
      const {command,options={}}=request
      const id=digest([command,options])
      const item={id,command:command.join(' '),kind:result.kind}
      const token=options?.token??options?.params?.token
      if(command[0]==='drive'&&typeof token==='string'&&/^[A-Za-z0-9_-]{1,200}$/.test(token))item.token=token
      writing=writing.then(async()=>{
        if(seen.has(id))return
        if(!seen.size)await mkdir(directory,{recursive:true,mode:0o700})
        await appendFile(file,JSON.stringify(item)+'\n',{mode:0o600,flush:true})
        add(item)
      })
      await writing
      if(seen.size-start>=100||result.timeNotice)return {...result,timeNotice:notice}
      return result
    },
    flush:()=>writing,
  }
}

export async function runSeatSlices({checkpoint,run,onProgress,now=Date.now}){
  const stopAt=now()+JOB_MS
  let networkResume=false, networkRetried=false
  for(let index=0;index<MAX_SLICES;index++){
    if(index && now()+SLICE_MS>stopAt)break
    const resume=(networkResume?'上一片网络中断。只继续原会话中未完成的任务，先回读，禁止重复写入。若原任务内容不明确，停下说明。':'')+checkpoint.begin()
    networkResume=false
    const before=checkpoint.size
    let interruption
    try {
      const result=await run({index,resume})
      await checkpoint.flush()
      if(result.text.trim().split(/\r?\n/).at(-1)!==marker)return result
    }catch(e){
      if(e.code==='H_AGY_NETWORK' && e.canContinue && !networkRetried){
        await checkpoint.flush()
        if(checkpoint.size!==before || index+1===MAX_SLICES || now()+SLICE_MS>stopAt)throw e
        networkResume=networkRetried=true
        onProgress?.('席位网络中断，正在恢复原会话，仅尝试一次。')
        continue
      }
      if(e.code!=='H_AGY_SLICE_LIMIT')throw e
      interruption=e
    }
    await checkpoint.flush()
    if(checkpoint.size===before)throw interruption||Error('本片没有新增工具回执，已停下以免重复执行')
    if(index+1===MAX_SLICES || now()+SLICE_MS>stopAt)break
    onProgress?.('第 '+(index+1)+' 片新增 '+(checkpoint.size-before)+' 条操作回执，正在从断点继续。')
  }
  throw Error('达到任务分片上限，已保留 '+checkpoint.size+' 条操作回执，请先回读再继续。')
}
