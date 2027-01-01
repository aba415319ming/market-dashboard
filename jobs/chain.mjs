import { setTimeout as delay } from 'node:timers/promises'
import { mapLimit, unzip, request, hyperInfo } from './markets.mjs'
import { FIRST, rebuild } from './chain-index.mjs'
import { ethTotal, lending, rpc } from './chain-evm.mjs'
import { morpho } from './chain-morpho.mjs'
import { okx, hyperliquid, blockstream, mempool } from '../site/venues.js'
import { H as HOUR, D as DAY, jst } from '../site/config.js'

const coins = ['BTC','ETH']
const inPeriod = (a,b,unit) => Math.floor(a/unit)===Math.floor(b/unit)
const sum = (rows,key) => rows.reduce((n,r)=>n+(r[key]??0),0)
function totals(points,partial=false) {
  const amount=side=>Math.round(sum(points.filter(p=>p.side===side),'usd'))||(partial?null:0)
  return {up:amount(1),down:amount(-1)}
}

// The only dollar amounts leaving this module are unlinked dollar totals by
// market, direction, source and 0.1% logarithmic price band.
export function bands(points) {
  const out = new Map()
  for (const {price,side,kind,usd} of points) {
    if (!(price>0 && usd>0 && Number.isFinite(usd+price))) continue
    const bucket = Math.floor(Math.log(price)*1000)
    const key = [kind,side,bucket].join('/')
    let group = out.get(key)
    if (!group) {
      group = {kind,side,logTotal:0,usd:0}
      out.set(key,group)
    }
    group.usd += usd
    group.logTotal += Math.log(price)*usd
  }
  return [...out.values()].map(({kind,side,logTotal,usd})=>({
    kind,side,price:Math.exp(logTotal/usd),usd:Math.round(usd)
  })).filter(p=>p.usd>0).sort((a,b)=>a.price-b.price)
}

// https://app.hyperliquid.xyz/leaderboard
async function leaders(now) {
  // Fetch negotiates gzip/br. Some CDN responses are uncompressed.
  const response = await request(hyperliquid().leaderboard,{signal:AbortSignal.timeout(60000)})
  const rows = (await response.json()).leaderboardRows
  const addresses = rows.filter(row=>/^0x[0-9a-f]{40}$/i.test(row.ethAddress) && Number(row.accountValue)>0)
    .sort((a,b)=>Number(b.accountValue)-Number(a.accountValue)).slice(0,500).map(row=>row.ethAddress.toLowerCase())
  if (addresses.length!==500) throw Error('排行榜不足 500')
  return {addresses,at:now,published:Date.parse(response.headers.get('last-modified'))||now}
}

export function whaleRisk(position, prices) {
  const coin = position.coin
  const price = Number(position.liquidationPx), qty = Number(position.szi)
  const entry = Number(position.entryPx), leverage = Number(position.leverage?.value)
  const spot = prices[coin]
  const side = qty>0 ? -1 : 1
  if (!coins.includes(coin) || !(entry>0 && leverage>0 && spot>0 && price>0 && Math.abs(qty)>0)) return
  if (side*(price-spot)<=0 || Math.abs(price/spot-1)>0.3000000001) return
  return {coin,kind:'whale',side,price,usd:Math.abs(qty)*price}
}

// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals
async function whaleSnapshot(list,prices) {
  const started = Date.now()
  const results = await mapLimit(list.addresses,6,async (user,i)=>{
    // 250 reads per minute over two minutes. Each state query costs two points.
    await delay(Math.max(0,started + 240*i - Date.now()))
    try {
      const {time,assetPositions} = await hyperInfo({type:'clearinghouseState',user},{signal:AbortSignal.timeout(5000)})
      if (!(Math.abs(Date.now()-time)<5*60000 && Array.isArray(assetPositions))) return
      return {at:time, points:assetPositions.map(row=>whaleRisk(row.position,prices)).filter(Boolean)}
    } catch { return }
  })
  const valid = results.filter(Boolean)
  if (!valid.length) return
  return {
    at:Math.min(...valid.map(x=>x.at)),total:list.addresses.length,checked:valid.length,
    listAt:list.published,source:'Hyperliquid 风险估计',points:valid.flatMap(x=>x.points)
  }
}

