import assert from 'node:assert/strict'
import test from 'node:test'
import {H,M} from '../site/config.js'
import {buildMap,cascadeHTML} from '../site/cascade.js'
import {advance} from '../site/engine.js'
import {screenRows,forecast} from '../site/view.js'
import {collectRisk} from '../jobs/risk.mjs'
import {riskLines} from '../site/risk.js'
import * as details from '../site/details.js'
import {compute} from '../jobs/compute.mjs'
import * as markets from '../jobs/markets.mjs'
const now=Date.UTC(2027,0,2,7)
const question=(question,volume24hr)=>({question,active:true,acceptingOrders:true,endDate:new Date(now+H),outcomes:['Yes','No'],
  volume24hr,clobTokenIds:['234','567'],outcomePrices:['0.35','0.65'],updatedAt:new Date(now-M)})
test('战争和停火按问题里的主体取，不拿其他国家补空缺',async t=>{
  let matches=true
  t.mock.method(globalThis,'fetch',async url=>{
    if(!url.includes('public-search'))throw Error('offline')
    const markets=[question('Will the US declare war on Cuba?',1e6),question('Will Cuba declare a ceasefire?',1e4)]
    if(matches)markets.push(question('Will the US declare war on Iran?',10),question('Will Israel announce a ceasefire?',20))
    return Response.json({events:[{markets}]})
  })
  const a=await collectRisk(now)
  assert.match(a.odds[0].question,/Iran/)
  assert.match(a.odds[1].question,/Israel/)
  matches=false
  const b=await collectRisk(now)
  assert.equal(riskLines(b,now).filter(x=>x.includes('无对应盘口')).length,2)
  assert.doesNotMatch(JSON.stringify(b),/Cuba/)
})
test('拒绝、谈判破裂不当成停火，每个来源保留最近三条和可用的原文链接',async t=>{
  const verbs=['rejects','collapse','denies','fails','breaks']
  let offset=0
  t.mock.method(globalThis,'fetch',async url=>{
    if(!/bbc|cnbc/.test(url))throw Error('offline')
    const host=url.includes('bbc')?'www.bbc.com':'www.cnbc.com'
    return new Response(verbs.slice(offset).reverse().map((v,i)=>'<item><pubDate>'+new Date(now-(i+1)*M).toUTCString()+
      '</pubDate><title>Iran '+v+' ceasefire negotiations</title><link>https://'+host+'/article/'+i+'</link></item>').join(''))
  })
  for(offset of [0,2]){
    const a=await collectRisk(now)
    assert.equal(a.news.length,6)
    for(const src of ['BBC','CNBC'])assert.deepEqual(a.news.filter(n=>n.source===src).map(n=>n.time),[now-M,now-2*M,now-3*M])
    assert.ok(a.news.every(n=>n.topic!=='停火消息'&&n.link.startsWith('https://')))
    const html=details.newsHTML({...a,news:a.news.concat({...a.news[0],link:'javascript:alert(1)'})},now)
    assert.match(html,/href="https:\/\/www.bbc.com\/article\/0"/)
    assert.doesNotMatch(html,/javascript:/)
  }
})
const point=(kind,price,usd)=>({kind,side:1,price,usd})
const depth=(source,time=now)=>({source,time,mid:1500,tick:.01,low:1490,high:1530,bids:[],asks:[[1504.62,10],[1507,2000],[1520,3000],[1530,4000]]})
function sample(kind='estimate',book=depth('币安永续')){
  const m={time:now,snapshotAt:now,symbol:'ETH',price:1500,depth:book,oiTime:now,whales:{at:now},loans:{at:now},
    interests:{binance:{time:now,ready:true},gate:{time:now,ready:true},okx:{time:now,ready:true}},
    points:[point(kind,1504.62,1200000),point(kind,1507,36440000),point(kind,1520,3000000)]}
  m.cascade=buildMap(m,now)
  return m
}
test('首屏 1504.62 只列本堆，沿途累计另列，估算就在金额旁说明',()=>{
  const m=sample(),r=screenRows({},m,'1h',now)[4]
  assert.match(r,/1,504.62.*120万/)
  assert.doesNotMatch(r,/3,764/)
  assert.match(forecast(m,'1h',false,now),/估算，实际成交通常小得多/)
  assert.match(cascadeHTML(m,m.cascade,now),/沿途累计.*3,764 万/)
})
test('同所盘口才能得出推力结论，借贷没有对应交易所',()=>{
  for(const [kind,source] of [['estimate','币安永续'],['gate','Gate 永续'],['okx','OKX 永续'],['whale','Hyperliquid 永续'],['loan',null]]){
    const m=sample(kind,depth(kind==='gate'?'币安永续':'Gate 永续'))
    assert.equal(m.cascade.up.first,null)
    assert.equal(m.cascade.up.piles[0].enough,null)
    assert.match(cascadeHTML(m,m.cascade,now),/非同所盘口/)
    assert.match(screenRows({},m,'1h',now)[4],/非同所盘口/)
    if(source){
      m.depths={[kind]:depth(source)}
      assert.equal(buildMap(m,now).up.first.price,1504.62)
    }
  }
})
test('盘口、持仓、大户或借贷过期按源时间停算，旧值仅在详情出现',()=>{
  for(const [kind,source] of [['estimate','币安永续'],['whale','Hyperliquid 永续']]){
    const m=sample(kind,depth(source))
    assert.match(screenRows({},m,'1h',now)[4],/1,504.62/)
    assert.doesNotMatch(screenRows({},m,'1h',now+3*M)[4],/1,504.62/)
    const later=now+(kind==='estimate'?2*H+M:4*H)
    assert.match(cascadeHTML(m,m.cascade,later),/旧了/)
    m.depth.time=later
    assert.doesNotMatch(screenRows({},m,'1h',later)[4],/1,504.62/)
  }
  const m=sample('loan')
  assert.match(cascadeHTML(m,m.cascade,now+4*H),/借贷[^<]*旧了/)
})
test('每家的高低只扫自己的强平价，币安尖峰不代替预言机或其他交易所',()=>{
  const m=sample()
  m.bars={};m.book={}
  m.points=['estimate','gate','okx','loan','whale'].map(k=>point(k,1504,200000))
  advance(m,m,{high:1510,low:1490,ranges:{estimate:{t:now,h:1510,l:1490}}})
  assert.deepEqual(m.points.map(p=>p.kind),['gate','okx','loan','whale'])
  const symbol='BTC',interests=Object.fromEntries(['gate','okx','binance'].map(k=>[k,{ready:true,time:now-M,
    points:[point(k==='binance'?'estimate':k,1504,200000)]}]))
  const markets={BTC:{symbol,time:now,price:1500,interests,
    bars:{'1m':[{source:'币安归档',t:now-M,l:1490,h:1510,c:1500}]},
    venueRanges:{estimate:[{t:now-M,l:1490,h:1510}],gate:[{t:now-M,l:1490,h:1510}],okx:[{t:now-M,l:1490,h:1501}],whale:[{t:now-M,l:1490,h:1509}]}}}
  const chain={BTC:{loans:{at:now-M},whales:{at:now-M},points:[point('loan',1504,200000),point('whale',1504,200000)]}}
  const computeOnce=()=>compute({generated:now,markets,chain,fingerprint:'test'}).snapshot.coins.BTC.points.map(p=>p.kind)
  assert.deepEqual(computeOnce(),['okx','loan'])
  chain.BTC.loans.at=now
  chain.BTC.points=[] // 协议预言机重新计算后已清算
  assert.deepEqual(computeOnce(),['okx'])
})

