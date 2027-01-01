import test from 'node:test'
import assert from 'node:assert/strict'
import {FIRST,pools,recordBorrow,rebuild} from '../jobs/chain-index.mjs'
import {liquidation,thresholds,rpc} from '../jobs/chain-evm.mjs'
import {whaleRisk,bands,addressesByReserve,dailyFlow,collectChain,loanSummary,largeLoans} from '../jobs/chain.mjs'

import {bluePoint,morpho} from '../jobs/chain-morpho.mjs'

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

const H=3600000, now=Date.UTC(2026,11,31,9,7)
const hex=n=>'0x'+n.toString(16)
const cursor=()=>({first:FIRST,last:FIRST+6000,since:1772323211000,total:1,scanHour:Math.floor(now/H)})
const startTime=n=>1772323211000+(n-FIRST)*12000
function fallback(head,logs) {
  return async (method,[filter])=>{
    if(method==='eth_getBlockByNumber'){
      const n=filter==='finalized'?head:Number(filter)
      return {number:hex(n),timestamp:hex(startTime(n)/1000)}
    }
    assert.equal(method,'eth_getLogs')
    return logs(Number(filter.fromBlock),Number(filter.toBlock))
  }
}
const event=(n,i)=>({blockNumber:hex(n),address:pools.Aave,topics:[topic,raw(42),raw(i)]})

test('不读 3 月 1 日前的块，扫描整个允许区间且无重叠',async t=>{
  const api=t.mock.method(globalThis,'fetch',async()=>{throw Error('不应访问')})
  await assert.rejects(()=>rpc('eth_getBlockByNumber',[hex(FIRST-1),false]))
  await assert.rejects(()=>rpc('eth_getLogs',[{fromBlock:hex(FIRST-1),toBlock:hex(FIRST)}]))
  assert.equal(api.mock.callCount(),0)
  const reads=[]
  const latest=FIRST+25000
  const index=await rebuild(now,fallback(latest,(a,b)=>{reads.push([a,b]);return [event(b,b)]}),0)
  assert.deepEqual(reads.sort(([a],[b])=>a-b),[
    [FIRST,FIRST+5000],[FIRST+5001,FIRST+15000],[FIRST+15001,latest]
  ])
  assert.equal(index.first,FIRST)
  assert.equal(index.last,latest)
  assert.equal(index.since,startTime(FIRST))
  assert.equal(index.Aave.length,3)
})

test('dRPC 允许 100 块，101 块跳过。大范围请求失败时紧贴历史游标回退 100 块',async t=>{
  const called=[], head=FIRST+200
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const host=new URL(url).hostname
    const {method,params}=JSON.parse(opts.body)
    if(!method)return new Response('',{status:529})
    if(method==='eth_getBlockByNumber'){
      const n=params[0]==='finalized'?head:Number(params[0])
      return Response.json({result:{number:hex(n),timestamp:hex(startTime(n)/1000)}})
    }
    const a=Number(params[0].fromBlock),b=Number(params[0].toBlock)
    called.push([host,a,b])
    if(host!=='eth.drpc.org')return new Response('',{status:403})
    return Response.json({result:[event(b,13)]})
  })
  await assert.rejects(()=>rpc('eth_getLogs',[{fromBlock:hex(FIRST),toBlock:hex(FIRST+100)}]))
  assert.ok(!called.some(([host])=>host==='eth.drpc.org'))
  const index=await rebuild(now,rpc,0)
  assert.deepEqual(called.filter(([host])=>host==='eth.drpc.org').map(([,a,b])=>[a,b]),
    [[FIRST,FIRST+99],[FIRST+100,FIRST+199],[FIRST+200,head]])
  assert.equal(index.first,FIRST)
  assert.deepEqual(index.Aave,[account(13)])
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
  assert.equal(up.coin,'ETH')
  assert.equal(up.price,4000)
  assert.equal(up.usd,200000)
})

test('不足十万、账户复核不符、正在被清、循环贷各自处理',()=>{
  const a={health:1.1,debt:200000,collateral:300000,parts:[only(300000,'ETH'),debt(200000,'ETH')]}
  assert.equal(liquidation({...a,debt:100000},prices),null)
  assert.equal(liquidation({...a,collateral:1999,parts:[only(1999),debt(200000)]},prices),null)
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
  const stale={whales:expired,loans:{...expired,loopCount:0},points:[{kind:'loan',usd:5000}]}
  stale.loans.large=[]
  stale.loans.pools=[{protocol:'Aave v3'}]
  const previous={BTC:{...stale,loans:{...stale.loans,reference:{}}},ETH:{...stale,loans:{...stale.loans,reference:{}}},state:{index:cursor()}}
  const current=await collectChain({now,prices,previous})
  assert.deepEqual(current.BTC,{points:[],whales:null,loans:null,flows:null})
  const recent=await collectChain({now:expired.at,prices,previous})
  assert.deepEqual(recent.BTC.points,stale.points)
  assert.equal(recent.BTC.loans.at,expired.at)
})

