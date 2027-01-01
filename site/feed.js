import {M,span,coins} from './config.js'
import {binance,binanceBars,binancePrice,comparePrice,firstLive,json,bar} from './venues.js'
export {usdt} from './venues.js'

export async function candles(symbol,interval,now,prior=[]) {
  const count=interval==='1d'?365:interval==='1h'?721:190
  const end=Math.floor(now/span[interval])*span[interval]
  const start=Math.max(end-count*span[interval],firstLive)
  const closed=prior.filter(b=>b.t>=start&&b.t<end)
  const tail=closed.at(-1)
  const from=closed.length&&closed.every((b,i)=>b.t===start+i*span[interval])?tail.t+span[interval]:start
  const rows=from<end?await binanceBars(symbol,interval,from,end,4500):[]
  return from>start?closed.concat(rows):rows
}

// 以开盘时刻取 [from,to)，最后一根可以尚未收盘。调用者能直接发现中间的空缺。
export async function minuteHistory(symbol,from,to) {
  if (from<firstLive)throw new RangeError('只读取允许的实时分钟')
  const start=Math.ceil(from/M)*M
  return start<to?binanceBars(symbol,'1m',start,to,5000):[]
}

export async function leverage(symbol) {
  const api=binance(symbol)
  const [oi,ratio,fee]=await Promise.allSettled([api.oi,api.accounts,api.funding]
    .map(url=>json(url,{signal:AbortSignal.timeout(4500)})))
  const optional=x=>x==null||String(x).trim()===''?NaN:Number(x)
  return {oi:optional(oi.value?.openInterest),oiAt:oi.value?.time,
    ratio:optional(ratio.value?.[0]?.longShortRatio),ratioAt:ratio.value?.[0]?.timestamp,
    fee:optional(fee.value?.[0]?.fundingRate),feeAt:fee.value?.[0]?.fundingTime}
}

export function stream(onPrice,onComparison,onMinute,onStatus=()=>{}) {
  const symbols=Object.keys(coins)
  const last={},prices={},stale={},busy=new Set()
  let socket,retry,stopped=false
  function status(s,value) {
    if (stale[s]===value)return
    stale[s]=value
    onStatus(s,value)
  }
  function price(s,p,t) {
    if (stopped||!(p>0)||!Number.isFinite(p)||!Number.isSafeInteger(t)||t<=Date.now()-M||t>Date.now()+30000||t<(last[s]??0))return false
    if (last[s]===t&&prices[s]===p)return !stale[s]
    last[s]=t
    prices[s]=p
    status(s,false)
    onPrice(s,p,t,'币安永续')
    return true
  }
  async function poll(s,force=false) {
    if (busy.has(s)||stopped)return
    busy.add(s)
    // 比价只用于停用保护，不得据此更新现价、时间或执行判断。
    const comparison=comparePrice(s).then(tick=>{
      if (!stopped&&Math.abs(Date.now()-tick.time)<M)onComparison(s,tick)
    }).catch(()=>{})
    if (force||Date.now()-(last[s]??0)>=3500) {
      const before=last[s]
      const tick=await binancePrice(s).catch(()=>null)
      if (last[s]===before&&!stopped&&(!tick||!price(s,tick.price,tick.time)))status(s,true)
    }
    await comparison
    busy.delete(s)
  }
  function closed(trading=false) {
    if (stopped)return
    for (const s of symbols) {
      // 仅在已用的推送掉线时冻结。持续连不上推送但币安 REST 在更新时，避免反复暂停和回放。
      if (trading||!last[s])status(s,true)
      poll(s,trading)
    }
    retry=setTimeout(connect,3000)
  }
  function connect() {
    try { socket=new WebSocket(binance().streams(symbols)) } catch {closed();return}
    const active=socket
    let trading=false
    active.onmessage=({data})=>{
      let e
      try { e=JSON.parse(data).data } catch { return }
      const s=e?.s?.slice(0,-4)
      if (!symbols.includes(s)||stopped)return
      if (e.e==='aggTrade'&&price(s,+e.p,+e.T))trading=true
      const x=e.k
      if (x?.x&&stale[s]===false&&Date.now()-last[s]<M) {
        const closedBar=bar([x.t,x.o,x.h,x.l,x.c,null,null,x.q],'币安合约')
        if (closedBar)onMinute(s,closedBar)
      }
    }
    active.onclose=()=>closed(trading)
    active.onerror=()=>active.close()
  }
  function check(){if (!document.hidden)for(const s of symbols)poll(s)}
  connect()
  const first=setTimeout(check,600)
  const timer=setInterval(check,4000)
  document.addEventListener('visibilitychange',check)
  return ()=>{
    stopped=true
    clearTimeout(first)
    clearTimeout(retry)
    clearInterval(timer)
    document.removeEventListener('visibilitychange',check)
    socket?.close()
  }
}