test('各所分钟按自己的时间取极值，去掉未收完的分钟，无原始行进快照',async t=>{
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    if(url.includes('markPriceKlines'))return Response.json([now-M,now].map(t=>[t,100,133,99,100]))
    if(url.includes('history-mark-price-candles')){
      const last=+new URL(url).searchParams.get('after')
      return Response.json({code:'0',data:last===now?[[now-M,100,111,92,100,1],[now,100,150,92,100,0]]:[]})
    }
    if(url.includes('mark_BTC_USDT'))return Response.json([now-M,now].map(t=>({t:t/1000,h:122,l:98})))
    throw Error('误取成交线')
  })
  const r=await markets.venueRanges('BTC',now)
  assert.deepEqual([r.gate,r.okx,r.estimate].map(rows=>rows.map(b=>b.h)),[[122],[111],[133]])
  assert.equal(r.whale,undefined)
  const market={time:now,price:100,bars:{'1m':[]},venueRanges:r,depths:{whale:depth('Hyperliquid 永续')}}
  const result=compute({generated:now,markets:{BTC:market},chain:{},fingerprint:'test'})
  assert.doesNotMatch(JSON.stringify(result),/venueRanges|"asks"|"bids"/)
})

test('ETH 成交穿过 1517.20、标记价未到，小时重算与分钟回放都保留该档',async()=>{
  const {venueEstimate}=await import('../jobs/interest.mjs')
  const entry=1517.2/1.006
  const input={oiTime:now,oiReady:true,oi:[{t:now-3*H,oi:100},
    {t:now-2*H,oi:120,h:entry,l:entry,c:entry},{t:now-H,oi:120,h:1517.69,l:1506,c:1516}]}
  const marks=[{t:now-2*H,h:entry,l:entry},{t:now-H,h:1514.40,l:1506}]
  const gap=venueEstimate('estimate','币安永续',input,now,marks.slice(0,1))
  assert.equal(gap.ready,false)
  assert.equal(gap.markGap,true)
  const has=()=>venueEstimate('estimate','币安永续',input,now,marks).points.some(p=>Math.abs(p.price-1517.2)<.001)
  assert.equal(has(),true)
  marks[1].h=1517.20
  assert.equal(has(),false)
  const prices={symbol:'ETH',time:now,source:'币安推送',price:1516,oiTime:now-M,
    points:[point('estimate',1517.20,120000)],bars:{},book:{}}
  const advanceMark=h=>advance(prices,prices,{high:1517.69,low:1506,ranges:{estimate:{t:now-M,h,l:1506}}})
  advanceMark(1514.40)
  assert.equal(prices.points.length,1)
  advanceMark(1517.20)
  assert.equal(prices.points.length,0)
})

test('旧强平表格按来源逐列标旧，成交穿过不标强平已到',()=>{
  const m=sample()
  assert.doesNotMatch(screenRows({},m,'1h',now,{h:1510})[4],/已到/)
  const html=cascadeHTML(m,m.cascade,now+2*H+1)
  assert.match(html,/<tr class="up"><th>\+1%.*?旧了.*?<\/tr>/)
})
