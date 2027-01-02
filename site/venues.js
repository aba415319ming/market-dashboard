// 网页、定时任务和连接检查共用同一套官方接口地址。区间均为 UTC 毫秒，右端不含。
import {coins, H, M, D, span} from './config.js'
const day=t=>new Date(t).toISOString().slice(0,10)
export const firstLive=Date.UTC(2026,2,1)
const blocked=[['2022-08-25','2023-01-06'],['2025-06-28','2026-03-01']].map(pair=>pair.map(Date.parse))
export function permitted(start,end) {
  if (!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=end||
      blocked.some(([from,to])=>start<to && end>from)) throw new RangeError('拒绝请求受限日期')
}

// https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data
export function binance(symbol) {
  const host='https://fapi.binance.com', pair=symbol+'USDT', param='?symbol='+pair
  const socket='wss://fstream.binance.com/market/'
  return {
    ticker:host+'/fapi/v2/ticker/price'+param,
    oi:host+'/fapi/v1/openInterest'+param,
    depth:host+'/fapi/v1/depth'+param+'&limit=1000',
    interest(start,end) {
      permitted(start,end)
      const limit=(end-start)/H
      if(start%H||!Number.isInteger(limit)||limit>500)throw RangeError('持仓分页须为 1 至 500 个整点')
      return host+'/futures/data/openInterestHist'+param+'&period=1h&startTime='+start+'&endTime='+(end-H)+'&limit='+limit
    },
    accounts:host+'/futures/data/globalLongShortAccountRatio'+param+'&period=1h&limit=1',
    funding:host+'/fapi/v1/fundingRate'+param+'&limit=1',
    fundingRange(start,end,mark=false) {
      permitted(start,end)
      const path=mark?'markPriceKlines':'fundingRate'
      return host+'/fapi/v1/'+path+param+'&startTime='+start+'&endTime='+(end-1)+'&limit=1000'+(mark?'&interval=8h':'')
    },
    klines(interval,start,end,mark=false) {
      permitted(start,end)
      const limit=Math.ceil((end-start)/span[interval])
      if (!Number.isSafeInteger(limit)||limit>1000) throw RangeError('K 线分页范围不正确')
      return host+'/fapi/v1/'+(mark?'markPriceKlines':'klines')+param+'&interval='+interval+'&limit='+limit+'&startTime='+start+'&endTime='+(end-1)
    },
    // https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/ws-streams/market
    trade:socket+'ws/'+pair.toLowerCase()+'@aggTrade',
    streams(symbols) {
      const keys=symbols.flatMap(s=>['@aggTrade','@kline_1m'].map(k=>s.toLowerCase()+'usdt'+k))
      return socket+'stream?streams='+keys.join('/')
    },
    // https://github.com/binance/binance-public-data
    archive(stamp,interval) {
      const monthly=stamp.length===7, start=Date.parse(stamp)
      permitted(start,monthly?Date.UTC(new Date(start).getUTCFullYear(),new Date(start).getUTCMonth()+1,1):start+D)
      const folder=interval==='metrics'?'metrics/'+pair:'klines/'+pair+'/'+interval
      return 'https://data.binance.vision/data/futures/um/'+(monthly?'monthly/':'daily/')+folder+'/'+pair+'-'+interval+'-'+stamp+'.zip'
    }
  }
}

// https://www.okx.com/docs-v5/en/
export function okx(symbol) {
  const base='https://www.okx.com/api/v5/', family=symbol+'-USDT', id=family+'-SWAP'
  return {
    id,
    ticker:base+'market/ticker?instId='+id,
    depth:base+'market/books?instId='+id+'&sz=400',
    candles:(bar,n,after,mark=false)=>base+'market/history-'+(mark?'mark-price-':'')+'candles?instId='+id+'&bar='+bar+'&limit='+n+'&after='+after,
    // https://www.okx.com/docs-v5/en/#trading-statistics-rest-api-get-contract-open-interest-history
    interest(end,limit=100) {
      permitted(end-limit*H,end)
      if(end%H||!Number.isSafeInteger(limit)||limit>100)throw RangeError('OKX 持仓分页错误')
      return base+'rubik/stat/contracts/open-interest-history?instId='+id+'&period=1H&limit='+limit+'&end='+(end-1)
    },
    accounts:end=>base+'rubik/stat/contracts/long-short-account-ratio-contract?instId='+id+'&period=1H&limit=100&end='+end,
    funding:base+'public/funding-rate?instId='+id,
    contract:base+'public/instruments?instType=SWAP&instId='+id,
    liquidations:after=>base+'public/liquidation-orders?instType=SWAP&instFamily='+family+'&state=filled&limit=100&after='+after,
    reserves:'https://www.okx.com/proof-of-reserves/download',
    reserveLinks:page=>[...new Set(page.match(/https:\/\/static\.okx\.com\/cdn\/okx\/por\/chain\/por_csv_\d{10}_V\d+\.zip/g))]
      .filter(url=>url.match(/_(\d{8})/)[1]>='20260301').sort().reverse()
  }
}

