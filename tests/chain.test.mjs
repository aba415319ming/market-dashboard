import test from 'node:test'
import assert from 'node:assert/strict'
import {FIRST,borrowers,pools,recordBorrow,rebuild} from '../jobs/chain-index.mjs'
import {liquidation,thresholds,rpc} from '../jobs/chain-evm.mjs'
import {whaleRisk,bands,addressesByReserve,dailyFlow,collectChain,loanSummary} from '../jobs/chain.mjs'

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
const cursor=()=>({first:FIRST+2001,last:FIRST+6000,since:1772347283000,Aave:[account(8)],Spark:[]})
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

test('名单按小时推进两个含端点的游标，不重复取、不跨过 3 月 1 日',async t=>{
  const api=t.mock.method(globalThis,'fetch',async ()=>new Response('',{status:529}))
  const reads=[]
  const old=cursor(), head=old.last+2132
  const node=fallback(head,(a,b)=>{reads.push([a,b]);return [event(a,11)]})
  const next=await borrowers(old,now,node)
  assert.deepEqual(next.Aave,[account(8),account(11)])
  assert.equal(next.first,FIRST+1)
  assert.equal(next.last,head)
  assert.equal(next.since,startTime(FIRST+1))
  assert.deepEqual(reads.sort((a,b)=>a[0]-b[0]),[
    [FIRST+1,FIRST+2000],[old.last+1,old.last+2000],[old.last+2001,head]
  ])
  const calls=api.mock.callCount()
  assert.strictEqual(await borrowers(next,now+1,node),next)
  assert.equal(api.mock.callCount(),calls)
  const final=await borrowers(next,now+H,node)
  assert.equal(final.first,FIRST)
  assert.equal(final.since,1772323211000)
  assert.deepEqual(reads.at(-1),[FIRST,FIRST])
  await borrowers(final,now+2*H,node)
  assert.equal(reads.length,4)
  await assert.rejects(()=>borrowers({...old,first:FIRST-1},now,node))
  await assert.rejects(()=>rpc('eth_getBlockByNumber',[hex(FIRST-1),false]))
  await assert.rejects(()=>rpc('eth_getLogs',[{fromBlock:hex(FIRST-1),toBlock:hex(FIRST)}]))
  assert.equal(api.mock.callCount(),calls+1)
})

test('历史扫描中断不混入未连续部分，新区块仍推进，重试从原游标接上',async t=>{
  const old=cursor(),head=old.last+1
  const starts=[]
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {fromBlock}=JSON.parse(opts.body)
    if(fromBlock!==FIRST+1)return new Response('',{status:529})
    starts.push(fromBlock)
    return Response.json({header:{number:fromBlock,timestamp:startTime(fromBlock)/1000},logs:[event(fromBlock,5)]})
  })
  const partial=await borrowers(old,now,fallback(head,a=>{
    if(a<old.first)throw Error('回溯断开')
    return [event(a,12)]
  }))
  assert.equal(partial.first,old.first)
  assert.equal(partial.last,head)
  assert.equal(partial.backfillFailed,true)
  assert.deepEqual(partial.Aave,[account(8),account(12)])
  const resumed=await borrowers(partial,now+H,fallback(head+1,(a,b)=>{
    if(a>head)throw Error('新块断开')
    return [event(b,15)]
  }))
  assert.equal(resumed.first,FIRST+1)
  assert.equal(resumed.last,head)
  assert.equal(resumed.forwardFailed,true)
  assert.deepEqual(resumed.Aave,[account(8),account(12),account(5),account(15)])
  assert.deepEqual(starts,[FIRST+1,FIRST+1])
  const done=await borrowers(resumed,now+2*H,fallback(head+1,()=>[]))
  assert.equal(done.first,FIRST)
  assert.equal(done.last,head+1)
  assert.ok(!done.forwardFailed&&!done.backfillFailed)
})

test('dRPC 允许 100 块，101 块跳过。大范围请求失败时紧贴历史游标回退 100 块',async t=>{
  const called=[], old=cursor()
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const host=new URL(url).hostname
    const {method,params}=JSON.parse(opts.body)
    if(!method)return new Response('',{status:529})
    if(method==='eth_getBlockByNumber'){
      const n=params[0]==='finalized'?old.last:Number(params[0])
      return Response.json({result:{number:hex(n),timestamp:hex(startTime(n)/1000)}})
    }
    const a=Number(params[0].fromBlock),b=Number(params[0].toBlock)
    called.push([host,a,b])
    if(host!=='eth.drpc.org')return new Response('',{status:403})
    return Response.json({result:[event(b,13)]})
  })
  await assert.rejects(()=>rpc('eth_getLogs',[{fromBlock:hex(FIRST),toBlock:hex(FIRST+100)}]))
  assert.ok(!called.some(([host])=>host==='eth.drpc.org'))
  const index=await borrowers(old,now,rpc)
  assert.deepEqual(called.at(-1),['eth.drpc.org',old.first-100,old.first-1])
  assert.equal(index.first,old.first-100)
  assert.deepEqual(index.Aave,[account(8),account(13)])
})

