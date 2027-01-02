import { H, D, M } from '../site/config.js'
import { estimateLiquidations } from '../site/rules.js'
import { binance, gate, okx, hyperliquid, firstLive, json, permitted } from '../site/venues.js'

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
  const byHour=new Map(oiSamples.map(([t,v])=>[t-H,v]))
  return {...pairHours(bars,byHour,now),oiSamples,oiSource:'币安永续'}
}

// 每家以自己的价格、基础币持仓增减估算。只有过期时间、相对变化和聚合价带离开采集过程。
export function venueEstimate(kind,source,data,now,marks=[]){
  const {oi,oiTime:time,oiReady,oiChange}=data
  const times=new Set(marks.map(row=>row.t))
  const missing=oiReady&&oi.some(row=>row.h>0&&!times.has(row.t))
  const ready=!!oiReady&&!missing&&Number.isSafeInteger(time)&&time<=now&&now-time<=2*H
  const points=ready?estimateLiquidations(oi,oi,marks).map(p=>({...p,kind})):[]
  return {source,time,ready,change:ready?oiChange:null,points,...(missing&&{markGap:true})}
}

// K 线中断后只用连续的最近一段。缺持仓的一小时照扫已触发的价位，不跨缺口补差。
function pairHours(closes,open,now){
  const last=Math.max(...[...open.keys()].filter(t=>closes.has(t)))
  const time=Number.isFinite(last)?last+H:null
  const oi=[]
  let complete=0
  if(time&&now-time<=2*H) {
    let t=last
    for(;t>last-720*H&&closes.has(t);t-=H){
      const {h,l,c}=closes.get(t)
      oi.push({t,h,l,c,oi:open.get(t)})
      if(open.has(t)&&open.has(t-H))complete++
    }
    if(t>=firstLive&&open.has(t))oi.push({t,oi:open.get(t)})
  }
  return {oi:complete?oi.reverse():[],oiTime:time,oiReady:complete>0,
    oiChange:complete&&open.has(last-D)?open.get(last)/open.get(last-D)-1:null}
}

// OKX 和 Gate 的 1h 时间都指区间起点，值与同一小时最后一根 5m 的持仓对齐。
export function pairedInterest(kind,source,bars,samples,now,marks){
  const end=Math.floor(now/H)*H
  const closes=new Map(bars.filter(b=>b.t+H<=end&&b.t%H===0&&[b.l,b.h,b.c].every(positive)&&b.l<=b.c&&b.c<=b.h).map(b=>[b.t,b]))
  const open=new Map(samples.filter(x=>x.t+H<=end&&x.t%H===0&&positive(x.oi)).map(x=>[x.t,x.oi]))
  return venueEstimate(kind,source,pairHours(closes,open,now),now,marks)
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

// https://www.okx.com/docs-v5/en/#order-book-trading-market-data-get-order-book
async function okxBook(symbol){
  const api=okx(symbol),[contract,orders]=await Promise.all([read(api.contract),read(api.depth)])
  const spec=contract?.data?.find(x=>x.instId===api.id),data=orders?.data?.[0]
  if(spec?.ctValCcy!==symbol||!data)return null
  return book(data,'OKX 永续',+data.ts,null,+spec.ctVal*Number(spec.ctMult||1))
}

// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint
async function hyperBook(symbol){
  const data=await json(hyperliquid().info,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({type:'l2Book',coin:symbol}),signal:AbortSignal.timeout(5000)})
  if(data?.coin!==symbol)return null
  const [bids,asks]=data.levels.map(rows=>rows.map(r=>[r.px,r.sz]))
  return book({bids,asks},'Hyperliquid 永续',data.time,null,1)
}

// 每家只提供自己的盘口，单家请求失败不影响其他场所。
export async function loadDepth(symbol,now=Date.now()){
  const loaders={gate:gateBook,estimate:binanceBook,okx:okxBook,whale:hyperBook}
  const books=await Promise.all(Object.entries(loaders).map(async ([kind,load])=>{
    const value=await load(symbol).catch(()=>null)
    return value&&value.time>=now-2*M&&value.time<=now+30_000?[kind,value]:null
  }))
  return Object.fromEntries(books.filter(Boolean))
}
