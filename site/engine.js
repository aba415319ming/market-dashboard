import {calculate,contracts,sweep,settle,filterSpike} from './rules.js'
import {H,M,span,layers,number,pct} from './config.js'

export function status(state,layer,now) {
  const bar=state?.bars?.[layer]?.at(-1)
  const latest=Math.floor(now/span[layer])*span[layer]
  const missed=bar?(latest-bar.t)/span[layer]-1:Infinity
  const lag=missed>0?now-latest+(missed-1)*span[layer]:0
  const age=now-(state?.time||0)
  const reason=state?.spread>.005?'几家对不上':
    Math.abs((state?.usdt?.price??1)-1)>.01?'USDT 偏离美元超过 1%':
    !state?.price||age>=5*M?'现价中断':state?.gap?'分钟线有缺口':missed>=2?'K 线缺失':''
  const warnings=[]
  if(lag>=30*M)warnings.push('K 线晚了 '+Math.floor(lag/M)+' 分')
  if(layer==='4h' && !hasRank(state,now))warnings.push('缺多空人数，用乙')
  return {reason,warnings,old:age>=M}
}
const hasRank=(market,now)=>Number.isFinite(market?.r)&&now-market.ratioTime<8*H&&market.ratioTime<=now
export function selected(record) {
  return record?.a?.version==='A' && record?.score?.version!=='B'?record.a:record?.b
}
export function update(state,btc,layer,{high,low,confirm,minutes}={}) {
  const {symbol,price,time,bars,points}=state
  const old=state.book[layer]??{}
  const args={symbol,price,time,layer,bars:bars[layer],daily:bars['1d'],btcBars:btc?.bars[layer],btcPrice:btc?.price,
    high,low,confirm,points,sources:sourceTimes(state,time),hourly:bars['1h'],minutes}
  const b=calculate({...args,version:'B',previous:old.b})
  const a=layer==='4h' && hasRank(state,time)?calculate({...args,version:'A',rank:state.r,previous:old.a,observedPhase:b.phase}):null
  if(a?.ok)a.ratioAt=a.event==='tick'||a.event==='refresh'?old.a?.ratioAt:state.ratioTime
  const next={a,b,score:old.score}
  const d=selected(next)
  if(!d?.ok){state.book[layer]=next;return d}
  state.book[layer]=next
  return d
}
// 汇总的最早行情用于判断是否过期。仓位批次按实际估值时间识别。
export const batchTime=item=>item?.valuedAt??item?.at
export function sourceTimes(m,now) {
  const valid=(t,ttl)=>t&&t<=now&&now-t<ttl?t:null
  const times={whale:valid(m.whales?.at,4*H),loan:batchTime(m.loans)>now?null:valid(m.loans?.at,4*H)}
  for(const [k,v] of Object.entries(contracts)){
    const item=m.interests?.[v]??(k==='estimate'?{time:m.oiTime,ready:m.oiReady!==false}:null)
    times[k]=item?.ready&&item.time>0&&item.time<=now&&now-item.time<=2*H?item.time:null
  }
  return times
}
export function advance(state,btc,opts={}) {
  if(!state?.price||state.stale)return
  const {high=state.price,low=state.price}=opts
  if(state.spread>.005||Math.abs((state.usdt?.price??1)-1)>.01)return
  const times=sourceTimes(state,state.time)
  const future={estimate:state.oiTime>state.time,whale:state.whales?.at>state.time,loan:batchTime(state.loans)>state.time}
  for(const [k,v] of Object.entries(contracts))if(state.interests?.[v])future[k]=state.interests[v].time>state.time
  const waiting=Object.values(future).some(Boolean)?state.points?.filter(p=>future[p.kind]):null
  state.points=(state.points??[]).filter(p=>times[p.kind])
  for(const [kind,b] of Object.entries(opts.ranges??{})){
    if(b.t>=times[kind])state.points=sweep(state.points,b.h,b.l,kind)
  }
  for(const layer of Object.keys(layers)) {
    if(status(state,layer,state.time).reason)continue
    const closed=opts.minuteEnd && opts.minuteEnd%(span[layer]/(layer==='1d'?6:4))===0
    update(state,btc,layer,{high,low,confirm:closed?(opts.minuteClose??state.price):null,minutes:opts.minutes})
  }
  if(waiting)state.points.push(...waiting)
}
export function reasons(d){
  const good=[],bad=[]
  if(!d.direction)return {good,bad}
  function add(sign,text){
    if(sign)(Math.sign(sign)===d.direction?good:bad).push(text)
  }
  add(d.m,'涨跌势头 '+number(d.m,2)+(d.m>0?'，近来在涨':'，近来在跌'))
  if(d.version==='A'&&d.r!=null)add(.5-d.r,'多空人数比排在 '+pct(d.r)+(d.r>.5?'，做多的人较挤':'，做多的人较少'))
  return {good,bad}
}

