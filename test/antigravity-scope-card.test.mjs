import assert from 'node:assert/strict'
import test from 'node:test'
import {clickScopeCard, raymanCardIdentity, sendScopeCard} from '../lib/antigravity-scope-card.mjs'
const state={nonce:'a'.repeat(40),selected:[],active:[],choices:{'task-list':['ls','当前任务']}}
const ctx={uid:'rayman.chen',kind:'user',executionSite:'dev198'}
const cred={appId:'cli_1',openId:'ou_1'}
const event={operator:{open_id:'ou_1'},context:{open_chat_id:'oc_1',open_message_id:'om_1'},action:{value:{cmd:'agy_scope',nonce:state.nonce,action:'all'}}}

test('bind the selectable card to the message id returned by Feishu',async()=>{
  const requests=[]
  const client={im:{message:{create:async ({data})=>{
    const card=JSON.parse(data.content)
    assert.equal(card.config.enable_forward,false)
    assert.match(data.content,/确认并开启/)
    return {code:0,data:{message_id:'om_1'}}
  }}}}
  await sendScopeCard(client,{app:'cli_1',actor:'ou_1',chat:'oc_1'},async r=>{requests.push(r);return state})
  assert.equal(requests[1].op,'bind')
  assert.equal(requests[1].message,'om_1')
})

test('authenticated callback requires exact tenant, owner and original context',async()=>{
  let calls=0
  const call=async r=>{calls++;assert.equal(r.message,'om_1');return state}
  assert.equal((await clickScopeCard(ctx,cred,event,call)).card.type,'raw')
  for(const bad of [{...ctx,uid:'other'},{...ctx,executionSite:'mini'}]){
    assert.equal((await clickScopeCard(bad,cred,event,call)).toast.type,'error')
  }
  assert.equal((await clickScopeCard(ctx,cred,{...event,operator:{open_id:'ou_2'}},call)).toast.type,'error')
  assert.equal((await clickScopeCard(ctx,cred,{...event,context:{}},call)).toast.type,'error')
  assert.equal(calls,1)
  assert.equal(raymanCardIdentity(ctx,{appId:'cli_1'},undefined),false)
})
