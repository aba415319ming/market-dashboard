import {coins,H,M,layers,span,ALGORITHM_VERSION} from '../site/config.js'
import {advance,batchTime,selected,status,history,changed,replayMinutes} from '../site/engine.js'
import {estimateLiquidations,sweep,contracts} from '../site/rules.js'
import {buildMap} from '../site/cascade.js'
import {entry} from './report.mjs'
const keys=Object.keys(layers)
const floor=t=>Math.floor(t/M)*M

function checkpoint(m){
  const keep=['symbol','price','time','source','book','points','whales','loans','r','ratioSource','ratioTime','oiTime','oiReady','oiSource','oiChange','interests','funding','cursor','spike']
  return Object.fromEntries(keep.map(k=>[k,m[k]]))
}
function delta(m,d,hash){
  return {t:d.time,symbol:d.symbol,layer:d.layer,bar:d.lastBar.t,price:d.price,event:'tick',source:m.source,
    oiTime:m.oiTime??null,status:'暂',rules:hash.slice(0,12),
    phase:d.phase,movement:d.movement,table:d.rows.map(r=>[r.change,r.probability,r.units,r.neutral,r.step===4?r.price:null,r.near,r.end].map(x=>x==null?null:+x.toFixed(6)))}
}

export function compute({markets,chain,previous={},state={},generated,fingerprint,size,revision}){
  const algorithmVersion=ALGORITHM_VERSION
  const reset=!!previous.generated&&(previous.algorithmVersion!==algorithmVersion||
    state.algorithmVersion!=null&&state.algorithmVersion!==algorithmVersion)
  const snapshot={generated,fingerprint,size,revision,algorithmVersion,coins:{}}
  const ledger=[],next={chain,saved:{},checkpoints:{},interrupted:{},algorithmVersion,since:reset?generated:state.since||generated}
  for(const symbol of Object.keys(coins).filter(s=>markets[s])){
    const market=markets[symbol],old=previous.coins?.[symbol]
    const versions=structuredClone(old?.versions??{})
    if(reset)versions[previous.algorithmVersion??1]=Object.fromEntries(keys.map(k=>{
      const score=old.book?.[k]?.score?.selected
      return [k,{count:score?.count??0,wins:score?.wins??0,until:old.time,
        probabilitySum:score?.probabilitySum,probabilityCount:score?.probabilityCount,
        rows:score?.rows?.map(({count,hits,probabilitySum})=>({count,hits,probabilitySum}))}]
    }))
    const saved=reset?[]:state.saved?.[symbol]??[]
    const {oi,bars,interests:input,...meta}=market, warnings=[...(market.warnings??[])]
    const sources=input??{binance:{time:market.oiTime,ready:market.oiReady!==false,source:market.oiSource,change:market.oiChange,
      points:market.oiReady===false?[]:estimateLiquidations(oi??[])}}
    const interests=Object.fromEntries(Object.entries(sources).map(([k,{points,...v}])=>[k,v]))
    const log=(m,key,final)=>{
      const r=m.book[key],d=selected(r)
      if(!d?.ok)return
      const late=generated-d.time>H
      const line=entry(m,d,fingerprint,late)
      if(key==='4h'&&r.a?.ok)line.alternate=entry(m,d===r.a?r.b:r.a,fingerprint,late)
      if(final)line.result=r.score?.selected?.finished
      if(m===snapshot.coins[symbol])Object.assign(line,{id:m.issue.id,inputs:m.issue.inputs})
      else line.id=symbol+'-'+algorithmVersion+'-'+d.time
      ledger.push(line)
    }
    const end=floor(market.time??generated)
    const confirmed=reset?null:state.checkpoints?.[symbol]
    let fixed=confirmed
    const inputs={end,bars,minutes:bars['1m'],btcMinutes:markets.BTC.bars['1m'],btcBars:markets.BTC.bars,saved}
    if(confirmed&&confirmed.cursor<end){
      fixed=replayMinutes({...inputs,base:confirmed,start:confirmed.cursor,final:true,record:log})
      if(fixed.cursor===confirmed.cursor)fixed=confirmed
    }
    // 归档纠正临时判断时，从确认游标开始重建。已经记录过的临时事件不再写入。
    const corrected=fixed!==confirmed
    let base=corrected?fixed:state.interrupted?.[symbol]??old
    if(reset&&old){
      base={...old,cursor:Math.ceil(old.time/M)*M,book:{},points:old.points.slice()}
      advance(base,previous.coins.BTC,{minutes:bars['1m']})
    }
    let gap=false,cursor=end
    if(base?.time){
      const start=corrected?fixed.cursor:Math.max(base.cursor??floor(base.time),confirmed?.cursor??0)
      if(start<end){
        base=replayMinutes({...inputs,base,start,record:(m,k)=>{
          if(m.time>(old?.gap?old.cursor:old?.time??0))log(m,k,false)
        }})
        if(base.cursor<end){
          cursor=base.cursor
          gap=true
          next.interrupted[symbol]=checkpoint(base)
          warnings.push('分钟线缺口 '+new Date(cursor).toISOString())
        }
      }
    }
    if(old?.time){
      for(let t=(Math.floor(old.time/H)+1)*H;t<Math.floor(end/H)*H;t+=H)
        ledger.push({symbol,t,missing:'大户、借贷、公开地址余额快照缺失，未补造'})
    }
    const onchain=chain[symbol]??{}
    const m=snapshot.coins[symbol]={...meta,interests,symbol,versions,snapshotAt:generated,warnings,bars:history(bars,end),book:structuredClone(base?.book??{}),
      cursor,gap,spike:base?.spike,whales:onchain.whales??null,loans:onchain.loans??null,flows:onchain.flows??null,
      points:Object.values(sources).flatMap(v=>v.ready?v.points??[]:[]).concat(onchain.points??[])}
    const since={whale:m.whales?.at,loan:batchTime(m.loans)}
    let changedOI=!old||reset
    for(const [kind,name] of Object.entries(contracts)){
      const v=interests[name]
      since[kind]=v?.time
      if(old?.interests?.[name]?.time!==v?.time||old?.interests?.[name]?.ready!==v?.ready)changedOI=true
    }
    for(const [kind,at] of Object.entries(since)){
      const venue=contracts[kind]
      if(!reset&&old&&at&&(venue?interests[venue].ready&&old.interests?.[venue]?.ready&&old.interests[venue].time===at:at===batchTime(old[kind+'s']))){
        m.points=m.points.filter(p=>p.kind!==kind).concat(base.points.filter(p=>p.kind===kind))
      }else{
        const rows=bars['1m'].filter(b=>b.t>=since[kind])
        const high=Math.max(...rows.map(b=>b.h)),low=Math.min(...rows.map(b=>b.l))
        m.points=m.points.filter(p=>p.kind!==kind||sweep([p],high,low).length)
      }
    }
    for(const k of keys)if(m.book[k]&&fixed?.book?.[k])m.book[k].score=fixed.book[k].score
    if(m.price&&!m.stale&&!gap&&generated-m.time<5*M)advance(m,snapshot.coins.BTC,{minutes:bars['1m']})
    m.issue={id:symbol+'-'+algorithmVersion+'-'+generated,time:generated,inputs:{
      price:m.time,ratio:m.ratioTime??null,depth:m.depth?.time??null,whales:m.whales?.at??null,loans:m.loans?.at??null,
      funding:m.funding?.time??null,...Object.fromEntries(Object.entries(interests).map(([k,v])=>[k,v.time??null])),
      ...Object.fromEntries(keys.map(k=>[k,m.bars[k].length?m.bars[k].at(-1).t+span[k]:null]))}}
    m.cascade=buildMap(m,generated)
    for(const key of keys){
      const r=m.book[key],d=selected(r)
      if(d?.ok)d.inputs={...m.issue.inputs,signal:d.at,signalRatio:d.version==='A'?d.ratioAt??null:null}
      if(!d?.ok||status(m,key,generated).reason){
        ledger.push({symbol,t:generated,layer:key,reason:status(m,key,generated).reason||'数据不够，不下结论'})
        continue
      }
      if(m.stale)continue
      if(!old||changed(r)||previous.fingerprint!==fingerprint||reset)log(m,key,false)
      else if(old.time!==m.time||old.price!==m.price)ledger.push({...delta(m,d,fingerprint),id:m.issue.id,inputs:m.issue.inputs})
    }
    // 首次报价以前的半根分钟不判分。之后的完整分钟按原始高低判，只有归档能确认。
    if(!fixed&&m.price){
      m.cursor=Math.ceil(m.time/M)*M
      fixed={...m}
    }
    next.checkpoints[symbol]=fixed&&checkpoint(fixed)
    next.saved[symbol]=saved.filter(item=>item.t>(fixed?.cursor??0))
    const sample={t:generated,meta:{interests,r:m.r,ratioTime:m.ratioTime,ratioSource:m.ratioSource,whales:m.whales,loans:m.loans,
      oiTime:m.oiTime,oiReady:m.oiReady,oiSource:m.oiSource,oiChange:m.oiChange,funding:m.funding}}
    if(changedOI)sample.estimates=m.points.filter(p=>contracts[p.kind])
    if(!old||m.whales?.at!==old.whales?.at||batchTime(m.loans)!==batchTime(old.loans))sample.points=m.points.filter(p=>!contracts[p.kind])
    if(sample.t>(fixed?.cursor??0)&&!next.saved[symbol].some(item=>item.t===sample.t))next.saved[symbol].push(sample)
  }
  ledger.sort((a,b)=>a.t-b.t)
  for(const row of ledger)row.algorithmVersion=algorithmVersion
  return {snapshot,ledger,next}
}
