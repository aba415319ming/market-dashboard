import {M,H,D,span,coins} from './config.js'
const bin='https://fapi.binance.com'
const okx='https://www.okx.com/api/v5/market/'
const get=async(url,ms=4500)=>{
  const res=await fetch(url,{signal:AbortSignal.timeout(ms),cache:'no-store'})
  if(!res.ok)throw Error(String(res.status))
  return res.json()
}
const pair=s=>s+'USDT'
export async function candles(symbol,interval,now) {
  const guard=Date.UTC(2026,2,1)
  const count=interval==='1d'?365:interval==='1h'?250:190
  const start=Math.max(Math.floor(now/span[interval])*span[interval]-count*span[interval],guard)
  const rows=await get(bin+'/fapi/v1/klines?symbol='+pair(symbol)+'&interval='+interval+'&limit='+(count+1)+'&startTime='+start)
  return rows.filter(r=>r[6]<now&&r[0]>=start).map(r=>({t:r[0],o:+r[1],h:+r[2],l:+r[3],c:+r[4],v:+r[7],source:'币安合约'}))
}
export async function usdt() {
  try{
    const {price,time}=await get('https://api.exchange.coinbase.com/products/USDT-USD/ticker')
    if(+price>0&&Date.now()-Date.parse(time)<300000)return {price:+price,time:Date.parse(time),source:'Coinbase'}
  }catch{}
  const j=await get('https://api.kraken.com/0/public/Ticker?pair=USDTUSD')
  const price=+Object.values(j.result)[0].c[0]
  if(price>0)return {price,time:Date.now(),source:'Kraken'}
  throw Error('USDT 没取到')
}
export async function leverage(s){
  const sym=pair(s)
  const [oi,ratio,fee]=await Promise.allSettled([
    get(bin+'/fapi/v1/openInterest?symbol='+sym),
    get(bin+'/futures/data/globalLongShortAccountRatio?symbol='+sym+'&period=1h&limit=1'),
    get(bin+'/fapi/v1/fundingRate?symbol='+sym+'&limit=1')])
  return {oi:+oi.value?.openInterest,oiAt:oi.value?.time,ratio:+ratio.value?.[0]?.longShortRatio,
    ratioAt:ratio.value?.[0]?.timestamp,fee:+fee.value?.[0]?.fundingRate,feeAt:fee.value?.[0]?.fundingTime}
}
export function stream(onPrice,onComparison,onMinute) {
  const symbols=Object.keys(coins),last={},backup={}
  function connect(){
    const streams=symbols.flatMap(s=>['@aggTrade','@kline_1m'].map(suffix=>pair(s).toLowerCase()+suffix))
    const ws=new WebSocket('wss://fstream.binance.com/market/stream?streams='+streams.join('/'))
    ws.onmessage=({data})=>{
      const e=JSON.parse(data).data,s=e.s?.slice(0,-4)
      if(!symbols.includes(s))return
      if(e.e==='aggTrade' && +e.p>0){
        last[s]=e.T
        onPrice(s,+e.p,e.T,'币安永续')
      }
      if(e.k?.x)onMinute(s,{t:e.k.t,o:+e.k.o,h:+e.k.h,l:+e.k.l,c:+e.k.c,v:+e.k.q,source:'币安合约'})
    }
    ws.onclose=()=>setTimeout(connect,3000)
    ws.onerror=()=>ws.close()
  }
  async function poll(s){
    const other=get(okx+'ticker?instId='+s+'-USDT-SWAP',3000).then(r=>{
      const {last,ts}=r.data[0]
      if(+last>0&&Date.now()-ts<60_000){backup[s]={price:+last,time:+ts};onComparison(s,backup[s])}
    }).catch(()=>{})
    if(Date.now()-(last[s]||0)<3500)return
    try{
      const r=await get(bin+'/fapi/v2/ticker/price?symbol='+pair(s),2200)
      if(!(r.price>0)||Date.now()-r.time>60_000)throw Error()
      onPrice(s,+r.price,r.time,'币安永续')
    }catch{
      await other
      const tick=backup[s]
      if(tick&&Date.now()-tick.time<60_000&&Date.now()-(last[s]||0)>3500)onPrice(s,tick.price,tick.time,'现在是 OKX 合约价')
    }
  }
  function check(){if(!document.hidden)symbols.forEach(poll)}
  check()
  connect()
  setInterval(check,4000)
  document.addEventListener('visibilitychange',check)
}
