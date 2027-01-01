import {calculate,estimateLiquidations,sweep,settle,filterSpike} from './rules.js'
import {H,M,span,layers,number,pct} from './config.js'

export function status(state,layer,now) {
  const bar=state?.bars?.[layer]?.at(-1)
  const latest=Math.floor(now/span[layer])*span[layer]
  const missed=bar?(latest-bar.t)/span[layer]-1:Infinity
  const lag=missed>0?now-latest+(missed-1)*span[layer]:0
  const age=now-(state?.time||0)
  const reason=state?.waiting&&state.live?'分钟线未补齐':state?.spread>.005?'几家对不上':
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
export function update(state,btc,layer,{high,low,confirm,minutes,web=false}={}) {
  const {symbol,price,time,bars,points}=state
  const old=state.book[layer]??{}
  const args={symbol,price,time,layer,bars:bars[layer],daily:bars['1d'],btcBars:btc?.bars[layer],btcPrice:btc?.price,
    high,low,confirm,points,sources:sourceTimes(state,time),hourly:bars['1h'],minutes}
  const b=calculate({...args,version:'B',previous:old.b})
  const a=layer==='4h' && hasRank(state,time)?calculate({...args,version:'A',rank:state.r,previous:old.a,observedPhase:b.phase}):null
  const next={a,b,score:old.score}
  const d=selected(next)
  if(!d?.ok){state.book[layer]=next;return d}
  next.web=web&&(d.event!=='tick'||old.web)
  state.book[layer]=next
  return d
}
// 汇总的最早行情用于判断是否过期。仓位批次按实际估值时间识别。
export const batchTime=item=>item?.valuedAt??item?.at
export function sourceTimes(m,now) {
  const valid=(t,ttl)=>t&&t<=now&&now-t<ttl?t:null
  return {estimate:m.oiReady===false||m.oiTime<Math.floor(now/H)*H?null:valid(m.oiTime,H),whale:valid(m.whales?.at,4*H),loan:batchTime(m.loans)>now?null:valid(m.loans?.at,4*H)}
}
// 先完成分钟回放，再引入此刻公布的持仓。没有本小时完整路径就不能还原哪些仓位已扫过。
export function refreshInterest(m,input,minutes,now){
  if(!input||input.oiTime<(m.oiTime??0)||m.waiting||m.gap)return
  const {oi,...meta}=input
  if(m.oiTime===meta.oiTime&&m.oiReady&&meta.oiReady)return
  const rows=minutes.filter(b=>b.t>=meta.oiTime&&b.t<=now)
  if(m.partial?.t>=meta.oiTime&&m.partial.t<=now)rows.push(m.partial)
  const seen=new Set(rows.filter(b=>b.h>=b.l&&b.l>0).map(b=>b.t))
  if(now%M&&!seen.has(Math.floor(now/M)*M))meta.oiReady=false
  for(let t=meta.oiTime;t+M<=now&&meta.oiReady;t+=M)if(!seen.has(t)){meta.oiReady=false;break}
  Object.assign(m,meta)
  m.points=m.points.filter(p=>p.kind!=='estimate')
  if(!m.oiReady)return
  m.points.push(...sweep(estimateLiquidations(oi),
    Math.max(m.price,...rows.map(b=>b.h)),Math.min(m.price,...rows.map(b=>b.l))))
  m.warnings=m.warnings?.filter(x=>!x.startsWith('持仓'))
  return true
}
export function advance(state,btc,opts={}) {
  if(!state?.price||state.stale)return
  const {high=state.price,low=state.price}=opts
  if(state.spread>.005||Math.abs((state.usdt?.price??1)-1)>.01)return
  const times=sourceTimes(state,state.time)
  const future={estimate:state.oiTime>state.time,whale:state.whales?.at>state.time,loan:batchTime(state.loans)>state.time}
  const waiting=Object.values(future).some(Boolean)?state.points?.filter(p=>future[p.kind]):null
  state.points=sweep((state.points??[]).filter(p=>times[p.kind]),high,low)
  for(const layer of Object.keys(layers)) {
    if(status(state,layer,state.time).reason)continue
    const closed=opts.minuteEnd && opts.minuteEnd%(span[layer]/(layer==='1d'?6:4))===0
    update(state,btc,layer,{high,low,confirm:closed?(opts.minuteClose??state.price):null,web:opts.web,minutes:opts.minutes})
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

export function firstTouchNote(d){
  if(!d.direction)return ''
  const row=d.rows[d.direction>0?5:3]
  if(row.touched||!(row.probability>.5))return ''
  const side=d.direction>0?'下面':'上面'
  return side+'更近，先碰'+side+'的可能大'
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
    if(points)state.points=state.points.filter(p=>(p.kind==='estimate')!==(key==='estimates')).concat(points)
  }
}

// 网页和任务共用的顺序回放。cursor 总是下一根尚未消费的分钟，遇到缺口就停。
export function replayMinutes({base,start,end,bars,minutes,btcBars=bars,btcMinutes=minutes,saved=[],final=false,web=false,record=()=>{}}){
  const state={...base,gap:false,book:structuredClone(base.book),points:base.points.slice()}
  const input=new Map(minutes.map(b=>[b.t,b]))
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
    const seen=web&&state.partial?.t===t?state.partial:null
    const trigger=seen?{...raw,h:raw.h<=seen.h?raw.c:raw.h,l:raw.l>=seen.l?raw.c:raw.l}:raw
    const bar=triggerBar(state,trigger)
    state.time=close
    state.price=bar.c
    state.source=raw.source
    state.spread=null
    state.usdt=null
    state.stale=false
    if(t===start||close%H===0)state.bars=history(bars,close)
    const benchmark=btc?{bars:history(btcBars,close),price:btc.get(t).c}:state
    advance(state,benchmark,{high:bar.h,low:bar.l,minuteEnd:close,web})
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

// 即使发布的快照到达较晚，也只能更新说明和已确认战绩，不能倒退本机已经消费的事件。
export function baseline(current,incoming){
  if(!current?.time||!Object.keys(current.book).length||incoming.time>current.time)return incoming
  const result={...incoming,book:structuredClone(current.book)}
  const preferLocal=current.oiReady&&(!incoming.oiReady||current.oiTime>incoming.oiTime)
  if(preferLocal)for(const k of ['oiReady','oiTime','oiSamples','oiChange','oiSource'])result[k]=current[k]
  for(const k of keys){
    const score=incoming.book[k]?.score
    if(score&&result.book[k])result.book[k].score=score
  }
  for(const k of ['time','price','source','bars','spike','cursor','spread','checked','stale','partial','live'])result[k]=current[k]
  result.points=incoming.points.filter(p=>p.kind==='estimate'?result.oiTime!==current.oiTime||result.oiReady!==current.oiReady:
    batchTime(incoming[p.kind+'s'])!==batchTime(current[p.kind+'s']))
    .concat(current.points.filter(p=>p.kind==='estimate'?result.oiTime===current.oiTime&&result.oiReady===current.oiReady:
      batchTime(incoming[p.kind+'s'])===batchTime(current[p.kind+'s'])))
  result.points=sweep(result.points,current.price,current.price)
  return result
}

// 只在全部已收盘分钟连续时才允许把实时成交接在末尾。未收盘的分钟不确认突破。
export function resumeMarket({base,bars,minutes,btcBars,btcMinutes,now,record}){
  const start=base.cursor??Math.floor(base.time/M)*M
  const end=Math.floor(now/M)*M
  const replay=replayMinutes({base:{...base,gap:false},start,end,bars,minutes,btcBars,btcMinutes,web:true,record})
  if(replay.cursor<end)return {...base,waiting:true}
  const current=minutes.find(b=>b.t===end)
  const m={...replay,bars:history(bars,end),usdt:base.usdt,spread:base.spread,
    source:base.source,waiting:false,stale:base.stale}
  if(m.time!==base.time)m.source='币安合约'
  if(current&&end>=start&&!base.stale){
    const raw=triggerBar(m,current)
    const btc=base.symbol==='BTC'?m:{bars:btcBars,price:btcMinutes.find(b=>b.t===end)?.c}
    const previous=base.partial?.t===end?base.partial:null
    m.partial={t:end,h:current.h,l:current.l}
    // 没有成交时间戳的未收盘 K 线只取高低，不把请求时间冒充成交时间。
    if(!previous||raw.h>previous.h||raw.l<previous.l){
      const high=previous&&raw.h<=previous.h?m.price:raw.h
      const low=previous&&raw.l>=previous.l?m.price:raw.l
      advance(m,btc,{web:true,high,low})
    }
  }
  return m
}
