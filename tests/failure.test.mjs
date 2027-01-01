import test from 'node:test'
import assert from 'node:assert/strict'
import { aggregate, archiveDay, collectMarkets, conversion, ratioAt } from '../jobs/markets.mjs'
import { status, advance, selected, triggerBar } from '../site/engine.js'
import { usdt, leverage, minuteHistory, stream } from '../site/feed.js'
import { filterSpike } from '../site/rules.js'
import { forecast, quote } from '../site/view.js'
import { H, M, D, span } from '../site/config.js'

// 所有联网动作在测试进程内替换。时钟设在未来，避免命中已有的真实归档缓存。
const now=Date.UTC(2030,6,15,8,47), end=now-47*M
const samples=(n,step=H,until=end)=>Array.from({length:n},(_,i)=>{
  const c=50000+100*Math.sin(i*.3)+i
  return {t:until-(n-i)*step,o:c-5,h:c+10,l:c-10,c,v:1000,source:'币安归档'}
})
function state() {
  const bars=Object.fromEntries(['1d','4h','1h'].map(k=>[k,samples(200,span[k],Math.floor(now/span[k])*span[k])]))
  const m={symbol:'BTC',price:50200,time:now,r:.45,ratioTime:end,bars,book:{},points:[],source:'币安永续'}
  advance(m,m)
  return m
}
function mockNetwork(t, fn=()=>null, clock=now) {
  t.mock.method(Date,'now',()=>clock)
  t.mock.method(globalThis,'WebSocket',class {
    constructor(){throw Error('推送断开')}
  })
  t.mock.method(globalThis,'fetch',async url=>{
    const value=fn(new URL(url))
    return value==null?new Response('',{status:451}):Response.json(value)
  })
}

test('两段保留日期在归档请求发出前被拒绝', async t=>{
  mockNetwork(t)
  for(const date of ['2022-08-25','2023-01-05','2025-06-28','2026-02-28'])
    await assert.rejects(archiveDay('BTC',date),/受限日期/)
  assert.equal(fetch.mock.callCount(),0)
})

test('整点数据不足不混用，OKX 断则整段改用 Gate，两个都断则缺省', async t=>{
  let n=720
  mockNetwork(t,url=>url.host==='api.gateio.ws'?Array.from({length:n},(_,i)=>({
    time:(end-i*H)/1000,lsr_account:720-i
  })):null)
  const sample=await ratioAt('BTC')
  assert.equal(sample.ratioSource,'Gate')
  assert.equal(sample.r,719.5/720)
  assert.equal(sample.ratioTime,end)
  n=719
  assert.equal((await ratioAt('BTC')).r,null)
})

test('USDT 主源断开切 Kraken，币安持仓、费率、人数独立失败',async t=>{
  mockNetwork(t,url=>url.host==='api.kraken.com'?{result:{USDTUSD:{c:['1.001']}}}:
    url.pathname.endsWith('fundingRate')?[{fundingRate:null,fundingTime:now}]:
    url.pathname.endsWith('openInterest')?{openInterest:'3000',time:now}:null)
  assert.equal((await usdt()).source,'Kraken')
  const x=await leverage('BTC')
  assert.equal(x.oi,3000)
  assert.ok(Number.isNaN(x.fee)&&Number.isNaN(x.ratio))
})

test('币安推送断、归档断，REST 返回真价和 K 线。其他源逐项缺失，不虚构快照',async t=>{
  mockNetwork(t,url=>{
    if(url.hostname!=='fapi.binance.com')return
    const params=url.searchParams
    if (url.pathname.endsWith('/price'))return {price:'50123.4',symbol:params.get('symbol'),time:now}
    const step=span[params.get('interval')],until=+params.get('endTime')+1
    return samples((until-params.get('startTime'))/step, step,until).map(b=>[b.t,b.o,b.h,b.l,b.c,1,0,b.v])
  })
  const {BTC:m}=await collectMarkets({now,from:now-H})
  assert.equal(m.price,50123.4)
  assert.equal(m.source,'币安合约')
  assert.equal(m.bars['1m'].length,60)
  assert.ok(m.bars['1h'].length>720 && m.bars['4h'].length>180)
  assert.equal(m.bars['1d'].length,365)
  assert.equal(m.oiTime,null)
  assert.equal(m.usdt,null)
  assert.equal(m.funding,null)
  assert.equal(m.r,null)
  assert.ok(Object.values(m.extras).every(x=>x===null))
})

