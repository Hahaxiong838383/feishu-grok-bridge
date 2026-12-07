import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { roomCalendar } from '../lib/antigravity-calendar.mjs'

const slot = {start:'2030-03-01T14:00:00+08:00',end:'2030-03-01T14:30:00+08:00'}
async function fixture(t) {
  const directory=await mkdtemp(path.join(os.tmpdir(),'seat-calendar-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const log=[];let event,attendees=[]
  const cli=async args=>{
    log.push(args)
    if(args[0]==='calendar')return {time_slots:[{meeting_rooms:args.includes('F5')?[]:[
      {room_id:'omm_parking',room_name:'改装车',capacity:1},{room_id:'omm_office',room_name:'会议室',capacity:4}]}]}
    const [,method,endpoint]=args
    const data=args.includes('--data')?JSON.parse(args.at(-1)):undefined
    if(endpoint.endsWith('/primary'))return {calendars:[{calendar:{calendar_id:'mine',role:'owner',type:'primary'}}]}
    assert.ok(!endpoint.includes('?'))
    if(method==='POST' && endpoint.endsWith('/events')){
      assert.match(JSON.parse(args[args.indexOf('--params')+1]).idempotency_key,/^[0-9a-f-]{36}$/)
      event={...data,event_id:'test',status:'confirmed'};return {event}}
    if(endpoint.endsWith('/attendees')){
      if(method==='POST'){assert.deepEqual(data.attendees,[{type:'resource',room_id:'omm_office'}]);assert.equal(data.is_enable_admin,false);attendees=[{...data.attendees[0],rsvp_status:'accept'}]}
      return {items:attendees}
    }
    return {event}
  }
  return {directory,cli,enabled:async()=>true,verifyOwner:async()=>{},origin:['bound-message'],now:()=>0,signal:new AbortController().signal,log}
}
test('independent grants, explicit time zones and owner binding precede any calendar call',async t=>{
  const cfg=await fixture(t)
  for(const [op,args] of [['find_free_rooms',slot],['book_my_room',{...slot,title:'测试'}]]){
    const out=await roomCalendar({...cfg,op,args,enabled:async()=>false})
    assert.equal(out.verified,false)
    assert.equal((await roomCalendar({...cfg,op,args,verifyOwner:async()=>{throw Error('wrong owner')}})).verified,false)
    assert.equal((await roomCalendar({...cfg,op,args:{...args,attendees:['other']}})).verified,false)
  }
  assert.equal((await roomCalendar({...cfg,op:'find_free_rooms',args:{...slot,start:'2030-03-01T14:00'}})).verified,false)
  assert.equal(cfg.log.length,0)
})
test('booking resolves a real room, confirms resource RSVP, and retries the same event',async t=>{
  const cfg=await fixture(t)
  const query=await roomCalendar({...cfg,op:'find_free_rooms',args:slot})
  assert.deepEqual(query.rooms,[{room:'会议室',floor:'F2'}])
  const description='测试目的\n\n确认会议室可用'
  const op={...cfg,op:'book_my_room',args:{...slot,title:'测试',description}}
  assert.equal((await roomCalendar(op)).reservation,'accepted')
  assert.equal((await roomCalendar(op)).reservation,'accepted')
  assert.equal((await roomCalendar({...op,args:{...op.args,title:'更改'}})).verified,false)
  const creates=cfg.log.filter(a=>a[1]==='POST' && a[2]?.endsWith('/events'))
  assert.equal(creates.length,1)
  assert.equal(JSON.parse(creates[0].at(-1)).description,description)
  assert.equal(cfg.log.filter(a=>a[1]==='POST' && a[2].endsWith('/attendees')).length,1)
})
