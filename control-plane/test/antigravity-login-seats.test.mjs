import assert from 'node:assert/strict'
import test from 'node:test'
import { createAgyLoginSeats } from '../lib/antigravity-login-seats.mjs'
import { personKeyOf } from '../lib/store.mjs'

const personId = personKeyOf('tenant-a','user')
const pilot = {active:true, uid:'u-pilot', appId:'cli_fixture', personId}
const registry = [{owner:'person:'+personId,site:'dev198',seat:'account.fixture'}]
const store = {personOf:uid => uid===pilot.uid ? {personId} : null}

test('个人登录只认登记且现行的人；限单助手灰度不会扩大', () => {
  const resolve=createAgyLoginSeats(store,JSON.stringify(registry),'u-pilot')
  assert.equal(resolve(pilot),'account.fixture')
  for (const change of [{uid:'u-another'}, {personId:null}, {active:false}, {executionSite:'mini'}, {appId:''}])
    assert.equal(resolve({...pilot,...change}),null)
  assert.equal(createAgyLoginSeats(store,JSON.stringify(registry),'')(pilot),null)
  assert.equal(createAgyLoginSeats({personOf:()=>null},JSON.stringify(registry))(pilot),null)
})

test('无 Person 的孤账号只认登记的 uid 与 app；身份改变不继承旧登录', () => {
  const isolated={...pilot,personId:null}
  const resolve=createAgyLoginSeats(store,JSON.stringify([{owner:'agent:u-pilot',appId:'cli_fixture',site:'dev198',seat:'isolated.fixture'}]))
  assert.equal(resolve(isolated),'isolated.fixture')
  for (const user of [pilot,{...isolated,appId:'cli_other'},{...isolated,uid:'u-other'}]) assert.equal(resolve(user),null)
})

test('取消助手灰度名单后，两个租户各进各的席位；未开席、不活跃和 Mini 不借用别人的席位', () => {
  const otherPersonId = personKeyOf('tenant-b', 'user')
  const other = {...pilot, uid:'u-second', appId:'cli_second', personId:otherPersonId}
  const directory = new Map([[pilot.uid, personId], [other.uid, otherPersonId], ['u-pending', personKeyOf('tenant-c', 'user')]])
  const resolve = createAgyLoginSeats({personOf:uid => ({personId:directory.get(uid)})}, JSON.stringify([
    ...registry, {owner:'person:'+otherPersonId, site:'dev198', seat:'other.fixture'},
  ]))
  assert.equal(resolve(pilot), 'account.fixture')
  assert.equal(resolve(other), 'other.fixture')
  assert.equal(resolve({...other, uid:'u-pending', personId:directory.get('u-pending')}), null)
  assert.equal(resolve({...other, personId}), null)
  assert.equal(resolve({...other, active:false}), null)
  assert.equal(resolve({...other, executionSite:'mini'}), null)
})

test('配置冲突只关闭登录；首条有效但第二条冲突或越界也不放行', () => {
  for (const invalid of ['{',JSON.stringify({}),...[
    {...registry[0],seat:'second.seat'}, {...registry[0],owner:'person:'+personKeyOf('tenant-b','user')},
    {...registry[0],seat:'../../other'}, {...registry[0],site:'mini'}, {...registry[0],extra:true}
  ].map(record=>JSON.stringify([...registry,record]))]){
    const warnings=[]
    const resolve=createAgyLoginSeats(store,invalid,undefined,message=>warnings.push(message))
    assert.equal(resolve(pilot),null)
    assert.deepEqual(warnings,['Antigravity login disabled: invalid or conflicting seat registrations'])
  }
  assert.equal(createAgyLoginSeats(store)(pilot),null)
  assert.equal(createAgyLoginSeats(store,JSON.stringify(registry))(pilot),'account.fixture')
})