// https://www.gate.com/docs/developers/apiv4/en/futures/
export function gate(symbol) {
  const base='https://api.gateio.ws/api/v4/futures/usdt/', contract=symbol+'_USDT'
  return {
    contract:base+'contracts/'+contract,
    depth:tick=>base+'order_book?contract='+contract+'&interval='+tick+'&limit=300',
    candles:base+'candlesticks?contract='+contract+'&interval=1h',
    marks:interval=>base+'candlesticks?contract=mark_'+contract+'&interval='+interval,
    // https://www.gate.com/docs/developers/apiv4/en/futures/#futures-statistics
    stats(start,end) {
      permitted(start,end)
      const count=(end-start)/H
      if(start%H||!Number.isSafeInteger(count)||count>1000) throw RangeError('Gate 持仓分页错误')
      return base+'contract_stats?contract='+contract+'&interval=1h&from='+start/1000+'&limit='+count
    },
    accounts:base+'contract_stats?contract='+contract+'&interval=1h&limit=720',
    liquidations:(start,offset)=>base+'liq_orders?contract='+contract+'&from='+start/1000+'&to='+((start+H)/1000-1)+'&limit=1000&offset='+offset
  }
}

// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals
export function hyperliquid() {
  return {info:'https://api.hyperliquid.xyz/info',leaderboard:'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard'}
}

// https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-ticker
export function coinbase(){return 'https://api.exchange.coinbase.com/products/USDT-USD/ticker'}
// https://docs.kraken.com/api-reference/market-data/get-ticker-information
export function kraken(){return 'https://api.kraken.com/0/public/Ticker?pair=USDTUSD'}
// https://ethereum.publicnode.com/
export function publicNode(){return 'https://ethereum-rpc.publicnode.com'}
// https://drpc.org/chainlist/ethereum-mainnet-rpc
export function dRPC(){return 'https://eth.drpc.org'}
// https://docs.flashbots.net/flashbots-protect/quick-start
export function flashbots(){return 'https://rpc.flashbots.net'}
// https://github.com/Blockstream/esplora/blob/master/API.md
export function blockstream(address){return 'https://blockstream.info/api/address/'+encodeURIComponent(address)}
// https://mempool.space/docs/api/rest
export function mempool(address){return 'https://mempool.space/api/address/'+encodeURIComponent(address)}

// https://kb.talostrading.com/coinmetrics
export function coinMetrics(now) {
  const names=Object.keys(coins).join(',').toLowerCase()
  const start=Math.max(firstLive,now-10*D)
  permitted(start,now+1)
  return 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets='+names+
    '&metrics=CapMVRVCur&start_time='+day(start)+'&end_time='+day(now)+'&page_size=100'
}

// SODA 3 要求身份验证。使用 CFTC 仍开放的免密 SODA 2.1 数据集。
// https://dev.socrata.com/foundry/publicreporting.cftc.gov/gpe5-46if
export function cftc(now) {
  const codes={BTC:'133741',ETH:'146021'}
  const begin=Math.max(firstLive,now-35*D)
  permitted(begin,now+1)
  const query=new URLSearchParams({
    $where:"report_date_as_yyyy_mm_dd >= '"+day(begin)+"' and cftc_contract_market_code in ('"+Object.values(codes).join("','")+"')",
    $select:'cftc_contract_market_code,report_date_as_yyyy_mm_dd,open_interest_all,lev_money_positions_long,lev_money_positions_short',
    $order:'report_date_as_yyyy_mm_dd DESC',$limit:'20'
  })
  return {url:'https://publicreporting.cftc.gov/resource/gpe5-46if.json?'+query,codes}
}

