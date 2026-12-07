import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const api = '/open-apis/calendar/v4'
const store = path.join(os.homedir(), '.local/state/h-agy-execution/room-bookings')
const serial = new Map()
const failed = message => ({ verified: false, message })
const digest = value => createHash('sha256').update(value).digest('hex')

function period(args, now) {
  const parse = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return NaN
    return Date.parse(value)
  }
  const start = parse(args.start), end = parse(args.end)
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < now || end <= start ||
      end - start > 86400000) throw Error('请选择未来一天以内的单次时段，并带上时区')
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString() }
}

async function available(cli, slot) {
  for (const floor of ['F5', 'F2']) {
    const result = await cli(['calendar', '+room-find', '--as', 'user', '--floor', floor,
      '--min-capacity', '2', '--slot', slot.start+'~'+slot.end, '--timezone', 'Asia/Shanghai'])
    const rooms = result?.time_slots?.[0]?.meeting_rooms
    if (!Array.isArray(rooms)) throw Error('飞书未返回可核对的会议室结果')
    const choices = rooms.filter(r => /^omm_[a-zA-Z0-9_-]+$/.test(r.room_id) &&
      typeof r.room_name === 'string' && r.capacity >= 2 && !/改装车|竞品车辆|P0003/i.test(r.room_name))
    if (choices.length) return choices.map(r => ({ room: r.room_name, id: r.room_id, floor }))
  }
  return []
}

async function readRecord(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) }
  catch (err) { if (err.code !== 'ENOENT') throw err; return null }
}

// Publish a complete immutable record even if another process is handling the same message.
async function recordOnce(file, record) {
  const temp = file + '.' + randomUUID()
  try {
    await writeFile(temp, JSON.stringify(record), { mode: 0o600, flag: 'wx', flush: true })
    try { await link(temp, file) } catch (err) { if (err.code !== 'EEXIST') throw err }
    return await readRecord(file)
  } finally { await unlink(temp).catch(err => { if (err.code !== 'ENOENT') throw err }) }
}

export async function roomCalendar({ op, args, cli, verifyOwner, enabled, origin, signal, directory = store, now = Date.now }) {
  const booking = op === 'book_my_room'
  if (!booking && op !== 'find_free_rooms') return failed('未知日历操作')
  const description = booking && args && Object.hasOwn(args, 'description') ? args.description : undefined
  if (description !== undefined && (typeof description !== 'string' || description.length > 6000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(description))) return failed('日程描述无效')
  const fields = booking ? ['end','start','title'] : ['end','start']
  if (description !== undefined) fields.unshift('description')
  if (!args || Object.keys(args).sort().join(',') !== fields.join(',') ||
      booking && (typeof args.title !== 'string' || !args.title.trim() || args.title.length > 120 || /[\u0000-\u001f]/.test(args.title))) return failed('日历参数无效')
  const scope = booking ? 'calendar-room-book' : 'calendar-room-find'
  const check = async () => {
    if (signal.aborted || !await enabled(scope)) throw Error('请在本人授权卡勾选对应日历权限并确认')
  }
  const request = async (method, endpoint, data, params) => cli(['api',method,endpoint,'--as','user',
    ...(params ? ['--params',JSON.stringify(params)] : []), ...(data ? ['--data',JSON.stringify(data)] : [])])
  try {
    await check()
    await verifyOwner()
    const slot = period(args, now())
    if (!booking) {
      const rooms = await available(cli, slot)
      await check()
      return { verified:true, ...slot, rooms:rooms.map(({ room, floor }) => ({ room, floor })) }
    }
    const key = digest(JSON.stringify(origin))
    if (serial.has(key)) return failed('同一条消息的预订正在办理，请勿重复创建')
    serial.set(key, true)
    try {
      await mkdir(directory, { recursive:true, mode:0o700 })
      const file = path.join(directory, key)
      const intent = digest(JSON.stringify([slot.start, slot.end, args.title]))
      let plan = await readRecord(file+'.plan')
      if (!plan) {
        const choices = await available(cli, slot)
        if (!choices.length) return failed('此时段没有空闲的正式会议室')
        const primary = (await request('POST', api+'/calendars/primary')).calendars?.filter(v => v.calendar?.type === 'primary' && v.calendar?.role === 'owner')
        if (primary?.length !== 1 || !primary[0].calendar.calendar_id) return failed('未识别本人的主日历')
        plan = await recordOnce(file+'.plan', { intent, calendar:primary[0].calendar.calendar_id, room:choices[0], description })
      }
      if (plan.intent !== intent) return failed('这条消息已有不同的预订记录，请用新消息修改安排')
      const events = api+'/calendars/'+encodeURIComponent(plan.calendar)+'/events'
      let event = await readRecord(file+'.event')
      if (!event) {
        await check()
        const idempotency = [key.slice(0,8),key.slice(8,12),key.slice(12,16),key.slice(16,20),key.slice(20,32)].join('-')
        const asTime = v => ({ timestamp:String(Math.floor(Date.parse(v)/1000)), timezone:'Asia/Shanghai' })
        const result = await request('POST', events, {
          summary:args.title, description:plan.description, start_time:asTime(slot.start), end_time:asTime(slot.end), need_notification:false,
        }, {idempotency_key:idempotency})
        if (!result.event?.event_id) return failed('飞书未确认日程，重试将使用同一幂等编号')
        event = await recordOnce(file+'.event', { id:result.event.event_id })
      }
      const entry = events+'/'+encodeURIComponent(event.id)
      const info = (await request('GET', entry)).event
      if (!info || info.status === 'cancelled' || info.summary !== args.title ||
          (plan.description !== undefined && info.description !== plan.description) ||
          Number(info.start_time?.timestamp)!==Math.floor(Date.parse(slot.start)/1000) ||
          Number(info.end_time?.timestamp)!==Math.floor(Date.parse(slot.end)/1000)) return failed('原日程已取消或变更，停止预订')
      const attendees = entry+'/attendees'
      const getRoom = async () => (await request('GET', attendees)).items?.find(v => v.type==='resource' && v.room_id===plan.room.id)
      let room = await getRoom()
      if (!room) {
        await check()
        await request('POST', attendees, { attendees:[{ type:'resource',room_id:plan.room.id }],need_notification:false,
          is_enable_admin:false, add_operator_to_attendee:false })
      }
      for (let poll=0; room?.rsvp_status!=='accept' && poll<6; poll++) {
        if (room?.rsvp_status==='decline' || room?.rsvp_status==='removed') break
        if (poll) await delay(1000, undefined, { signal })
        room = await getRoom()
      }
      if (room?.rsvp_status!=='accept') return failed('本人日程已创建，会议室'+(room?.rsvp_status==='decline'?'已拒绝':'尚未确认')+'；同一消息重试只回查原预订')
      return { verified:true, title:args.title, ...slot, room:plan.room.room, floor:plan.room.floor, reservation:'accepted' }
    } finally { serial.delete(key) }
  } catch (err) {
    if (/^请|^飞书未返回/.test(err.message)) return failed(err.message)
    return failed('飞书未确认日历操作，请核对日历权限或原日程后重试')
  }
}