// Derive the address set only from the exchange's own public proof of reserves.
// No CSV, individual balance or exchange account is saved.
export function addressesByReserve(csv) {
  const candidates = {BTC:[],ETH:[]}
  for (const line of csv.split(/\r?\n/)) {
    const [coin,type,network,,address,amount] = line.split(',')
    if (!coins.includes(coin) || type!=='Non Staking' || network!==coin || !(Number(amount)>0)) continue
    if (coin==='BTC' ? !/^(bc1|[13])[a-zA-Z0-9]{24,85}$/.test(address) : !/^0x[0-9a-f]{40}$/i.test(address)) continue
    candidates[coin].push({address,value:Number(amount)})
  }
  return Object.fromEntries(coins.map(coin=>[coin,[...new Set(candidates[coin].sort((a,b)=>b.value-a.value).map(r=>r.address))].slice(0,20)]))
}

// https://github.com/okx/proof-of-reserves#reserves
async function exchangeList(now) {
  const source=okx()
  const page = await (await request(source.reserves)).text()
  for (const url of source.reserveLinks(page)) {
    const stamp = url.match(/_(\d{8})/)[1]
    try {
      const csv = unzip(await (await request(url,{signal:AbortSignal.timeout(45000)})).arrayBuffer(),160000000)
      const addresses = addressesByReserve(csv)
      if (coins.every(c=>addresses[c].length===20)) return {at:now,stamp,...addresses}
    } catch { /* the newest report can point to a missing ZIP */ }
  }
}

// https://github.com/Blockstream/esplora/blob/master/API.md#addresses
async function btcTotal(addresses) {
  const satoshis = await mapLimit(addresses,3,async address=>{
    for (const endpoint of [blockstream,mempool]) {
      try {
        const data = await (await request(endpoint(address),{signal:AbortSignal.timeout(6500)})).json()
        const n = data.chain_stats.funded_txo_sum-data.chain_stats.spent_txo_sum
        if (data.address===address && Number.isSafeInteger(n) && n>=0) return n
      } catch { /* next Esplora */ }
    }
    return null
  })
  if (satoshis.some(x=>x==null)) throw Error('地址余额不完整')
  return satoshis.reduce((a,b)=>a+b,0)/1e8
}

export function dailyFlow(history,at,balance) {
  const past = history.find(h=>inPeriod(h.at,at-DAY,HOUR))
  return past ? balance-past.balance : null
}

async function flows(previous,now) {
  const exchange = await exchangeList(now).catch(()=>null)
  if (!exchange) return {exchange:previous?.exchange,history:previous?.history}
  const out = {exchange,history:{}}
  for (const coin of coins) {
    if (!exchange?.[coin]?.length) continue
    // A change of constituents must not appear as a deposit or withdrawal.
    const same = exchange.stamp && previous?.exchange?.stamp===exchange.stamp
    const history = out.history[coin] = same ? (previous.history?.[coin]??[]).filter(h=>h.at>now-26*HOUR) : []
    try {
      const saved=history.find(h=>inPeriod(h.at,now,HOUR))
      const balance = saved?.balance ?? await (coin==='BTC'?btcTotal:ethTotal)(exchange[coin])
      const at=saved?.at??now,net24h=dailyFlow(history,at,balance)
      out[coin] = {at,source:'OKX 只算公开地址',report:exchange.stamp,count:exchange[coin].length,balance,net24h}
      out.history[coin] = [...history.filter(h=>!inPeriod(h.at,now,HOUR)),{at,balance}]
    } catch { out[coin] = null }
  }
  return out
}

