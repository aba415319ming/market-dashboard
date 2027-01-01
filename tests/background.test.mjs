import assert from 'node:assert/strict'
import test from 'node:test'
import {collectBackground} from '../jobs/background.mjs'
import {H,D} from '../site/config.js'

const now=Date.UTC(2027,0,1,6)
const miss=()=>new Response(null,{status:503})
const reply=s=>new Response(s)
const source=(url,init)=>{
  const {hostname,searchParams:p}=new URL(url)
  if(hostname==='home.treasury.gov'){
    if(p.get('field_tdr_date_value_month')!=='202612')return miss()
    return reply('<entry><d:NEW_DATE>2026-12-31T00:00:00</d:NEW_DATE><d:BC_10YEAR>4.15</d:BC_10YEAR></entry>')
  }
  if(hostname==='fred.stlouisfed.org')
    return reply('observation_date,DCOILBRENTEU\n2026-12-30,70.1\n2026-12-31,\n')
  if(hostname==='data-api.ecb.europa.eu')return reply([
    'x,D,USD,EUR,SP00,A,2026-12-30,1.20',
    'x,D,JPY,EUR,SP00,A,2026-12-30,180',
    'x,D,JPY,EUR,SP00,A,2026-12-31,170'
  ].join('\n'))
  if(hostname==='www.boj.or.jp')return reply('<h2>次回政策委員会・金融政策決定会合の日程</h2><p>2027年1月21日（木）、22日（金）</p>')
  if(hostname==='api.coingecko.com')return Response.json([
    {id:'stablecoins',market_cap:250e9,updated_at:new Date(now-H).toISOString()}
  ])
  if(hostname==='mcp.cryptoetf.today'){
    const symbol=JSON.parse(init.body).params.arguments.asset.toUpperCase()
    const row=(date,total,a,b)=>({date,totalUsdM:total,funds:[a,b].map(netFlowUsdM=>({netFlowUsdM}))})
    const days=[row('2026-12-30',20,21,-1),symbol==='BTC'?row('2026-12-31',0,0,null):row('2026-12-31',-5,-7,2)]
    const text=JSON.stringify({symbol,days,windowDays:30})
    return reply('event: message\ndata: '+JSON.stringify({result:{content:[{text}]}})+'\n\n')
  }
  if(hostname==='www.deribit.com'){
    const s=p.get('currency')
    const option=(name,oi)=>({instrument_name:s+'-'+name,open_interest:oi,creation_timestamp:now})
    // 第二个周五两端持仓相等，最小偿付有一整段。重复一张不能改变结果。
    return Response.json({result:[option('2JAN27-90-C',90),option('8JAN27-100-P',2),option('1JAN27-95-C',7),
      option('1JAN27-95-P',5),option('1JAN27-100-P',4),option('8JAN27-90-C',2),option('8JAN27-90-C',2)]})
  }
  return miss()
}

test('月初回取上月美债。日值不混日期，ETF 报告不全不填零，周五最大痛点按最小偿付算',async t=>{
  const f=t.mock.method(globalThis,'fetch',async(url,opts)=>source(url,opts))
  const {BTC,ETH}=await collectBackground(now)
  assert.deepEqual(BTC.misc,ETH.misc)
  assert.deepEqual(BTC.misc.map(r=>r.value),['4.15%','70.10 美元/桶','150.00 日元','2,500.00 亿美元',
    '+2,000 万美元（最新日未报齐）','-500 万美元（暂计）'])
  assert.equal(BTC.misc[2].date,'2026-12-30')
  assert.equal(BTC.misc[4].date,'2026-12-30')
  assert.equal(BTC.misc[5].date,'2026-12-31')
  assert.deepEqual(BTC.events.map(r=>r.value),['2027-01-21 至 01-22（七天外）','95 美元','90–100 美元'])
  assert.match(ETH.events[1].label,/ETH 01-01 17:00/)
  assert.equal(BTC.events[1].ttl,2*H)
  assert.equal(BTC.events[0].eventAt,Date.UTC(2027,0,20,15))
  assert.equal(BTC.events[0].ttl,D)
  for(const row of [...BTC.events,...BTC.misc])assert.ok(row.time<=now&&row.ttl>0&&row.source)
  const calls=f.mock.calls.map(c=>c.arguments[0]+(c.arguments[1].body??''))
  assert.equal(new Set(calls).size,calls.length)
})

test('缺来源只停对应数值，空持仓不能冒充痛点，稳定币主源断开改读已折美元的各链汇总',async t=>{
  t.mock.method(globalThis,'fetch',async url=>{
    const {hostname}=new URL(url)
    if(hostname==='stablecoins.llama.fi')return Response.json([{totalCirculatingUSD:{peggedUSD:2e8,peggedEUR:1e8}}])
    if(hostname==='www.deribit.com')return Response.json({result:[{instrument_name:'BTC-1JAN27-95-P',open_interest:null,creation_timestamp:now}]})
    return miss()
  })
  const {BTC}=await collectBackground(now)
  assert.deepEqual(BTC.misc.map(r=>r.value),[null,null,null,'3.00 亿美元',null,null])
  assert.ok(BTC.events.every(r=>r.value===null))
})

test('背景查询先拒绝保留日期，未发送任何请求',async t=>{
  const get=t.mock.method(globalThis,'fetch',async()=>miss())
  for(const d of ['2022-08-25','2023-01-05','2025-06-28','2026-02-28'])
    await assert.rejects(collectBackground(Date.parse(d)))
  assert.equal(get.mock.callCount(),0)
})
