import test from 'node:test'
import assert from 'node:assert/strict'
import {H,M} from '../site/config.js'
import {binance,gate,okx,json} from '../site/venues.js'
import {loadDepth,loadInterest} from '../jobs/interest.mjs'

const end=Date.UTC(2027,0,1,6), now=end+11*M, start=end-720*H
const hours=Array.from({length:720},(_,i)=>({t:start+i*H,h:105,l:95,c:100}))
const value=t=>100+(t-start)/H
const record=t=>({timestamp:t,sumOpenInterest:String(value(t)),symbol:'BTCUSDT'})
const miss=()=>new Response(null,{status:503})

test('持仓按结束整点补 500 + 221 个点，首小时有前值，重开不再请求',async t=>{
  const calls=[]
  t.mock.method(globalThis,'fetch',async url=>{
    const {pathname,searchParams:p}=new URL(url)
    const limit=+p.get('limit'),a=+p.get('startTime'),b=+p.get('endTime')
    calls.push([pathname,p.get('period'),p.get('symbol'),limit,a,b])
    const rows=Array.from({length:limit},(_,i)=>record(b-i*H))
    return Response.json([record(b+H),...rows,record(a),record(a-M)])
  })
  const data=await loadInterest('BTC',hours,now)
  assert.deepEqual(calls,[500,221].map((n,i)=>['/futures/data/openInterestHist','1h','BTCUSDT',n,
    i===0?start+221*H:start,i===0?end:start+220*H]))
  assert.equal(data.oiReady,true)
  assert.equal(data.oiTime,end)
  assert.equal(data.oiSamples.length,721)
  assert.equal(data.oi.length,721)
  assert.deepEqual(data.oi[0],{t:start-H,oi:value(start)})
  assert.deepEqual(data.oi[1],{...hours[0],oi:value(start+H)})
  assert.deepEqual(data.oi.at(-1),{...hours.at(-1),oi:value(end)})
  assert.equal(data.oiChange,value(end)/value(end-24*H)-1)
  assert.deepEqual(await loadInterest('BTC',hours,now,data.oiSamples),data)
  assert.equal(calls.length,2)
})

test('优先使用归档，补最后一个整点，不取未收的小时和未来值',async t=>{
  const f=t.mock.method(globalThis,'fetch',async()=>Response.json([record(end)]))
  const seed=[[start,2],[end+H,3]]
  const metrics=hours.map(({t})=>({t,oi:value(t)}))
  const data=await loadInterest('BTC',[...hours,{...hours[0],t:end}],now,seed,metrics)
  assert.equal(data.oiReady,true)
  assert.equal(data.oiSamples[0][1],value(start))
  assert.equal(data.oiTime,end)
  assert.deepEqual(f.mock.calls.map(c=>c.arguments[0]),[binance('BTC').interest(end,end+H)])
})

test('持仓两小时内可用，忽略错币、未来和错时，行情缺口不跨段估算',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json([{...record(end),symbol:'ETHUSDT'},record(end-1),record(end+H)]))
  const seed=hours.map(({t})=>[t,value(t)])
  const stale=await loadInterest('BTC',hours,now,seed)
  assert.equal(stale.oiTime,end-H)
  assert.equal(stale.oiChange,value(end-H)/value(end-25*H)-1)
  assert.equal(stale.oiReady,true)
  assert.equal(stale.oi.at(-1).t,end-2*H)
  const expired=await loadInterest('BTC',hours,now,seed.slice(0,-1))
  assert.equal(expired.oiReady,false)
  assert.deepEqual(expired.oi,[])
  seed.push([end,value(end)])
  const withoutBar=await loadInterest('BTC',hours.toSpliced(90,1),now,seed)
  assert.equal(withoutBar.oiReady,true)
  assert.deepEqual(withoutBar.oi[0],{t:hours[90].t,oi:value(hours[91].t)})
  assert.equal(withoutBar.oi[1].t,hours[91].t)
  const withoutSample=await loadInterest('BTC',hours,now,seed.toSpliced(80,1))
  assert.equal(withoutSample.oiReady,true)
  assert.equal(withoutSample.oi[80].oi,undefined)
  assert.equal(withoutSample.oi[80].c,hours[79].c)
})

