import {coins,span,H,M,layers} from '../site/config.js'
import {advance,selected,status} from '../site/engine.js'
import {estimateLiquidations,filterSpike,settle,sweep} from '../site/rules.js'
import {entry} from './report.mjs'
const keys=Object.keys(layers)
const symbols=Object.keys(coins)
const floor=t=>Math.floor(t/M)*M
const history=(bars,end)=>Object.fromEntries(keys.map(k=>[k,bars[k].filter(b=>b.t+span[k]<=end)]))
const changed=(r)=>r?.b?.ok&&[r.a,r.b].some(d=>d?.ok&&d.event!=='tick')
function minuteSet(m,lo,hi){
  const rows=m.bars['1m'].filter(b=>b.t>=lo&&b.t<hi)
  return new Map(rows.map((b,i)=>[b.t,{b,next:rows.slice(i+1,i+3)}]))
}
// Hold only one replay checkpoint per coin. Temporary decisions stay visible, but
// confirmed scores advance exclusively through a contiguous Binance archive.
function replay(start,latest,minutes,btcMinutes,checkpoint,btcHistory,final,record){
  const state={...checkpoint,book:structuredClone(checkpoint.book),points:checkpoint.points.slice()}
  const input=minuteSet(latest,start,minutes)
  let t=start
  for(;t<minutes;t+=M){
    const row=input.get(t)
    if(!row||final&&row.b.source!=='币安归档')break
    // 首次有完整归档分钟时，用此前已经公开的判断锁目标，再检查这根分钟线。
    // 起始报价所在的半根分钟线不用于判对错。
    if(final&&t===start)for(const key of keys){
      const r=state.book[key]
      if(r?.b?.ok&&!r.score)r.score=settle(null,r.a,r.b,{t:t-M,h:state.price,l:state.price})
    }
    const bar=filterSpike(state.price,row.b,row.next,selected(state.book['4h'])?.sigma)
    const end=t+M
    for(const item of latest.saved??[]){
      if(item.t> end||item.t<=t)continue
      Object.assign(state,item.meta)
      if(item.points)state.points=state.points.filter(p=>p.kind==='estimate').concat(item.points)
    }
    state.time=end
    state.price=bar.c
    state.source=bar.source
    state.bars=history(latest.bars,end)
    state.spread=null
    state.usdt=null
    const btc=state.symbol==='BTC'?state:{bars:history(btcHistory,end),price:btcMinutes.get(t)?.c}
    if(end%H===0){
      const oi=latest.oi.filter(x=>x.t+H<=end)
      const estimates=estimateLiquidations(oi)
      state.points=state.points.filter(p=>p.kind!=='estimate').concat(estimates)
      state.oiTime=oi.findLast(x=>x.oi>0)?.t+H||null
      if(latest.ratioTime<=end&&latest.ratioTime>state.ratioTime){
        for(const k of ['r','ratioSource','ratioTime'])state[k]=latest[k]
      }
    }
    advance(state,btc,{high:bar.h,low:bar.l,minuteEnd:end})
    for(const key of keys){
      const r=state.book[key]
      if(!r?.b?.ok)continue
      if(final)r.score=settle(r.score,r.a,r.b,bar)
      if(changed(r)||final&&r.score?.selected?.finished)record(state,key,final)
    }
  }
  state.cursor=t
  return state
}
function checkpoint(m){
  const keep=['symbol','price','time','source','book','points','whales','loans','r','ratioSource','ratioTime','oiTime','oiChange','funding','cursor']
  return Object.fromEntries(keep.map(k=>[k,m[k]]))
}
function delta(m,d,hash){
  return {t:d.time,symbol:d.symbol,layer:d.layer,bar:d.lastBar.t,price:d.price,event:'tick',source:m.source,
    status:'暂',rules:hash.slice(0,12),table:d.rows.map(r=>[r.change,r.probability,r.units,r.toUnits??null].map(x=>x==null?null:+x.toFixed(6)))}
}