const keys=Object.keys(layers)
export const history=(bars,end)=>Object.fromEntries(keys.map(k=>[k,(bars[k]??[]).filter(b=>b.t+span[k]<=end)]))
export const changed=r=>r?.b?.ok&&[r.a,r.b].some(d=>d?.ok&&(d.event!=='tick'||d.turned))

// 回放只用已经观察到的分钟。跨分钟的异常先留在旧价，持续两分钟后从当前价触发，绝不回写。
export function triggerBar(state,raw){
  const sigma=selected(state.book['4h'])?.sigma
  const p=state.spike?.price??state.price
  if(sigma&&Math.abs(Math.log(raw.c/p))>3*sigma){
    state.spike??={t:raw.t,price:p}
    if(raw.t-state.spike.t<2*M)return {...raw,h:p,l:p,c:p}
    delete state.spike
    return raw
  }
  delete state.spike
  return filterSpike(p,raw,sigma)
}

// 保存的是实际公布时刻的聚合值。禁止使用本轮刚取得的持仓、借贷或人数倒推历史。
function restore(state,sample){
  Object.assign(state,sample.meta)
  for(const [key,points] of [['estimates',sample.estimates],['points',sample.points]]){
    if(points)state.points=state.points.filter(p=>!!contracts[p.kind] !== (key==='estimates')).concat(points)
  }
}

// 云端按分钟顺序回放。cursor 总是下一根尚未消费的分钟，遇到缺口就停。
export function replayMinutes({base,start,end,bars,minutes,btcBars=bars,btcMinutes=minutes,saved=[],venueRanges={},final=false,record=()=>{}}){
  const state={...base,gap:false,book:structuredClone(base.book),points:base.points.slice()}
  const input=new Map(minutes.map(b=>[b.t,b]))
  const ranges=new Map()
  for(const [kind,rows] of Object.entries(venueRanges))for(const b of rows){
    if(!ranges.has(b.t))ranges.set(b.t,{})
    ranges.get(b.t)[kind]=b
  }
  const btc=state.symbol==='ETH'?new Map(btcMinutes.map(b=>[b.t,b])):null
  const samples=saved.filter(x=>x.t>start&&x.t<=end).sort((a,b)=>a.t-b.t)
  let i=0,t=start
  for(;t+M<=end;t+=M){
    const raw=input.get(t)
    if(!raw||final&&raw.source!=='币安归档')break
    if(btc&&!btc.has(t))break
    const close=t+M
    while(i<samples.length&&samples[i].t<=close)restore(state,samples[i++])
    if(final&&t===start)for(const key of keys){
      const r=state.book[key]
      if(r?.b?.ok&&!r.score)r.score=settle(null,r.a,r.b,{t:t-M,h:state.price,l:state.price})
    }
    const bar=triggerBar(state,raw)
    state.time=close
    state.price=bar.c
    state.source=raw.source
    state.spread=null
    state.usdt=null
    state.stale=false
    if(t===start||close%H===0)state.bars=history(bars,close)
    const benchmark=btc?{bars:history(btcBars,close),price:btc.get(t).c}:state
    advance(state,benchmark,{high:bar.h,low:bar.l,minuteEnd:close,ranges:ranges.get(t)})
    for(const key of keys){
      const r=state.book[key]
      if(!r?.b?.ok)continue
      if(final)r.score=settle(r.score,r.a,r.b,raw)
      if(r.b.time===close&&(changed(r)||final&&r.score?.selected?.finished))record(state,key,final)
    }
  }
  state.cursor=t
  return state
}