test('小时内同一份余额、四小时内同一轮已补齐名单及估值直接复用',async t=>{
  const api=t.mock.method(globalThis,'fetch',async()=>{throw Error('不应请求')})
  const at=now-100
  const saved={whales:{at},loans:{at,reference:{},large:[],pools:[{protocol:'Aave v3'}]},points:[]}
  const previous={BTC:{...saved,flows:{at,balance:1}},ETH:{...saved,flows:{at,balance:2}},
    state:{index:cursor(),exchange:{stamp:'20261231'},history:{BTC:[{at,balance:1}],ETH:[{at,balance:2}]}}}
  const next=await collectChain({now,prices,previous})
  assert.equal(next.BTC.flows.at,at)
  assert.equal(next.ETH.flows.balance,2)
  assert.equal(next.BTC.loans.indexFirst,FIRST)
  assert.equal(api.mock.callCount(),0)
})

test('押稳定币借 ETH 或 BTC，涨到阈值时按待归还的债务币计算',()=>{
  for(const coin of ['BTC','ETH']){
    const a={health:1.2,debt:200000,collateral:300000,parts:[only(300000),debt(200000,coin)]}
    const data=liquidation(a,prices)
    assert.equal(data.points.length,1)
    const point=data.points[0]
    assert.equal(point.coin,coin)
    assert.equal(point.side,1)
    assert.equal(point.price,prices[coin]*1.2)
    assert.equal(point.usd,120000)
  }
})

test('只有汇总结果和扫描进度离开采集器，循环借贷只在以太坊呈现',async t=>{
  const saved={whales:{at:now},loans:{at:now,reference:{},large:[],pools:[{protocol:'Aave v3'}]},points:[]}
  const previous={BTC:saved,ETH:saved,state:{
    leaders:{at:now,addresses:[account(7)]},index:{...cursor(),scanHour:Math.floor(now/H)},
    exchange:{at:now,BTC:[account(6)],ETH:[account(5)]},history:{BTC:[{at:now,balance:1}],ETH:[{at:now,balance:5}]}
  }}
  t.mock.method(globalThis,'fetch',async()=>{throw Error('不应请求')})
  const next=await collectChain({now,prices,previous})
  assert.doesNotMatch(JSON.stringify(next),/0x[a-f0-9]{40}/i)
  assert.equal(next.state.index.total,1)
  const data={at:now,index:{...cursor(),first:FIRST+1},reports:[
    {points:[],loopCount:3,loopUSD:5000,checked:3,total:3},{error:'失败',points:[],checked:0,total:4}
  ]}
  const btc=loanSummary(data,'BTC',prices),eth=loanSummary(data,'ETH',prices)
  assert.equal(btc.up,null)
  assert.equal(btc.down,null)
  assert.doesNotMatch(JSON.stringify(btc),/loop/)
  assert.equal(eth.loopCount,3)
  assert.equal(eth.loopUSD,5000)
})

test('内存全量重建从可读首块开始，单页失败不跨越断点',async()=>{
  const head=FIRST+25901
  const full=await rebuild(now,fallback(head,(a,b)=>[event(a,1),event(b,2)]),0)
  assert.equal(full.first,FIRST)
  assert.equal(full.last,head)
  assert.equal(full.since,startTime(FIRST))
  assert.equal(full.Aave.length,2)
  const broken=await rebuild(now,fallback(head,(a,b)=>{
    if(a<=head-10000&&b>=head-10000)throw Error('节点中断')
    return [event(b,b)]
  }),0)
  assert.equal(broken.first,head-9999)
  assert.equal(broken.last,head)
  assert.ok(broken.backfillFailed)
  assert.equal(broken.Aave.length,1)
})

test('Aave 半清和全清的价格分别对应健康度 1、0.95，两侧都验算',()=>{
  for(const [side,parts] of [[-1,[only(300000,'ETH'),debt(200000)]],[1,[only(300000),debt(200000,'ETH')]]]){
    const {points:[p]}=liquidation({health:1.2,debt:200000,collateral:300000,parts},prices)
    const hf=price=>1.2*(price/prices.ETH)**(-side)
    assert.ok(Math.abs(hf(p.price)-1)<1e-12)
    assert.ok(Math.abs(hf(p.fullPrice)-.95)<1e-12)
    assert.ok(side*(p.fullPrice-p.price)>0)
  }
})

test('Morpho 用最小单位和 1e36 的预言机精度，涨清、跌清和已清分开',()=>{
  const market={row:{borrow_assets:'150000000000',collateral_assets:'150000000000000000000'},
    oracle:2e27,lltv:.8,unit:1e-6,coin:'ETH',spot:2000,side:-1}
  const result=bluePoint(market)
  assert.equal(result.debtUSD,150000)
  assert.equal(result.collateralUSD,300000)
  assert.equal(result.price,1250)
  assert.equal(result.fullPrice,1250)
  assert.equal(result.side,-1)
  assert.ok(Math.abs(result.usd-150000/.94)<1e-6)
  const up=bluePoint({...market,side:1})
  assert.equal(up.price,3200)
  assert.equal(up.usd,240000)
  assert.equal(bluePoint({...market,oracle:0}),undefined)
  assert.deepEqual(bluePoint({...market,lltv:.49}),{activeUSD:150000})
})