test('按小时扩充名单不重跑四小时估值，覆盖日期单独标注',async t=>{
  const index=cursor()
  const saved={whales:{at:now-H},loans:{at:now-H,since:index.since,loopCount:4},points:[]}
  const previous={state:{index,exchange:{at:now},leaders:{at:now}},BTC:saved,ETH:saved}
  const methods=[]
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const q=JSON.parse(opts.body)
    methods.push(q.method??q.type)
    if(q.method==='eth_getBlockByNumber')return Response.json({result:{number:hex(index.last)}})
    const header=n=>({header:{number:n,timestamp:startTime(n)/1000}})
    return new Response([header(q.fromBlock),header(q.toBlock)].map(v=>JSON.stringify(v)).join('\n'))
  })
  const updated=await collectChain({now,prices,previous})
  assert.equal(updated.BTC.loans.at,now-H)
  assert.equal(updated.BTC.loans.since,index.since)
  assert.equal(updated.BTC.loans.indexSince,startTime(FIRST+1))
  assert.equal(updated.BTC.loans.loopCount,undefined)
  assert.equal(updated.ETH.loans.loopCount,4)
  assert.equal(updated.state.index.first,FIRST+1)
  assert.deepEqual(methods.sort(),['eth_getBlockByNumber','evm'])
  assert.ok(!Object.hasOwn(saved.loans,'indexSince'))
})

test('名单查询全断时，仍用已知名单做当期复查',async t=>{
  const index={...cursor(),Aave:[]}
  const saved={whales:{at:now},loans:{at:now-4*H},points:[]}
  const previous={state:{index,exchange:{at:now},leaders:{at:now}},BTC:saved,ETH:saved}
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const q=JSON.parse(options.body)
    if(q.params?.[0]==='latest')return Response.json({result:{number:hex(index.last+100),timestamp:hex(now/1000)}})
    throw Error('名单断源')
  })
  const updated=await collectChain({now,prices,previous})
  assert.equal(updated.BTC.loans.at,now)
  assert.equal(updated.ETH.loans.loopCount,0)
  assert.equal(updated.BTC.loans.indexFirst,index.first)
  assert.equal(updated.ETH.loans.indexLast,index.last)
  assert.ok(updated.BTC.loans.backfillFailed&&updated.BTC.loans.forwardFailed)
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
  const previous={BTC:stale,ETH:stale}
  const current=await collectChain({now,prices,previous})
  assert.deepEqual(current.BTC,{points:[],whales:null,loans:null,flows:null})
  const recent=await collectChain({now:expired.at,prices,previous})
  assert.deepEqual(recent.BTC.points,stale.points)
  assert.equal(recent.BTC.loans.at,expired.at)
})

test('同一小时重跑，名单、余额、大户和贷款复用各自时间',async t=>{
  const api=t.mock.method(globalThis,'fetch',async()=>{throw Error('不应请求')})
  const at=now-100
  const saved={whales:{at},loans:{at,loopCount:0},points:[]}
  const previous={BTC:saved,ETH:saved,state:{
    leaders:{at},index:{...cursor(),scanHour:Math.floor(now/H)},
    exchange:{at,BTC:[account(11)],ETH:[account(12)]},
    history:{BTC:[{at,balance:1}],ETH:[{at,balance:2}]}
  }}
  const next=await collectChain({now,prices,previous})
  assert.equal(next.BTC.flows.at,at)
  assert.equal(next.ETH.flows.balance,2)
  assert.equal(api.mock.callCount(),0)
})

test('旧版首次升级缺少循环贷户数，立即复查一次，零户也视为已查',async t=>{
  const at=now-60000
  const saved={whales:{at},loans:{at,loopUSD:0},points:[]}
  const index={...cursor(),scanHour:Math.floor(now/H),Aave:[]}
  const previous={BTC:saved,ETH:saved,state:{index,leaders:{at},exchange:{at}}}
  const api=t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(JSON.parse(opts.body).params?.[0]!=='latest')throw Error('仅最新块可用')
    return Response.json({result:{number:hex(index.last+100),timestamp:hex(now/1000)}})
  })
  const next=await collectChain({now,prices,previous})
  assert.equal(next.BTC.loans.loopCount,undefined)
  assert.equal(next.ETH.loans.loopCount,0)
  assert.equal(next.ETH.loans.at,now)
  const headCalls=api.mock.calls.filter(c=>JSON.parse(c.arguments[1].body??'{}').params?.[0]==='latest')
  assert.equal(headCalls.length,1)
  await collectChain({now:now+60000,prices,previous:next})
  assert.equal(api.mock.calls.filter(c=>JSON.parse(c.arguments[1].body??'{}').params?.[0]==='latest').length,1)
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
  const saved={whales:{at:now},loans:{at:now,loopCount:4},points:[]}
  const previous={BTC:saved,ETH:saved,state:{
    leaders:{at:now,addresses:[account(7)]},index:{...cursor(),scanHour:Math.floor(now/H)},
    exchange:{at:now,BTC:[account(6)],ETH:[account(5)]},history:{BTC:[{at:now,balance:1}],ETH:[{at:now,balance:5}]}
  }}
  t.mock.method(globalThis,'fetch',async()=>{throw Error('不应请求')})
  const next=await collectChain({now,prices,previous})
  assert.doesNotMatch(JSON.stringify(next),/0x[a-f0-9]{40}/i)
  assert.equal(next.state.index.total,1)
  const data={at:now,index:cursor(),reports:[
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
  const head=FIRST+5901
  const full=await rebuild(null,now,fallback(head,(a,b)=>[event(a,1),event(b,2)]),0)
  assert.equal(full.first,FIRST)
  assert.equal(full.last,head)
  assert.equal(full.since,startTime(FIRST))
  assert.equal(full.Aave.length,2)
  const broken=await rebuild(null,now,fallback(head,(a,b)=>{
    if(a<=head-2000&&b>=head-2000)throw Error('节点中断')
    return [event(b,b)]
  }),0)
  assert.equal(broken.first,head-1999)
  assert.equal(broken.last,head)
  assert.ok(broken.backfillFailed)
  assert.equal(broken.Aave.length,1)
})
