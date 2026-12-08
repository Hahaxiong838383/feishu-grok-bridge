import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveSeatSchedule } from '../lib/antigravity-schedule.mjs'
import { runHours } from '../lib/antigravity-hours.mjs'
import { applyTaskHints } from '../lib/task-hints.mjs'
import { scheduledPrompt } from '../lib/schedule-runner.mjs'
const config={uid:'rayman.chen',appId:'cli_test',boundOpenId:'ou_owner'}
const firedAt='2026-12-07T10:30:42.000Z', time=Date.parse(firedAt)
const def={...config,openId:'ou_owner',receiveId:'ou_owner',recipient:'self',recipientUid:config.uid,receiveIdType:'open_id',
  actionType:'proactive_task',kind:'daily',enabled:true,status:'active',name:'工时日报填报审批',prompt:'测试定义',
  defHash:'bc98a7a5974fb1eab626b7a67dd2c7b6158ae5b9',hhmm:'18:30',timezone:'Asia/Shanghai'}
const prompt=applyTaskHints(scheduledPrompt(def.name,firedAt,def.prompt),process.env,'antigravity').prompt
const opts={chatId:'proactive:schedule',sessionKey:'sched:'+config.uid+':'+def.name,
  runnerTaskId:'sched-'+def.uid+'-'+def.defHash.slice(0,32)+'-'+time,seatSchedule:{firedAt,startedAt:time,recipient:def.openId,hash:def.defHash}}
test('only the owner’s active saved schedule can run its exact instruction',async()=>{
  const call=(row=def,o=opts,p=prompt)=>resolveSeatSchedule(p,o,config,async()=>({schedules:[row]}))
  assert.equal((await call()).kind,'hours')
  for(const patch of [{uid:'another'},{appId:'other'},{enabled:false},{recipientUid:'other'},{receiveId:'ou_other'},{defHash:'changed'},{prompt:'edited'},{kind:'once'},{hhmm:'19:00'}])await assert.rejects(call({...def,...patch}))
  for(const patch of [{seatDelivery:{}},{chatId:'proactive:operator'},{runnerTaskId:'arbitrary'},{sessionKey:'feishu:dm:test'}])await assert.rejects(call(def,{...opts,...patch}))
  await assert.rejects(call(def,opts,'arbitrary'))
})
function fixture(){
  let total=5,pending=[{actionable:true,approvalRecordId:7,workHourId:900,submitterName:'验收'}],claimed=false
  const writes=[]
  const services={workday:async()=>true,sources:async()=>({tasks:[['任务','状态','']],acceptedCalendar:[]}),total:async()=>total,
    submit:async row=>{writes.push(row);total+=row.hours},pending:async()=>pending,
    approve:async ids=>{writes.push(ids);pending=[];return {successIds:ids,failedItems:[]}}}
  return {writes,services,args:{firedAt,now:()=>time,services,describe:async()=>'核对专用任务',revalidate:async()=>{},
    claim:async()=>{if(claimed)throw Error('already claimed');claimed=true}}}
}
test('mock submission and approval use remaining hours, approval ID and readbacks',async()=>{
  const f=fixture();const r=await runHours(f.args)
  assert.equal(f.writes[0].hours,3);assert.equal(f.writes[0].projectStage,'项目立项阶段');assert.deepEqual(f.writes[1],[7])
  assert.match(r,/已审批 1 条/);await assert.rejects(runHours(f.args));assert.equal(f.writes.length,2)
})
test('non-workday, full day, lost scope, partial approval and uncertain submit',async()=>{
  let f=fixture();f.services.workday=async()=>false;assert.match(await runHours(f.args),/非工作日/);assert.deepEqual(f.writes,[])
  f=fixture();f.services.total=async()=>8;assert.match(await runHours(f.args),/工时已满/);assert.deepEqual(f.writes,[[7]])
  f=fixture();f.args.revalidate=async()=>{throw Error('revoked')};await assert.rejects(runHours(f.args));assert.deepEqual(f.writes,[])
  f=fixture();f.services.approve=async()=>({successIds:[],failedItems:[7]});await assert.rejects(runHours(f.args),/部分确认/)
  f=fixture();f.services.submit=async()=>{throw Error('uncertain')};await assert.rejects(runHours(f.args),/uncertain/);await assert.rejects(runHours(f.args),/claimed/);assert.deepEqual(f.writes,[])
})
