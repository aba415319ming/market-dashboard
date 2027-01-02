import assert from 'node:assert/strict'
import test from 'node:test'
import {H,M} from '../site/config.js'
import * as rules from '../site/rules.js'
import {openings,collectRisk} from '../jobs/risk.mjs'
import {riskHeadline,riskLines,breakHeadline} from '../site/risk.js'

const end=Date.parse('2027-01-02T05:54:00+09:00')
// 币安 05:53 分钟于 05:54 收盘。前 360 根用真实区间边界代替，逐根原始分钟验收见 hourly.mjs。
function case054() {
  const books={}
  for(const [s,min,max,h,l,c] of [['BTC',48845.3,49380,48880.7,48718.2,48745.1],['ETH',1604.23,1629.9,1605.21,1601.36,1601.6]]){
    const futures=Array.from({length:360},(_,i)=>({t:end+(i-361)*M,h:max,l:min,flow:1}))
    futures.push({t:end-M,h,l,c,flow:-1})
    books[s]={futures,spot:[{t:end-M,flow:-1}]}
  }
  return books
}
test('1 月 2 日 05:54 两币同时跌破，现货和合约共四路主动卖出同向',()=>{
  const data=case054()
  assert.equal(typeof rules.breakoutSignals,'function')
  const [event]=rules.breakoutSignals(data,end,end)
  assert.equal(event.time,end)
  assert.equal(event.side,-1)
  assert.equal(rules.breakoutSignals(data,end-M,end-M).length,0)
  for(const s of ['BTC','ETH'])for(const venue of ['futures','spot']){
    const mixed=case054()
    mixed[s][venue].at(-1).flow=1
    assert.equal(rules.breakoutSignals(mixed,end,end).length,0)
  }
  const gap=case054()
  gap.BTC.futures.splice(1,1)
  assert.equal(rules.breakoutSignals(gap,end,end).length,0)
  Object.assign(data.ETH.futures.at(-1),{c:1604.23,l:1604.23})
  assert.equal(rules.breakoutSignals(data,end,end).length,0)
})

test('没有破位、旧数据和没取到分开提示。过期、未成交和未到阈值不报异动',()=>{
  assert.match(breakHeadline({},end),/没取到/)
  assert.match(breakHeadline({breakAt:end,alerts:[]},end),/未见/)
  assert.match(breakHeadline({breakAt:end-3*M},end),/停在/)
  const oil={kind:'oil',label:'原油',change:-.02,time:end,ttl:H}
  const market={kind:'war',label:'战争',change:.05,time:end,ttl:H}
  const alerts=rules.riskJumps(oil,[market],end)
  assert.equal(alerts.length,2)
  const text=riskHeadline({alerts,at:end},end)
  assert.match(text,/原油-2.0%/)
  assert.match(text,/战争赔率\+5.0点/)
  assert.deepEqual(rules.riskJumps(oil,[market],end+H),[])
  for(const change of [undefined,null,0,.0199,-.0199])assert.deepEqual(rules.riskJumps({...oil,change},[{...market,change}],end),[])
  assert.deepEqual(rules.riskJumps(null,[{...market,change:.0499}],end),[])
})

test('纽约和伦敦各自按冬夏令时及休市日找下次开盘',()=>{
  const next=t=>openings(Date.parse(t)).map(x=>new Date(x.time).toISOString().slice(0,16))
  assert.deepEqual(next('2027-01-01T00:00Z'),['2027-01-04T14:30','2027-01-03T23:00'])
  assert.deepEqual(next('2027-01-16T00:00Z'),['2027-01-19T14:30','2027-01-17T23:00'])
  assert.deepEqual(next('2027-06-05T00:00Z'),['2027-06-07T13:30','2027-06-06T22:00'])
  assert.deepEqual(next('2027-03-26T00:00Z'),['2027-03-29T13:30','2027-03-28T22:00'])
})

test('原文只作文字。外部数据中含 HTML 或在未来的条目不显示，不能触发交易判断',async t=>{
  const rss=(title,at=end-M)=>'<item><pubDate>'+new Date(at).toUTCString()+'</pubDate><title>'+title+'</title></item>'
  const article='Oil prices &amp; inflation'
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.includes('bbc'))return new Response(rss(article)+rss('War starts',end+M)+rss('&lt;script&gt;war&lt;/script&gt;',end))
    throw Error('offline')
  })
  const data=await collectRisk(end)
  assert.equal(data.news.length,1)
  assert.equal(data.news[0].title,'Oil prices & inflation')
  assert.equal(data.news[0].source,'BBC')
  assert.deepEqual(data.alerts.map(a=>a.kind),['news'])
  assert.match(riskLines(data,end).join(' '),/05:53/)
  assert.match(riskHeadline(data,end),/05:53/)
  assert.match(riskHeadline(data,end+2*H),/已停/)
})

test('盘口到期后不继续在首屏提示赔率异动',()=>{
  const odds=[{kind:'war',label:'战争',change:.06,time:end,ttl:M}]
  const risk={at:end,alerts:rules.riskJumps(null,odds,end),odds}
  assert.match(riskHeadline(risk,end),/战争赔率/)
  assert.doesNotMatch(riskHeadline(risk,end+M),/战争赔率/)
})
