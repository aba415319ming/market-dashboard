import test from 'node:test'
import assert from 'node:assert/strict'
import {H,M,D} from '../site/config.js'
import * as markets from '../jobs/markets.mjs'
import * as details from '../site/details.js'
import * as refresh from '../site/refresh.js'

const now=Date.UTC(2027,0,2,13)
test('两家费率合并用较早时刻，单源不引入零或未知时刻',async t=>{
  let ts=now-H
  t.mock.method(globalThis,'fetch',async()=>Response.json({code:'0',data:ts?[{ts,fundingRate:'.001',fundingTime:'0',nextFundingTime:String(8*H)}]:[]}))
  const hl=at=>({time:at,rates:{BTC:.0001}})
  assert.equal((await markets.fundingFor('BTC',hl(now))).time,now-H)
  assert.equal((await markets.fundingFor('BTC',hl(now-2*H))).time,now-2*H)
  assert.equal((await markets.fundingFor('BTC',null)).time,now-H)
  ts=null
  assert.equal((await markets.fundingFor('BTC',hl(now))).time,now)
  assert.equal(await markets.fundingFor('BTC',null),null)
})
const input={time:now,source:'币安',issue:{id:'now'},bars:{},depths:{gate:{time:now,source:'Gate'}},ratioTime:now-8*H,
  funding:{source:'合并费率',time:now-8*H},whales:{at:now-4*H,source:'大户'},loans:{at:now-H,source:'借贷'},
  extras:{mvrv:{time:now-3*D,source:'估值'},liquidations:{time:now-2*H,source:'强平记录'}}}
const one={generated:now,revision:'a',coins:{BTC:input,ETH:{...input,issue:{id:'eth'}}}}
test('同一快照逐项标旧，更新时间与来源时间分开',()=>{
  const html=details.sourceText(one,input,now)
  for(const key of ['合并费率','大户','估值','强平记录'])assert.match(html,new RegExp(key+' · [0-9: -]+旧了'))
  assert.doesNotMatch(html,/借贷 · [0-9: -]+旧了/)
  assert.match(html,/848 字节/)
  assert.match(html,/219,613/)
  assert.match(html,/每分钟/)
  assert.match(details.sourceText(one,input,now+4*H),/借贷 · [0-9: -]+旧了/)
})
test('每分钟先取两币强平、借贷、大户的来源时刻，相同则不重复取整版，源时间变化立即取新',async t=>{
  let fresh=one
  const calls=[]
  t.mock.method(globalThis,'fetch',async (path,opts)=>{
    calls.push(path)
    assert.equal(opts.cache,'no-cache')
    return Response.json(path==='sources.json'?refresh.timetable(fresh):fresh)
  })
  const a=await refresh.pollSnapshot(one)
  assert.equal(a.snapshot,one)
  assert.deepEqual(calls,['sources.json'])
  for(const move of [m=>m.whales.at++,m=>m.loans.at++,m=>m.depths.gate.time++,m=>m.extras.liquidations.time++]){
    const last=fresh
    fresh=structuredClone(last)
    move(fresh.coins.ETH)
    const data=await refresh.pollSnapshot(last)
    assert.deepEqual(data.snapshot,fresh)
    assert.deepEqual(calls.slice(-2),['sources.json','latest.json'])
  }
})
