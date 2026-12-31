import test from 'node:test'
import assert from 'node:assert/strict'
import {borrowers,pools,recordBorrow} from '../jobs/chain-index.mjs'
import {liquidation,thresholds} from '../jobs/chain-evm.mjs'
import {whaleRisk,bands,addressesByReserve,dailyFlow,collectChain} from '../jobs/chain.mjs'

const prices = {BTC:50000,ETH:2000}
const topic = '0xb3d084820fb1a9decffb176436bd02558d15fac9b0ddfed8c465bc7359d7dce0'
const raw = i => '0x'+i.toString(16).padStart(64,'0')
const account = i => '0x'+i.toString(16).padStart(40,'0')
const only = (value,coin,lt=0.8,reward=1.05)=>({value,coin,collateral:true,lt,reward})
const debt = (value,coin)=>({value,coin,collateral:false})

test('Pool Borrow 名单按 onBehalfOf 去重，两个池分开处理',()=>{
  const lists = { Aave:new Set(),Spark:new Set() }
  for (const [address,i] of [[pools.Aave,3],[pools.Aave,3],[pools.Spark,6]]) {
    recordBorrow(lists,{address,topics:[topic,raw(2),raw(i),raw(1)]})
  }
  assert.deepEqual([...lists.Aave],[account(3)])
  assert.deepEqual([...lists.Spark],[account(6)])
})

test('索引失败后按连续区块补扫，保留老地址，不越过允许日期',async t=>{
  t.mock.method(globalThis,'fetch',async ()=>new Response('',{status:529}))
  const read = []
  const rpc = async (method,params)=>{
    if (method==='eth_getBlockByNumber') return {timestamp:'0x6b000000'}
    read.push([Number(params[0].fromBlock),Number(params[0].toBlock)])
    return [{address:pools.Aave,topics:[topic,raw(42),raw(11)]}]
  }
  const old = {first:24558868,last:24558868,since:1772323211000,Aave:[account(8)],Spark:[]}
  const next = await borrowers(old,24561000,rpc,1000)
  assert.deepEqual(next.Aave,[account(8),account(11)])
  assert.deepEqual(read,[[24558869,24560868],[24560869,24561000]])
  await assert.rejects(()=>borrowers(null,24558867,rpc))
})

test('eMode 仅成员覆盖清算线，按资产 ID 位图及旧类别分别检查',()=>{
  const base = {id:4n,lt:.8,category:2}
  const categories = new Map([[1,{bitmap:16n,lt:.92}],[2,{bitmap:2n,lt:.97}],[3,{lt:.94}]])
  assert.equal(thresholds(base,1,categories).lt,.92)
  assert.equal(thresholds(base,2,categories).lt,.8)
  assert.equal(thresholds(base,3,categories).lt,.8)
  assert.equal(thresholds({...base,category:3},3,categories).lt,.94)
})

test('贷款共同涨跌、抵押比例、奖励与反向清算',()=>{
  const a={health:1.6,debt:200000,collateral:400000,parts:[
    only(300000,'BTC'),only(100000,'ETH',.8,1.04),debt(200000)
  ]}
  const points=liquidation(a,prices).points
  assert.deepEqual(points.map(p=>p.price),[31250,1250])
  assert.deepEqual(points.map(p=>p.usd),[78750,26000])
  assert.equal(points[0].side,-1)
  const b={...a,parts:[only(100000,'BTC'),only(300000),debt(200000,'ETH')]}
  const up=liquidation(b,prices).points[0]
  assert.equal(up.side,1)
  assert.equal(up.price,100000)
  assert.equal(up.usd,26250)
})

test('不足十万、账户复核不符、正在被清、循环贷各自处理',()=>{
  const a={health:1.1,debt:200000,collateral:300000,parts:[only(300000,'ETH'),debt(200000,'ETH')]}
  assert.equal(liquidation({...a,debt:100000},prices),null)
  assert.equal(liquidation({...a,debt:120000},prices),null)
  assert.deepEqual(liquidation({...a,health:.9},prices),{activeUSD:200000,loopUSD:200000,points:[]})
  assert.equal(liquidation(a,prices).loopUSD,200000)
  assert.deepEqual(liquidation(a,prices).points,[])
})

test('Hyperliquid 只用有强平价、方向正确且 30% 内的数据，方向和来源分档',()=>{
  const p={coin:'BTC',entryPx:'50500',liquidationPx:'35000',szi:'2',leverage:{value:3}}
  const point=whaleRisk(p,prices)
  assert.equal(point.usd,70000)
  assert.equal(point.side,-1)
  for(const x of [null,34999,55000]) assert.equal(whaleRisk({...p,liquidationPx:x},prices),undefined)
  assert.equal(whaleRisk({...p,liquidationPx:55000,szi:'-2'},prices).side,1)
  const groups=bands([point,point,{...point,kind:'loan'}])
  assert.equal(groups.length,2)
  assert.equal(groups.find(p=>p.kind==='whale').usd,140000)
  assert.deepEqual(Object.keys(groups[0]).sort(),['kind','price','side','usd'])
})

test('储备名单按本金前 20、只看原链，24 小时对齐且不插值',()=>{
  const csv=Array.from({length:21},(_,i)=>['ETH','Non Staking','ETH',123,account(i),i+1].join(','))
  csv.push(['ETH','Non Staking','BSC',123,account(55),100].join(','))
  const addresses=addressesByReserve(csv.join('\n'))
  assert.equal(addresses.ETH.length,20)
  assert.equal(addresses.ETH[0],account(20))
  assert.equal(dailyFlow([{at:100,balance:8}],86400400,5),-3)
  assert.equal(dailyFlow([{at:100,balance:8}],90000400,5),null)
})

test('链上全断时旧时段不沿用，四小时内复用同一时段的标时数据',async t=>{
  t.mock.method(globalThis,'fetch',async ()=>{throw Error('断源')})
  const now=Date.UTC(2026,11,30,11,0)
  const expired={at:now-14400000}
  const stale={whales:expired,loans:expired,points:[{kind:'loan',usd:5000}]}
  const previous={BTC:stale,ETH:stale}
  const current=await collectChain({now,prices,previous})
  assert.deepEqual(current.BTC,{points:[],whales:null,loans:null,flows:null})
  const recent=await collectChain({now:expired.at,prices,previous})
  assert.deepEqual(recent.BTC.points,stale.points)
  assert.equal(recent.BTC.loans.at,expired.at)
})