test('币安断源，OKX 只按最后共同小时、7 天成交额换算历史，绝不推进实时报价或时间',async t=>{
  mockNetwork(t,url=>{
    if(url.hostname!=='www.okx.com')return
    if(url.pathname.endsWith('/ticker'))return {code:'0',data:[{last:'50001',ts:String(now)}]}
    if(!url.pathname.endsWith('/history-candles'))return
    const params=url.searchParams,step=params.get('bar')==='1H'?H:M
    return {code:'0',data:Array.from({length:+params.get('limit')},(_,i)=>[
      +params.get('after')-(i+1)*step,51000,51500,50500,51000,0,0,500,1
    ])}
  })
  const hs=samples(32*24+6,H,end-2*H)
  const p={bars:{'1h':hs},price:49500,time:now-70_000,source:'币安合约'}
  const {BTC:m,ETH:legacy}=await collectMarkets({now,from:now-H,previous:{BTC:p,ETH:{...p,source:'OKX 换算 1 分钟收盘'}}})
  assert.equal(m.stale,true)
  assert.equal(m.source,p.source)
  assert.equal(m.price,p.price)
  assert.equal(m.time,p.time)
  assert.equal(legacy.stale,true)
  assert.equal(legacy.price,null)
  assert.equal(legacy.time,null)
  assert.notEqual(m.price,50001)
  assert.equal(m.bars['1m'].length,60)
  assert.equal(m.bars['1m'][0].source,'OKX 换算')
  assert.ok(Math.abs(m.bars['1m'][0].c-hs.at(-1).c)<1e-7)
  assert.equal(m.bars['1m'][0].v,1000)
  assert.equal(m.anchor,hs.at(-1).t)
  assert.equal(conversion(hs,hs.slice(-167)),null)
  assert.equal(aggregate(hs.slice(1,4),4*H).length,0)
})

test('网页币安推送、REST 同时断开，OKX 只给比价回调',async t=>{
  mockNetwork(t,url=>url.host==='www.okx.com'?{code:'0',data:[{last:'50001',ts:String(now)}]}:null)
  globalThis.document={hidden:false,addEventListener(){},removeEventListener(){}}
  const prices=[],checks=[],minutes=[],statuses=[]
  const stop=stream((...x)=>prices.push(x),s=>checks.push(s),s=>minutes.push(s),(...x)=>statuses.push(x))
  t.after(()=>{stop();delete globalThis.document})
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(prices,[])
  assert.deepEqual(minutes,[])
  assert.deepEqual(checks.sort(),['BTC','ETH'])
  assert.deepEqual(statuses,[['BTC',true],['ETH',true]])
})

test('网页按开盘时刻分页读取分钟，保留盘中、去重排序、有缺口绝不补数',async t=>{
  const start=now-1001*M
  mockNetwork(t,url=>{
    assert.equal(url.host,'fapi.binance.com')
    assert.equal(url.searchParams.get('interval'),'1m')
    const params=url.searchParams,rows=[]
    for(let i=+params.get('startTime');i<=+params.get('endTime');i+=M)
      if(i!==start+M)rows.push([i,100,101,99,100,null,null,456])
    return [...rows,rows[0]].reverse()
  })
  const result=await minuteHistory('BTC',start,now+5000)
  assert.equal(result.length,1001)
  assert.equal(result[0].t,start)
  assert.equal(result[1].t,start+2*M)
  assert.deepEqual(result.at(-1),{t:now,o:100,h:101,l:99,c:100,v:456,source:'币安合约'})
  assert.equal(fetch.mock.callCount(),2)
  assert.deepEqual(await minuteHistory('BTC',now,now),[])
})

test('两家 24 小时强平单列，OKX 卖出为多单，持仓使用报告日，期权只保留周五',async t=>{
  let cftcCount=0
  mockNetwork(t,url=>{
    if(url.hostname==='api.gateio.ws'){
      if(url.pathname.includes('/contracts/'))return {quanto_multiplier:'.01'}
      if(url.pathname.endsWith('/liq_orders'))return +url.searchParams.get('from')===(now-D)/1000?
        [{time:(now-D)/1000,order_size:-4,fill_price:5000}]:[]
    }
    if(url.pathname.endsWith('/instruments'))return {code:'0',data:[{ctVal:'0.1',ctValCcy:'BTC'}]}
    if(url.pathname.endsWith('/liquidation-orders'))return {code:'0',data:[{instId:'BTC-USDT-SWAP',details:[
      {ts:now-300,side:'sell',posSide:'short',bkPx:5000,sz:2},
      {ts:now-100,side:'buy',posSide:'long',bkPx:4000,sz:1}
    ]}]}
    if(url.hostname==='publicreporting.cftc.gov'){
      cftcCount++
      return [{cftc_contract_market_code:'133741',report_date_as_yyyy_mm_dd:'2030-07-09T00:00:00.000',open_interest_all:'1000'}]
    }
    if(url.pathname.endsWith('/get_expirations'))return {result:{btc:{option:['17JUL30','19JUL30','19JUL30']}}}
  })
  const {BTC:m,ETH:other}=await collectMarkets({now,from:now-H})
  const {value}=m.extras.liquidations
  assert.deepEqual(Object.keys(value).sort(),['gate','okx'])
  assert.equal(value.gate.long,200)
  assert.equal(value.gate.short,0)
  assert.equal(value.okx.long,1000)
  assert.equal(value.okx.short,400)
  assert.equal(other.extras.liquidations.value.okx,null)
  assert.equal(m.extras.cme.reportDate,'2030-07-09')
  assert.equal(cftcCount,1)
  assert.deepEqual(m.extras.events.value,[{time:Date.UTC(2030,6,19,8),name:'BTC 期权到期'}])
})

