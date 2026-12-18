import assert from 'node:assert/strict'
import test from 'node:test'
import { createSeatBudget } from '../lib/antigravity-acp.mjs'

const min=60000
function fixture(base=30,limits={}) {
  let clock=0
  const budget=createSeatBudget(base*min,{now:()=>clock,maxMs:45*min,rpcMs:40*min,...limits})
  return {at:t=>{clock=t*min;return budget.remainingMs()/min},budget}
}

test('30 分钟任务近期工具完成才续时，留足 IPC 回传和席位清理时间',()=>{
  const {at,budget}=fixture()
  assert.equal(at(29),1)
  budget.progress()
  assert.equal(at(30),4)
  for(let i=31;i<38;i++){at(i);budget.progress()}
  assert.equal(at(37),1)
  assert.equal(at(38),0)
  budget.progress()
  assert.equal(at(39),0)
})

test('不复活过期任务，不缩短空闲任务预算，不超配置上限，不共享进度',()=>{
  const a=fixture(),b=fixture()
  a.at(28);a.budget.progress()
  assert.equal(b.at(30),0)
  b.budget.progress()
  assert.equal(b.at(30),0)
  assert.equal(a.at(30),3)
  const c=fixture(8,{maxMs:9*min})
  c.budget.progress()
  assert.equal(c.at(7),1)
  c.budget.progress()
  assert.equal(c.at(8),1)
  assert.equal(c.at(9),0)
  const d=fixture(30,{rpcMs:33*min})
  d.at(29);d.budget.progress()
  assert.equal(d.at(31),0)
  assert.equal(fixture(45).at(43),0)
})

test('提前收尾，交代已回读和待核验的操作，不吞掉写入回执',()=>{
  const {at,budget}=fixture()
  at(29)
  const receipt={verified:true,kind:'remote_write_receipt',data:{ok:true}}
  assert.deepEqual(budget.receipt(receipt),receipt)
  assert.equal(at(31),3)
  at(33);budget.progress()
  at(36)
  const near=budget.receipt(receipt)
  assert.deepEqual(near.data,receipt.data)
  assert.match(near.timeNotice,/停止/)
  assert.match(near.timeNotice,/回读/)
  const idle=fixture()
  idle.at(29)
  assert.equal(idle.budget.receipt({verified:false}).verified,false)
  assert.equal(idle.at(30),0)
})