export function compute({markets,chain,previous={},state={},generated,fingerprint,size}){
  const snapshot={generated,fingerprint,size,coins:{}}
  const ledger=[],next={chain,saved:{},checkpoints:{},since:state.since||generated}
  const btcMinutes=new Map(markets.BTC.bars['1m'].map(b=>[b.t,b]))
  for(const symbol of symbols){
    const market={...markets[symbol],warnings:[...(markets[symbol].warnings??[])],saved:state.saved?.[symbol]??[]}
    const old=previous.coins?.[symbol],confirmed=state.checkpoints?.[symbol]
    const log=(m,key,final)=>{
      const r=m.book[key],d=selected(r)
      if(!d?.ok)return
      const late=generated-d.time>H
      const line=entry(m,d,fingerprint,late)
      if(key==='4h'&&r.a?.ok)line.alternate=entry(m,d===r.a?r.b:r.a,fingerprint,late)
      if(final)line.result=r.score?.selected?.finished
      ledger.push(line)
    }
    const end=floor(market.time??generated)
    let fixed=confirmed
    if(confirmed&&confirmed.cursor<end){
      fixed=replay(confirmed.cursor,market,end,btcMinutes,confirmed,markets.BTC.bars,true,log)
      if(fixed.cursor===confirmed.cursor)fixed=confirmed
    }
    // 新归档可能撤销临时冲破或作废。从正式游标起重放余下的分钟，
    // 旧时段只恢复状态，既有临时判断不再写第二次。
    const corrected=fixed!==confirmed
    let base=corrected?fixed:old
    if(base?.time){
      const start=corrected?fixed.cursor:Math.max(Math.ceil(base.time/M)*M,fixed?.cursor??0)
      if(start<end){
        base=replay(start,market,end,btcMinutes,base,markets.BTC.bars,false,(m,k)=>{
          if(m.time>(old?.time??0))log(m,k,false)
        })
        if(base.cursor<end)market.warnings.push('分钟线缺口 '+new Date(base.cursor).toISOString())
      }
    }
    if(old?.time){
      for(let t=(Math.floor(old.time/H)+1)*H;t<Math.floor(end/H)*H;t+=H)
        ledger.push({symbol,t,missing:'大户、借贷、公开地址余额快照缺失，未补造'})
    }
    const {oi,bars,saved,...meta}=market
    const onchain=chain[symbol]??{}
    // 不能把本轮报价、方向或分数写回上轮快照或正式检查点。
    const prev=structuredClone(base?.book??{})
    const m=snapshot.coins[symbol]={...meta,symbol,bars:history(bars,end),book:prev,
      whales:onchain.whales??null,loans:onchain.loans??null,flows:onchain.flows??null,
      points:estimateLiquidations(oi).concat(onchain.points??[])}
    const since={estimate:Math.floor(end/H)*H,whale:m.whales?.at,loan:m.loans?.at}
    for(const kind of Object.keys(since)){
      const rows=bars['1m'].filter(b=>b.t>=since[kind])
      const high=Math.max(...rows.map(b=>b.h)),low=Math.min(...rows.map(b=>b.l))
      m.points=m.points.filter(p=>p.kind!==kind||sweep([p],high,low).length)
    }
    if(old)for(const kind of ['whale','loan']){
      if(!onchain[kind+'s']||onchain[kind+'s'].at!==old[kind+'s']?.at)continue
      m.points=m.points.filter(p=>p.kind!==kind).concat(base.points.filter(p=>p.kind===kind))
    }
    for(const k of keys)if(m.book[k]&&fixed?.book?.[k])m.book[k].score=fixed.book[k].score
    if(m.price&&generated-m.time<5*M)advance(m,snapshot.coins.BTC)
    for(const key of keys){
      const r=m.book[key],d=selected(r)
      if(!d?.ok||status(m,key,generated).reason){
        ledger.push({symbol,t:generated,layer:key,reason:status(m,key,generated).reason||'数据不够，不下结论'})
        continue
      }
      if(!old||changed(r)||previous.fingerprint!==fingerprint)log(m,key,false)
      else if(old.time!==m.time||old.price!==m.price)ledger.push(delta(m,d,fingerprint))
    }
    if(!fixed&&m.price)fixed={...m,cursor:end+M}
    next.checkpoints[symbol]=fixed&&checkpoint(fixed)
    next.saved[symbol]=saved.filter(item=>item.t>(fixed?.cursor??0))
    const sample={t:generated,meta:{r:m.r,ratioTime:m.ratioTime,ratioSource:m.ratioSource,whales:m.whales,loans:m.loans,oiChange:m.oiChange,funding:m.funding}}
    if(!old||m.whales?.at!==old.whales?.at||m.loans?.at!==old.loans?.at)sample.points=m.points.filter(p=>p.kind!=='estimate')
    if(sample.t>(fixed?.cursor??0)&&!next.saved[symbol].some(item=>item.t===sample.t))next.saved[symbol].push(sample)
  }
  ledger.sort((a,b)=>a.t-b.t)
  return {snapshot,ledger,next}
}