test('采集跨过两分钟时，按最后成交时间补齐新闭合的分钟', async t=>{
  const live=now+2*M+4_000
  mockNetwork(t,url=>{
    if (url.hostname!=='fapi.binance.com')return
    const params=url.searchParams
    if (url.pathname.endsWith('/price'))return {price:'50123.4',symbol:params.get('symbol'),time:live}
    if (params.get('interval')!=='1m')return
    const until=+params.get('endTime')+1
    return samples((until-params.get('startTime'))/M,M,until).map(b=>[b.t,b.o,b.h,b.l,b.c,1,0,b.v])
  },live)
  const {BTC:m}=await collectMarkets({now,from:now-H})
  assert.equal(m.time,live)
  assert.equal(m.bars['1m'].length,62)
  assert.equal(m.bars['1m'].at(-1).t+M,now+2*M)
})

test('关键接口全断只留旧价原时间，过 5 分钟不再给方向',async t=>{
  mockNetwork(t)
  const prior={price:50000,time:now-5*M,source:'币安推送',r:.6,ratioTime:now-8*H}
  const {BTC:m}=await collectMarkets({now,previous:{BTC:prior,ETH:prior},from:now-20*M})
  assert.equal(m.time,prior.time)
  assert.equal(m.r,null)
  assert.equal(m.bars['1m'].length,0)
  assert.match(forecast(m,'4h',null,now),/数据不够，不下结论/)
  assert.doesNotMatch(forecast(m,'4h',null,now),/偏上|偏下/)
})

test('现价断 60 秒标时，断 5 分钟停止，断网保留上次时间',()=>{
  const m=state()
  assert.equal(status(m,'4h',now+59_999).old,false)
  assert.match(quote(m,now+M),/上次/)
  assert.match(quote(m,now+M,true),/离线/)
  assert.equal(status(m,'4h',now+M).reason,'')
  assert.match(forecast(m,'4h',null,now+5*M),/数据不够，不下结论/)
})

test('断源即冻结，哪怕上次币安成交还不到 60 秒也不触发',()=>{
  const m=state(),before=JSON.stringify(m.book)
  m.stale=true
  advance(m,m,{high:m.price*2,low:m.price/2,minuteClose:m.price*2,minuteEnd:end})
  assert.equal(JSON.stringify(m.book),before)
  assert.match(quote(m,now+1),/上次 币安永续/)
})

test('正常日线没有误报，K 线晚 30 分钟提示，缺两根停止',()=>{
  const m=state()
  assert.deepEqual(status(m,'1d',now).warnings,[])
  m.bars['4h'].pop()
  assert.deepEqual(status(m,'4h',end+29*M).warnings,[])
  assert.match(status(m,'4h',end+30*M).warnings.join(''),/K 线晚/)
  m.bars['4h'].pop()
  assert.equal(status(m,'4h',now).reason,'K 线缺失')
})

test('合约价差超过 0.5%、USDT 偏离 1% 均冻结旧判断和作废价',()=>{
  for(const issue of [{spread:.0051},{usdt:{price:.9899}}]){
    const m=state(), old=JSON.stringify(m.book)
    Object.assign(m,issue,{price:1})
    advance(m,m)
    assert.equal(JSON.stringify(m.book),old)
    assert.match(forecast(m,'4h',null,now),/数据不够，不下结论/)
  }
})

test('3σ 插针只用当前和已知分钟，收回忽略，突破持续两分钟才放行',()=>{
  const bar={h:111,l:99,c:110}
  assert.equal(filterSpike(100,{...bar,c:101},.03).h,101)
  for(const [closes,expected] of [[[110,101],[100,101]],[[110,110,110],[100,100,111]]]){
    const m={price:100,book:{'4h':{b:{sigma:.03}}}}
    const highs=closes.map((c,i)=>{
      const checked=triggerBar(m,{...bar,t:now+i*M,c})
      m.price=checked.c
      return checked.h
    })
    assert.deepEqual(highs,expected)
  }
})

test('多空人数过 8 小时切乙，链上断源只移除链上贡献',()=>{
  const m=state()
  assert.equal(selected(m.book['4h']).version,'A')
  m.ratioTime=now-8*H
  m.oiTime=now
  m.points=['estimate','loan','whale'].map(kind=>({kind,price:52000,side:1,usd:40}))
  advance(m,m)
  assert.equal(selected(m.book['4h']).version,'B')
  assert.match(status(m,'4h',now).warnings.join(''),/缺多空人数/)
  assert.deepEqual(m.points.map(p=>p.kind),['estimate'])
})