test('受限日期、非整点和超限持仓查询不能发送',async t=>{
  const f=t.mock.method(globalThis,'fetch',async()=>miss())
  const api=binance('ETH')
  for(const day of ['2022-08-25','2023-01-05','2025-06-28','2026-02-28']){
    const at=Date.parse(day)
    assert.throws(()=>api.interest(at,at+H))
    await assert.rejects(loadInterest('ETH',hours,at))
  }
  assert.throws(()=>api.interest(end-H+M,end+M))
  assert.throws(()=>api.interest(end-501*H,end))
  assert.equal(f.mock.callCount(),0)
})

test('Gate 盘口按合约面值换算，两侧由近到远累计，合约规格只读一次',async t=>{
  const a=gate('ETH'), quote=p=>({p:String(p),s:2})
  const f=t.mock.method(globalThis,'fetch',async url=>{
    if(url===a.contract)return Response.json({name:'ETH_USDT',quanto_multiplier:'0.01'})
    if(url===a.depth(1))return Response.json({update:now/1000,bids:[99,95,84,80].map(quote),asks:[101,107,116,120].map(quote)})
    return miss()
  })
  const [{gate:book}]=await Promise.all([loadDepth('ETH',now),json(a.contract)])
  assert.equal(f.mock.calls.filter(c=>c.arguments[0]===a.contract).length,1)
  assert.deepEqual(book,{source:'Gate 永续',time:now,tick:1,mid:100,low:84,high:116,
    bids:[[99,1.98],[95,3.88],[84,5.56]],asks:[[101,2.02],[107,4.16],[116,6.48]]})
})

test('Gate 过时改取币安 1000 档，记录实际最远价，不外推或拼盘',async t=>{
  const quote=p=>[String(p),'2']
  const f=t.mock.method(globalThis,'fetch',async url=>{
    if(url===gate('BTC').contract)return Response.json({name:'BTC_USDT',quanto_multiplier:'0.0001'})
    if(url===gate('BTC').depth(50))return Response.json({update:(now-H)/1000,bids:[quote(8000)],asks:[quote(12000)]})
    if(url===binance('BTC').depth)return Response.json({T:now-1,bids:[9999,9998,9997,9996].map(quote),asks:[10001,10002,10003,10004].map(quote)})
    return miss()
  })
  const {estimate:book,gate:g}=await loadDepth('BTC',now)
  assert.equal(g,undefined)
  assert.match(f.mock.calls.find(c=>c.arguments[0]===binance('BTC').depth).arguments[0],/depth\?symbol=BTCUSDT&limit=1000$/)
  assert.deepEqual(book,{source:'币安永续',time:now-1,tick:2,mid:10000,low:9996,high:10004,
    bids:[[9999,19998],[9997,59988],[9996,79980]],asks:[[10001,20002],[10003,60012],[10004,80020]]})
})

test('盘口无效或请求失败返回缺失',async t=>{
  t.mock.method(globalThis,'fetch',async url=>url===binance('ETH').depth?
    Response.json({T:now,bids:[[90,3],[99,1]],asks:[[101,1]]}):miss())
  assert.deepEqual(await loadDepth('ETH',now),{})
  assert.deepEqual(await loadDepth('BTC',now),{})
})

test('OKX 合约张数、Hyperliquid 币数独立换成美元，盘口不混用',async t=>{
  const api=okx('ETH')
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if(url===api.contract)return Response.json({data:[{instId:api.id,ctValCcy:'ETH',ctVal:'0.1'}]})
    if(url===api.depth)return Response.json({data:[{ts:String(now),bids:[[99,2]],asks:[[101,5]]}]})
    if(init.method==='POST')return Response.json({coin:'ETH',time:now,levels:[[{px:'99',sz:'2'}],[{px:'101',sz:'5'}]]})
    return miss()
  })
  const {okx:ok,whale}=await loadDepth('ETH',now)
  assert.equal(ok.asks[0][1],50.5)
  assert.equal(whale.asks[0][1],505)
})
