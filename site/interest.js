import { H, D, M } from './config.js'
import { binance, gate, firstLive, json, permitted } from './venues.js'

const positive=x=>Number.isFinite(x)&&x>0
const read=url=>json(url,{signal:AbortSignal.timeout(5000)}).catch(()=>null)

// timestamp 是区间结束时刻。样本统一按结束时间保存，仅在配对 K 线时倒退一小时。
// https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data
export async function loadInterest(symbol,hours,now,seed=[],metrics=[]) {
  const end=Math.floor(now/H)*H
  if(end<firstLive)throw RangeError('只读取允许的持仓日期')
  const bars=new Map()
  for(const b of hours){
    if(b.t<firstLive||b.t<end-720*H||b.t>=end||b.t%H||![b.h,b.l,b.c].every(positive)||b.h<b.c||b.c<b.l)continue
    bars.set(b.t,b)
  }
  const from=bars.size?Math.min(...bars.keys()):end
  permitted(from,end+1)
  const samples=new Map()
  function add(t,v){
    if(Number.isSafeInteger(t)&&t%H===0&&t>=from&&t<=end&&positive(v))samples.set(t,v)
  }
  for(const [t,v] of seed??[])add(t,v)
  for(const row of metrics)add(row.t,row.oi)
  // 只补缺失的连续整点。每页最多 500，最近一页优先，避免异常稀疏的旧输入触发大量请求。
  const api=binance(symbol)
  let pages=0
  for(let t=end;bars.size&&t>=from&&pages<6;){
    if(samples.has(t)){t-=H;continue}
    const stop=t+H
    while(t>=from&&stop-t<=500*H&&!samples.has(t))t-=H
    const start=t+H
    pages++
    const page=await read(api.interest(start,stop))
    if(!Array.isArray(page))break
    for(const row of page){
      if(row?.symbol===symbol+'USDT'&&row.timestamp>=start&&row.timestamp<stop)
        add(row.timestamp,+row.sumOpenInterest)
    }
  }
  const oiSamples=[...samples].sort((a,b)=>a[0]-b[0])
  const oiTime=oiSamples.at(-1)?.[0]??null
  const before=samples.get(end-D)
  const oiChange=before&&samples.has(end)?samples.get(end)/before-1:null
  const oiReady=bars.size>0&&bars.size===(end-from)/H&&samples.size===bars.size+1&&oiTime===end
  const oi=[]
  // 保留计算首个小时净增所需的前一笔。任一采样或时线缺失都不拿旧数推算。
  if(oiReady){
    if(from>firstLive)oi.push({t:from-H,oi:samples.get(from)})
    for(let t=from;t<end;t+=H){
      const {h,l,c}=bars.get(t)
      oi.push({t,h,l,c,oi:samples.get(t+H)})
    }
  }
  return {oi,oiTime,oiChange,oiReady,oiSamples,oiSource:'币安永续'}
}

// 近到远存 [该格最外价, 从最佳价开始的累计名义美元]，不保留订单或合约数量。
// 保留第一档和覆盖 15% 的边界。交易所给得更浅，末行就是实测截止。
function compress(input,side,mid,tick,multiplier) {
  const result=[]
  let total=0,prev=0,bin=-1
  for(const pair of input){
    const price=+(pair.p??pair[0]),size=+(pair.s??pair[1])
    if(!positive(price)||!positive(size)||prev&&(price-prev)*side<=0)throw Error('盘口不连续')
    total+=price*size*multiplier
    if(!positive(total))throw Error('盘口金额错误')
    const key=Math.floor(Math.abs(price-mid)/tick+1e-8)
    const row=[price,Math.round(total*100)/100]
    if(key===bin&&result.length>1)result[result.length-1]=row
    else result.push(row)
    bin=key
    prev=price
    if(Math.abs(price-mid)>=.15*mid)break
  }
  return result
}

function book(data,source,time,tick,multiplier) {
  const bid=+(data.bids?.[0]?.p??data.bids?.[0]?.[0])
  const ask=+(data.asks?.[0]?.p??data.asks?.[0]?.[0])
  if(!positive(bid)||!positive(ask)||bid>=ask||!positive(multiplier)||!Number.isSafeInteger(time)||time<firstLive)return null
  const mid=(bid+ask)/2
  tick??=mid*.0002
  const bids=compress(data.bids,-1,mid,tick,multiplier)
  const asks=compress(data.asks,1,mid,tick,multiplier)
  return {source,time,mid,tick,bids,asks,low:bids.at(-1)[0],high:asks.at(-1)[0]}
}

// https://www.gate.com/docs/developers/apiv4/en/futures/
async function gateBook(symbol) {
  const api=gate(symbol),tick=symbol==='BTC'?50:1
  const [spec,data]=await Promise.all([read(api.contract),read(api.depth(tick))])
  if(!data||!spec||spec.name!==symbol+'_USDT')return null
  return book(data,'Gate 永续',Math.round(data.update*1000),tick,+spec.quanto_multiplier)
}

// https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data
async function binanceBook(symbol) {
  const data=await read(binance(symbol).depth)
  return data?book(data,'币安永续',data.T,null,1):null
}

// 只取一份盘口，绝不跨场所拼接或外推。先比两侧都能看到的范围，再比精细程度。
export async function loadDepth(symbol,now=Date.now()) {
  const fresh=b=>b&&b.time>=now-2*M&&b.time<=now+30_000?b:null
  const coverage=b=>Math.min(.15,1-b.low/b.mid,b.high/b.mid-1)
  const first=fresh(await gateBook(symbol).catch(()=>null))
  if(first&&coverage(first)>=.15)return first
  const second=fresh(await binanceBook(symbol).catch(()=>null))
  if(!first||!second)return first??second
  return coverage(second)>=coverage(first)?second:first
}