// 先按协议、链和方向隔开。每次选总债务最大的区间，再分别处理两侧。
// 窗口依附实际触发价，避免同一堆被整百/整千边界截断。一笔只能进入一个公开合计。
const widthFor=coin=>coin==='BTC'?500:10
export function largeLoans(reports,coin,at) {
  const width=widthFor(coin),groups=new Map(),out=[]
  for(const {protocol,chain,points,at:time} of reports)for(const p of points){
    if(p.coin!==coin||!(p.debtUSD>0&&p.collateralUSD>0&&p.price>0))continue
    const key=[chain,protocol,p.side].join('/')
    if(!groups.has(key))groups.set(key,{protocol,chain,side:p.side,rows:[]})
    groups.get(key).rows.push({...p,at:p.at??time??at})
  }
  for(const {protocol,chain,side,rows} of groups.values()){
    rows.sort((a,b)=>side*(a.price-b.price))
    const pending=[[0,rows.length]]
    while(pending.length){
      const [start,end]=pending.pop()
      let from,to,debt=0,totalUSD=0
      for(let left=start,right=start;left<end;left++){
        while(right<end&&Math.abs(rows[right].price-rows[left].price)<=width)totalUSD+=rows[right++].debtUSD
        if(totalUSD>debt){from=left;to=right;debt=totalUSD}
        totalUSD-=rows[left].debtUSD
      }
      if(debt<20000000)continue
      if(start<from)pending.push([start,from])
      if(to<end)pending.push([to,end])
      const cluster=rows.slice(from,to)
      const count=cluster.length,unit=count>1?100000:1000000
      const total=key=>Math.round(sum(cluster,key)/unit)*unit
      const weighted=key=>{
        const precision=count>1?1:width
        return Math.round(cluster.reduce((n,p)=>n+p[key]*p.debtUSD,0)/debt/precision)*precision
      }
      const tick=coin==='BTC'?100:10
      const price=weighted('price')
      const low=count===1?price:Math.floor(Math.min(rows[from].price,rows[to-1].price)/tick)*tick
      const high=count===1?price:Math.ceil(Math.max(rows[from].price,rows[to-1].price)/tick)*tick
      out.push({protocol,chain,side,count,low,high,price,at:Math.min(...cluster.map(p=>p.at)),
        fullPrice:cluster.every(p=>p.fullPrice>0)?weighted('fullPrice'):null,
        debtUSD:total('debtUSD'),collateralUSD:total('collateralUSD'),usd:total('usd')})
    }
  }
  return out.sort((a,b)=>b.price-a.price)
}

// 固定核对区间只显示匿名合计，不参与分组、方向或定价。
function referenceBand(reports,coin,at) {
  const [protocol,chain,low,high]=coin==='BTC'?['Morpho','Base',43300,43800]:['Aave v3','Ethereum',1460,1480]
  const source=reports.find(p=>p.protocol===protocol&&p.chain===chain&&!p.error)
  const base={protocol,chain,low,high,at:source?.at??(source?at:null)}
  if(!source)return base
  const rows=source.points.filter(p=>p.coin===coin&&p.side===-1&&p.price>=low&&p.price<=high)
  const count=rows.length
  if(count<2)return {...base,insufficient:true}
  const rounded=key=>Math.round(sum(rows,key)/100000)*100000
  return {...base,count,debtUSD:rounded('debtUSD'),collateralUSD:rounded('collateralUSD')}
}

export function loanSummary(loan,coin,prices) {
  if (!loan?.reports.some(r=>!r.error)) return
  const incomplete=loan.index?.first!==FIRST||loan.index?.forwardFailed||!(prices?.[coin]>0)
  const pools = loan.reports.map(({points,loopUSD,loopCount,...rest})=>({
    ...rest,at:rest.error?null:rest.at??loan.at,...(coin==='ETH'&&loopCount!=null&&{loopUSD,loopCount}),...(!rest.error &&
      totals(points.filter(p=>p.coin===coin),rest.checked<rest.total||(rest.protocol!=='Morpho'&&incomplete)))
  }))
  const points = loan.reports.flatMap(p=>p.points).filter(p=>p.coin===coin)
  const coverage = !loan.index?.since ? '借贷名单未取到' : loan.index.first===FIRST ? '名单已补到 2026-03-01 09:00' :
    '缺 2026-03-01 09:00 至 '+jst(loan.index.since)+' 之间借的人'
  const partial=incomplete||pools.some(p=>p.error||p.checked<p.total)
  const amounts=totals(points,partial)
  const loop=pools.filter(p=>p.loopCount!=null)
  return {
    at:Math.min(...pools.map(x=>x.at).filter(Boolean)),valuedAt:loan.at,block:loan.block,
    source:pools.filter(x=>!x.error).map(x=>x.name).join('、'),coverage,since:loan.index?.since,pools,partial,
    count:sum(pools,'count'),checked:sum(pools.filter(p=>p.protocol!=='Morpho'),'checked'),
    total:sum(pools.filter(p=>p.protocol!=='Morpho'),'total'),
    activeUSD:sum(pools,'activeUSD'),...(coin==='ETH'&&loop.length>0&&{loopUSD:sum(loop,'loopUSD'),loopCount:sum(loop,'loopCount')}),
    ...amounts,reference:referenceBand(loan.reports,coin,loan.at),large:largeLoans(loan.reports,coin,loan.at),points
  }
}

