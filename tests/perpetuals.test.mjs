import test from 'node:test'
import assert from 'node:assert/strict'
import { H,M } from '../site/config.js'
import { pairedInterest } from '../jobs/interest.mjs'
import * as markets from '../jobs/markets.mjs'

const end=Date.UTC(2027,0,2,4),now=end+7*M

test('OKX 与 Gate 持仓独立计算，标时、合约面额与自家合约价一致',async t=>{
  assert.equal(typeof markets.historicalInterest,'function')
  const samples=simulate(t)
  const at=await markets.historicalInterest('BTC',end,end)
  const result=at(now)
  for(const [k,price] of [['gate',50000],['okx',49000]]){
    const x=result[k]
    assert.equal(x.time,end)
    assert.equal(x.ready,true)
    assert.equal(x.points.length,8)
    assert.ok(x.points.every(p=>p.kind===k))
    const long=x.points.find(p=>Math.abs(p.price-price*.904)<.001)
    assert.ok(long)
    assert.ok(Math.abs(long.usd-long.price*.35*(k==='gate'?2:3))<1e-5)
    assert.doesNotMatch(JSON.stringify(x),/open_interest|oiCcy|quanto_multiplier|bars|samples/)
  }
  assert.ok(samples.okx>1)
  assert.ok(samples.gate>0)
})

test('未到下一整点不使用未来持仓，超过两小时只停失效一方',async t=>{
  simulate(t,{lag:2})
  const at=await markets.historicalInterest('BTC',end-2*H,end)
  const a=at(end-H+7*M)
  assert.equal(a.okx.time,end-H)
  assert.equal(a.gate.time,end-2*H)
  assert.equal(a.gate.ready,true)
  const b=at(now)
  assert.equal(b.gate.ready,false)
  assert.equal(b.gate.points.length,0)
  assert.equal(b.okx.ready,true)
})

test('抽取持仓和蜡烛前检查日期边界',async t=>{
  const spy=t.mock.method(globalThis,'fetch',async()=>{throw Error()})
  await assert.rejects(markets.historicalInterest('ETH',Date.UTC(2026,1,27),end))
  assert.equal(spy.mock.callCount(),0)
})

test('缺一根时，只算已收盘且有完整行情的增量，不能跨缺口推算',()=>{
  const bars=Array.from({length:10},(_,i)=>({t:end-(10-i)*H,h:50000,l:50000,c:50000}))
  const samples=bars.map(({t},i)=>({t,oi:100+(i>=7?40:0)+(i>=8?2:0)}))
  const calc=(b,s)=>pairedInterest('gate','Gate 永续',b,s,now,bars)
  const gap=calc(bars,samples.toSpliced(6,1))
  assert.equal(gap.ready,true)
  assert.equal(gap.time,end)
  assert.ok(gap.points.length>0)
  assert.deepEqual(calc(bars.toSpliced(7,1),samples).points,gap.points)
  const late=calc(bars.slice(0,-1),samples)
  assert.equal(late.time,end-H)
  assert.equal(late.ready,true)
})

function simulate(t,{lag=0}={}){
  const count={okx:0,gate:0}
  const series=(n,b,fn)=>Array.from({length:n},(_,i)=>fn(b-i*H))
  t.mock.method(globalThis,'fetch',async url=>{
    const {pathname,searchParams:params}=new URL(url)
    if(pathname.endsWith('/open-interest-history')){
      count.okx++
      const last=Math.floor(+params.get('end')/H)*H
      return Response.json({code:'0',data:series(Math.min(100,+params.get('limit')),last,t=>[
        String(t),'1000000',String(t===end-H?103:100),'999999999'
      ])})
    }
    if(pathname.endsWith('/history-mark-price-candles'))return Response.json({code:'0',data:
      series(+params.get('limit'),+params.get('after')-H,t=>[t,49000,49000,49000,49000,1])})
    if(pathname.endsWith('/history-candles'))return Response.json({code:'0',data:
      series(+params.get('limit'),+params.get('after')-H,t=>[t,49000,49000,49000,49000,0,0,1,1])})
    if(pathname.endsWith('/BTC_USDT'))return Response.json({name:'BTC_USDT',quanto_multiplier:'.001'})
    if(pathname.endsWith('/contract_stats')){
      count.gate++
      return Response.json(series(722,end-(lag+1)*H,t=>({time:t/1000,open_interest:t===end-H?102000:100000})))
    }
    if(pathname.endsWith('/candlesticks'))return Response.json(series(722,end-H,t=>({t:t/1000,c:50000,h:50000,l:50000})))
    return new Response(null,{status:503})
  })
  return count
}