test('两千万门槛按币、链、协议、方向及相邻价格单独合并，不泄露仓位',()=>{
  const p={coin:'ETH',price:1471,fullPrice:1397,side:-1,usd:6000000,collateralUSD:15000000,debtUSD:10000000}
  const report={protocol:'Aave v3',chain:'Ethereum',points:[p]}
  const extra=(values)=>({...p,...values})
  const summaries=largeLoans([report,{...report,points:[extra({price:1473,fullPrice:1399}),
    extra({price:1494}),extra({coin:'BTC'}),extra({side:1})]},
    {...report,chain:'Base'}, {...report,protocol:'Morpho'}],'ETH',now)
  assert.deepEqual(summaries,[{protocol:'Aave v3',chain:'Ethereum',low:1470,high:1480,price:1472,fullPrice:1398,
    debtUSD:20000000,collateralUSD:30000000,usd:12000000,side:-1,count:2,at:now}])
})

test('Read API 两链分页、同户去重，市场比价从链上读，接口不中转',async t=>{
  const word=n=>BigInt(n).toString(16).padStart(64,'0')
  function encoded(values) {
    const entries=values.map(v=>word(1)+word(64)+word(32)+
      (typeof v==='string'?Buffer.from(v).toString('hex').padEnd(64,'0'):word(v)))
    return '0x'+word(32)+word(values.length)+entries.map((_,i)=>word(values.length*32+i*128)).join('')+entries.join('')
  }
  const calls=[]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const u=new URL(url)
    if(u.host!=='api.morpho.org') {
      const {params:[{data}]}=JSON.parse(options.body)
      const out=data.includes('a035b1fe')?[2n*10n**27n]:['USDC',6,'WETH',18]
      return Response.json({result:encoded(out)})
    }
    calls.push(url)
    const chain_id=Number(u.searchParams.get('chain_id')??u.pathname.split('/')[4]?.split(':')[0])
    const market_id=raw(chain_id)
    if(u.pathname==='/v0/blue/markets')return Response.json({cursor:null,data:[
      {market_id,chain_id,loan_token:account(1),collateral_token:account(2),oracle_address:account(3),lltv_wad:'800000000000000000'}
    ]})
    if(u.pathname.startsWith('/v0/tokens/'))return Response.json({data:{timestamp:Math.floor(Date.now()/1000),price:'1'}})
    if(!u.pathname.endsWith('/borrow-positions'))throw Error('接口不符')
    const last=u.searchParams.has('cursor')
    return Response.json({cursor:last?null:'page2',last_indexed_block:FIRST+10,data:(last?[1,2]:[1]).map(i=>({
      borrower_address:account(i),market_id,chain_id,borrow_assets:i===1?'150000000000':'50000000000',collateral_assets:'150000000000000000000'
    }))})
  })
  const result=await morpho(prices)
  assert.deepEqual(result.map(r=>[r.chain,r.total,r.checked,r.count]),[['Ethereum',1,1,2],['Base',1,1,2]])
  assert.equal(calls.length,new Set(calls).size)
  assert.equal(calls.length,8)
  assert.ok(calls.every(u=>u.startsWith('https://api.morpho.org/v0/')))
  assert.doesNotMatch(JSON.stringify(result),/0x[a-f0-9]{40}/i)
})

test('跨两格的两千万借贷不能被边界切掉，也不重复算重叠区间',()=>{
  const points=[44020,43725,43225,43224,42724].map((price,i)=>({price,side:-1,coin:'BTC',fullPrice:price,
    debtUSD:i?10000000:500000,collateralUSD:18000000,usd:9000000}))
  const report={points,chain:'Base',protocol:'Morpho',at:now}
  const rows=largeLoans([report],'BTC',now)
  assert.deepEqual(rows.map(r=>[r.count,r.low,r.high,r.debtUSD]),[[2,43200,43800,20000000],[2,42700,43300,20000000]])
  assert.deepEqual(largeLoans([{...report,points:points.toReversed()}],'BTC',now),rows)
})

test('固定核对区间只统计圈内同链借款，小额一起计入，和大额清单独立',()=>{
  const row=(price,debtUSD)=>({price,side:-1,coin:'BTC',usd:debtUSD,collateralUSD:debtUSD*1.4,debtUSD})
  const source={protocol:'Morpho',chain:'Base',points:[row(43299,15000000),row(43300,50000),row(43800,3000000)]}
  const reports=[source,{...source,chain:'Ethereum'}]
  const summary=loanSummary({at:now,index:cursor(),reports},'BTC',prices)
  assert.equal(summary.reference.count,2)
  assert.equal(summary.reference.debtUSD,3100000)
  assert.equal(summary.large.length,0)
  assert.equal(summary.down,36100000)
})
