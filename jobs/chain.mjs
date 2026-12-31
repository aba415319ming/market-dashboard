import { setTimeout as delay } from 'node:timers/promises'
import { mapLimit, unzip, request, hyperInfo } from './markets.mjs'
import { borrowers } from './chain-index.mjs'
import { ethTotal, lending, rpc } from './chain-evm.mjs'
import { okx, hyperliquid, blockstream, mempool } from '../site/venues.js'
import { H as HOUR, D as DAY, jst } from '../site/config.js'

const coins = ['BTC','ETH']
const inPeriod = (a,b,unit) => Math.floor(a/unit)===Math.floor(b/unit)
const sum = (rows,key) => rows.reduce((n,r)=>n+(r[key]??0),0)
const totals = points => ({
  up:Math.round(sum(points.filter(p=>p.side===1),'usd')),
  down:Math.round(sum(points.filter(p=>p.side===-1),'usd'))
})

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
async function leaders(previous, now) {
  if (inPeriod(previous?.at,now,DAY)) return previous
  // Fetch negotiates gzip/br. Some CDN responses are uncompressed.
  const response = await request(hyperliquid().leaderboard,{signal:AbortSignal.timeout(60000)})
  const rows = (await response.json()).leaderboardRows
  const addresses = rows.filter(row=>/^0x[0-9a-f]{40}$/i.test(row.ethAddress) && Number(row.accountValue)>0)
    .sort((a,b)=>Number(b.accountValue)-Number(a.accountValue)).slice(0,500).map(row=>row.ethAddress.toLowerCase())
  if (addresses.length!==500) throw Error('排行榜不足 500')
  const all = [...new Set([...(previous?.all??[]),...addresses])]
  return {addresses,all,at:now,published:Date.parse(response.headers.get('last-modified'))||now}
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
async function exchangeList(previous, now) {
  if (inPeriod(previous?.at,now,DAY)) return previous
  const source=okx()
  const page = await (await request(source.reserves)).text()
  for (const url of source.reserveLinks(page)) {
    const stamp = url.match(/_(\d{8})/)[1]
    if (previous?.stamp===stamp) return {...previous,at:now}
    try {
      const csv = unzip(await (await request(url,{signal:AbortSignal.timeout(45000)})).arrayBuffer(),160000000)
      const addresses = addressesByReserve(csv)
      if (coins.every(c=>addresses[c].length===20)) return {at:now,stamp,...addresses}
    } catch { /* the newest report can point to a missing ZIP */ }
  }
  return previous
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
  const exchange = await exchangeList(previous?.exchange,now).catch(()=>previous?.exchange)
  const out = {exchange,history:{}}
  for (const coin of coins) {
    if (!exchange?.[coin]?.length) continue
    // A change of constituents must not appear as a deposit or withdrawal.
    const same = previous?.exchange?.[coin]?.join()===exchange[coin].join()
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

function loanSummary(loan,coin) {
  if (!loan?.reports.some(r=>!r.error)) return
  const pools = loan.reports.map(({points,...rest})=>({
    ...rest,...(!rest.error && totals(points.filter(p=>p.coin===coin)))
  }))
  const points = loan.reports.flatMap(p=>p.points).filter(p=>p.coin===coin)
  const coverage = '只含 '+jst(loan.index.since)+'（日本）以后借的'
  return {
    at:loan.at,block:loan.block,source:'Aave v3、Spark',coverage,since:loan.index.since,pools,
    count:sum(pools,'count'),checked:sum(pools,'checked'),total:sum(pools,'total'),
    activeUSD:sum(pools,'activeUSD'),loopUSD:sum(pools,'loopUSD'),loopCount:sum(pools,'loopCount'),
    ...totals(points),points
  }
}

function publicPart(report) {
  if (!report) return null
  const {points,...summary} = report
  return summary
}

export async function collectChain({now,prices,previous}) {
  const state = previous?.state ?? {}
  const due = key=>!coins.every(c=>inPeriod(previous?.[c]?.[key]?.at,now,4*HOUR))
  const freshWhales = due('whales')
  const freshLoans = due('loans') || coins.some(c=>!Number.isInteger(previous?.[c]?.loans?.loopCount))
  const directory = leaders(state.leaders,now).catch(()=>null)
  // The list advances every hour, independently of the four-hour valuation.
  const scan = borrowers(state.index,now,rpc).catch(()=>state.index)
  const [index,list,flow,loan,whale] = await Promise.all([
    scan, directory, flows(state,now),
    freshLoans ? scan.then(index=>lending(index,prices)).catch(()=>null) : null,
    directory.then(list => freshWhales && list ? whaleSnapshot(list,prices) : null)
  ])
  const result = {state:{
    index,leaders:list??state.leaders,
    exchange:flow.exchange,history:flow.history
  }}
  for (const coin of coins) {
    const cached = previous?.[coin]
    const points = []
    let whales = null, loans = null
    if (whale) {
      const rows = whale.points.filter(p=>p.coin===coin)
      whales = {...publicPart(whale),count:rows.length,...totals(rows)}
      points.push(...bands(rows))
    } else if (!freshWhales) {
      whales = cached.whales
      points.push(...cached.points.filter(p=>p.kind==='whale'))
    }
    if (freshLoans) {
      const summary = loanSummary(loan,coin)
      loans = publicPart(summary)
      points.push(...bands(summary?.points??[]))
    } else {
      loans = cached.loans
      points.push(...cached.points.filter(p=>p.kind==='loan'))
    }
    // Changing the list's start must not misdate a cached four-hour calculation.
    if(loans && index) loans={
      ...loans,indexFirst:index.first,indexLast:index.last,indexSince:index.since,
      indexTotal:index.Aave.length+index.Spark.length,
      backfillFailed:index.backfillFailed,forwardFailed:index.forwardFailed
    }
    result[coin] = {points,whales,loans,flows:flow[coin]??null}
  }
  return result
}