// https://alternative.me/crypto/fear-and-greed-index/#api
export function alternative(){return 'https://api.alternative.me/fng/?limit=1'}
// https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm
export function fed(){return 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm'}
// https://www.bls.gov/schedule/news_release/
export function bls(){return 'https://www.bls.gov/schedule/news_release/bls.ics'}
// https://www.newyorkfed.org/research/calendars/nationalecon_cal.html
export function nyFed(stamp) {
  const d=new Date(stamp+'-01')
  const mon=d.toLocaleString('en-US',{timeZone:'UTC',month:'short'}).toLowerCase()
  return 'https://www.newyorkfed.org/research/calendars/i-'+mon+stamp.slice(2,4)+'.html'
}
// https://www.census.gov/economic-indicators/
export function census(year){return 'https://www.census.gov/economic-indicators/econcards/assets/pdf/censusreleaseglance_'+year+'.pdf'}
// https://docs.deribit.com/api-reference/market-data/public-get_expirations
export function deribit(symbol) {return 'https://www.deribit.com/api/v2/public/get_expirations?currency='+symbol+'&kind=option'}

// 只合并同时在途的同一 GET。不按时间复用旧报价，不缓存个人地址的响应。
export async function request(url,opts={}) {
  const response=await fetch(url,{signal:AbortSignal.timeout(12500),cache:'no-store',...opts})
  if (!response.ok) {
    await response.body?.cancel()
    throw Error('HTTP '+response.status)
  }
  return response
}
const pending=new Map()
export function json(url,opts={}) {
  const get=()=>request(url,opts).then(r=>r.json())
  if (opts.method && opts.method!=='GET')return get()
  if (!pending.has(url)) pending.set(url,get().finally(()=>pending.delete(url)))
  return pending.get(url)
}

export function bar(row,source) {
  if (!Array.isArray(row)||row[7]==null||row[7]==='')return
  const [t,o,h,l,c]=row.slice(0,5).map(Number)
  const v=Number(row[7])
  if (Number.isSafeInteger(t) && l>0 && h>=Math.max(o,c) && l<=Math.min(o,c) && v>=0 && Number.isFinite(v+h))
    return {t,o,h,l,c,v,source}
}

export async function binanceBars(symbol,interval,start,end,ms=12500) {
  if (start===end)return []
  permitted(start,end)
  const step=span[interval], rows=new Map(), api=binance(symbol)
  for(let t=start; t<end; t+=1000*step) {
    const to=Math.min(end,t+1000*step)
    const page=await json(api.klines(interval,t,to),{signal:AbortSignal.timeout(ms)})
    for (const item of page) {
      const b=bar(item,'币安合约')
      if (b && b.t>=t && b.t<to && b.t%step===0)rows.set(b.t,b)
    }
  }
  return [...rows.values()].sort((a,b)=>a.t-b.t)
}

export async function binancePrice(symbol) {
  const x=await json(binance(symbol).ticker,{signal:AbortSignal.timeout(3500)})
  if (x.symbol!==symbol+'USDT'||!(+x.price>0)||!(+x.time>0))throw Error('币安没有新成交')
  return {price:+x.price,time:+x.time,source:'币安合约'}
}

export async function comparePrice(symbol) {
  const x=await json(okx(symbol).ticker,{signal:AbortSignal.timeout(3000)})
  const row=x.data?.[0]
  if (x.code!=='0'||!(+row?.last>0)||!(+row.ts>0))throw Error('合约价差没取到')
  return {price:+row.last,time:+row.ts}
}

export async function usdt() {
  try {
    const {price,time}=await json(coinbase(),{signal:AbortSignal.timeout(4500)})
    if (+price>0 && Math.abs(Date.now()-Date.parse(time))<5*M)
      return {price:+price,time:Date.parse(time),source:'Coinbase'}
  } catch {}
  const j=await json(kraken(),{signal:AbortSignal.timeout(4500)})
  const price=+Object.values(j.result)[0]?.c?.[0]
  if (price>0)return {price,time:Date.now(),source:'Kraken'}
  throw Error('USDT 没取到')
}

export function articleURL(value,source){
  try{
    const u=new URL(value)
    const site=source==='BBC'?/(^|\.)bbc\.(?:co\.uk|com)$/:source==='CNBC'?/(^|\.)cnbc\.com$/:null
    if(u.protocol==='https:'&&site?.test(u.hostname)&&!u.username&&!u.password)return u.href
  }catch{}
  return null
}