function publicPart(report) {
  if (!report) return null
  const {points,...summary} = report
  return summary
}

export async function collectChain({now,prices,previous}) {
  const state = previous?.state ?? {}
  const due = key=>!coins.every(c=>{
    const data=previous?.[c]?.[key]
    return inPeriod(data?.valuedAt??data?.at,now,4*HOUR)&&now-data.at<4*HOUR
  })
  const freshWhales = due('whales')
  const old=state.index
  const freshLoans = due('loans') || coins.some(c=>!previous?.[c]?.loans?.reference) || old?.first!==FIRST ||
    old.backfillFailed || old.forwardFailed || !previous.ETH.loans.pools?.some(p=>p.protocol==='Aave v3'&&!p.error)
  const freshFlow = !coins.every(c=>inPeriod(previous?.[c]?.flows?.at,now,HOUR))
  const directory = freshWhales ? leaders(now).catch(()=>null) : Promise.resolve(null)
  const scan = freshLoans ? rebuild(now,rpc).catch(()=>null) : Promise.resolve(old)
  const [index,flow,core,whale,blue] = await Promise.all([
    scan, freshFlow ? flows(state,now) : {exchange:state.exchange,history:state.history,
      BTC:previous.BTC.flows,ETH:previous.ETH.flows},
    freshLoans ? scan.then(index=>lending(index,prices)).catch(()=>null) : null,
    directory.then(list => freshWhales && list ? whaleSnapshot(list,prices) : null),
    freshLoans ? morpho(prices) : []
  ])
  const loan=core||blue.some(r=>!r.error) ? {
    ...core,index:core?.index??index,at:core?.at??now,
    reports:[...(core?.reports??[{name:'Aave v3、Spark',error:'没取到',points:[]}]),...blue]
  }:null
  const {first,last,since,scanHour,backfillFailed,forwardFailed}=index??{...old,backfillFailed:true,forwardFailed:true}
  const total=index?.Aave ? index.Aave.length+index.Spark.length : old?.total
  // No wallet, ranking or reserve list leaves the process. Preserve only aggregate cursors.
  const result = {state:{
    index:{first,last,since,scanHour,total,backfillFailed,forwardFailed},
    exchange:{stamp:flow.exchange?.stamp},history:flow.history
  }}
  for (const coin of coins) {
    const cached = previous?.[coin]
    const points = []
    let whales = null, loans = null
    if (whale) {
      const rows = whale.points.filter(p=>p.coin===coin)
      whales = {...publicPart(whale),count:rows.length,...totals(rows,whale.checked<whale.total)}
      points.push(...bands(rows))
    } else if (!freshWhales) {
      whales = cached.whales
      points.push(...cached.points.filter(p=>p.kind==='whale'))
    }
    if (freshLoans) {
      const summary = loanSummary(loan,coin,prices)
      loans = publicPart(summary)
      points.push(...bands(summary?.points??[]))
    } else {
      loans = cached.loans
      points.push(...cached.points.filter(p=>p.kind==='loan'))
    }
    // Never advertise the previous scan as coverage for a missing index.
    if(loans && index) loans={
      ...loans,indexFirst:index.first,indexLast:index.last,indexSince:index.since,
      indexTotal:total,
      backfillFailed:index.backfillFailed,forwardFailed:index.forwardFailed
    }
    result[coin] = {points,whales,loans,flows:flow[coin]??null}
  }
  return result
}
