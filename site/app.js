import {coins,H,M,span,layers,ALGORITHM_VERSION} from './config.js'
import {more} from './details.js'
import {loadInterest,loadDepth} from './interest.js'
import {advance,refreshInterest,selected,triggerBar,baseline,resumeMarket} from './engine.js'
import {tabs,quote,forecast} from './view.js'
import {stream,usdt,candles,leverage,minuteHistory} from './feed.js'
const list=Object.keys(coins)
const $=id=>document.getElementById(id)
const blank=s=>({symbol:s,bars:{},points:[],book:{},time:0,price:null})
const read=key=>{try{return JSON.parse(localStorage.getItem(key))}catch{return null}}
const save=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value))}catch{}}
const prior=read('last')
const cached=read('snapshot')
let snapshot=cached?.algorithmVersion===ALGORITHM_VERSION?cached:{algorithmVersion:ALGORITHM_VERSION,generated:0,coins:Object.fromEntries(list.map(s=>[s,blank(s)]))}
let symbol=list[0],layer='4h',open=null,loading=!snapshot.generated,dirty=false
const references={},display={},closed={},spikes={}
let lastSaved=0,pressed=false
function current(){return snapshot.coins[symbol]}
function render(){
  dirty=false
  const now=Date.now(),m=current()
  const offline=!navigator.onLine
  if(m.book?.['4h']?.a && now-m.ratioTime>=8*H)m.book['4h'].a=null
  const values={coins:tabs(symbol),quote:quote(m,now,offline),forecast:forecast(m,layer,open,now,loading,offline)}
  for(const [id,value] of Object.entries(values)){
    const node=$(id)
    if(node.__html===value||id==='forecast'&&pressed)continue
    const focus=node.contains(document.activeElement)?document.activeElement.dataset:null
    node.innerHTML=value
    node.__html=value
    if(focus)for(const name of ['layer','open','coin'])if(focus[name])node.querySelector('[data-'+name+'="'+focus[name]+'"]')?.focus({preventScroll:true})
  }
  more($('more'),snapshot,m,layer,prior?.[symbol],display[symbol],now)
  if(m.price&&now-lastSaved>10000)persist()
}
function schedule(){
  if(dirty)return
  dirty=true
  requestAnimationFrame(render)
}
function persist(){
  lastSaved=Date.now()
  if(!current().price)return
  save('snapshot',snapshot)
  save('last',Object.fromEntries(list.map(s=>[s,{price:snapshot.coins[s].price,time:snapshot.coins[s].time,
    book:Object.fromEntries(Object.entries(snapshot.coins[s].book).map(([k,r])=>[k,selected(r)?.direction]))}])))
}
// Keep the same tap target between finger down and finger up during busy markets.
$('forecast').addEventListener('pointerdown',()=>{pressed=true})
for(const event of ['pointerup','pointercancel','blur'])window.addEventListener(event,()=>{pressed=false;schedule()})
document.querySelector('main').addEventListener('click',e=>{
  const b=e.target.closest('button')
  if(!b)return
  const a=b.dataset
  if(a.coin||a.layer){symbol=a.coin||symbol;layer=a.layer||layer;open=null}
  else if(a.open)open=open===a.open?null:a.open
  else return
  render()
})
const floor=t=>Math.floor(t/M)*M
const paused={},buffer=[]
const currentDepth=s=>snapshot.coins[s].depth
let syncing,again=false
function compare(s){
  const m=snapshot.coins[s],other=references[s]
  if(m.price&&other&&Math.abs(m.time-other.time)<15000){
    m.spread=Math.abs(m.price/other.price-1)
    m.checked=other.time
  }else if(m.checked&&Date.now()-m.checked>60000)m.spread=null
}
function quoteTick(s,price,time,source){
  const m=snapshot.coins[s]
  if(time<m.time||!(price>0)||time>Date.now()+30000)return
  const base=closed[s],sigma=selected(m.book['4h'])?.sigma
  if(base&&time-base.t<4*M&&sigma&&Math.abs(Math.log(price/base.c))>3*sigma){
    spikes[s]??=time
    if(time-spikes[s]<2*M)return
  }else delete spikes[s]
  const old=m.price
  if(m.waiting){
    m.live={price,time,source}
    schedule()
    return
  }
  delete m.live
  Object.assign(m,{price,time,source,stale:false})
  if(!m.partial||m.partial.t!==floor(time))m.partial={t:floor(time),h:price,l:price}
  else {m.partial.h=Math.max(price,m.partial.h);m.partial.l=Math.min(price,m.partial.l)}
  compare(s)
  if(old!==price||!m.book[layer])advance(m,snapshot.coins.BTC,{web:true})
  if(!old&&!m.oiReady)synchronize(true)
  if(symbol===s)schedule()
}
function minute(s,bar){
  const m=snapshot.coins[s],end=bar.t+M
  if(!m.price||m.stale||m.waiting||bar.t<m.cursor)return
  if(bar.t>m.cursor||end%H===0){synchronize(true);return}
  const checked=triggerBar(m,bar)
  closed[s]=checked
  m.cursor=end
  const partial=m.partial?.t===bar.t?m.partial:null
  const high=partial&&checked.h<=partial.h?checked.c:checked.h
  const low=partial&&checked.l>=partial.l?checked.c:checked.l
  advance(m,snapshot.coins.BTC,{web:true,high,low,minuteEnd:end,minuteClose:checked.c})
  schedule()
}
function receive(event){
  if(syncing){buffer.push(event);return}
  const {s,price,time,source,bar}=event
  if(bar)minute(s,bar)
  else quoteTick(s,price,time,source)
}
async function readSnapshot(){
  const first=window.firstMarketData
  window.firstMarketData=null
  const response=await (first||fetch('latest.json',{cache:'no-cache',signal:AbortSignal.timeout(6500)}))
  if(!response?.ok)return
  const fresh=await response.json()
  if(fresh.algorithmVersion===ALGORITHM_VERSION&&fresh.generated>snapshot.generated&&list.every(s=>fresh.coins?.[s]?.book))return fresh
}
async function getSnapshot(force){
  const fresh=await readSnapshot().catch(()=>null)
  if(!fresh&&!force&&!list.some(s=>!snapshot.coins[s].oiReady||snapshot.coins[s].oiTime<Math.floor(Date.now()/H)*H))return
  const now=Date.now(),end=floor(now)
  const inputs={}
  const bases=Object.fromEntries(list.map(s=>{
    const current=snapshot.coins[s]
    return [s,fresh?baseline(current,fresh.coins[s]):current]
  }))
  const firstMinute=m=>Math.min(m.cursor??Infinity,floor(m.time))
  const earliest=Math.min(...Object.values(bases).filter(m=>m.time).map(firstMinute))
  await Promise.all(list.map(async s=>{
    const current=snapshot.coins[s]
    const base=bases[s]
    if(current.usdt?.time>(base.usdt?.time??0))base.usdt=current.usdt
    const bars={...base.bars}
    const hour=Math.floor(now/H)*H
    const reload=base.time&&(!base.oiReady||base.oiTime<hour)
    const start=Math.min(s==='BTC'?earliest:firstMinute(base),reload?hour:Infinity)
    const minutes=base.time?minuteHistory(s,start,now).catch(()=>[]):Promise.resolve([])
    await Promise.all(Object.keys(layers).map(async k=>{
      if(bars[k]?.at(-1)?.t+span[k]>=Math.floor(end/span[k])*span[k])return
      try{
        const rows=await candles(s,k,now,bars[k])
        if(rows.length&&rows.at(-1).t>(bars[k]?.at(-1)?.t??0))bars[k]=rows
      }catch{}
    }))
    const seed=[...(current.oiSamples??[]),...(base.oiSamples??[])]
    const pending=reload?loadInterest(s,bars['1h']??[],now,seed).catch(()=>null):null
    inputs[s]={base,bars,minutes:await minutes,now,interest:await pending}
  }))
  const next={}
  for(const s of list){
    const {base,bars,minutes}=inputs[s]
    const latest=minutes.findLast(b=>b.t<end)
    if(latest)closed[s]=latest
    if(!base.time)next[s]={...base,bars,cursor:end}
    else if(paused[s]||base.spread>.005||Math.abs((base.usdt?.price??1)-1)>.01)next[s]={...base,bars}
    else next[s]=resumeMarket({...inputs[s],btcBars:inputs.BTC.bars,btcMinutes:inputs.BTC.minutes})
    const loaded=base.time&&refreshInterest(next[s],inputs[s].interest,minutes,now)
    if(loaded&&next[s].time>=next[s].oiTime)advance(next[s],next.BTC,{web:true})
    if(currentDepth(s)?.time>(next[s].depth?.time??0))next[s].depth=currentDepth(s)
    next[s].stale=paused[s]??base.stale
    if(base.live&&!next[s].waiting&&!next[s].stale)buffer.push({...base.live,s})
  }
  snapshot={...(fresh||snapshot),coins:next}
  document.documentElement.dataset.revision=snapshot.revision??''
}
function synchronize(force=false){
  if(syncing){again||=force;return syncing}
  syncing=getSnapshot(force).finally(()=>{
    syncing=null
    loading=false
    // 暂存期间只消费一次。过期分钟和早于回放游标的成交会被各自的处理器拒绝。
    const queue=buffer.splice(0).sort((a,b)=>a.time-b.time||Number(!!b.bar)-Number(!!a.bar))
    for(const e of queue)receive(e)
    schedule()
    if(again){again=false;synchronize(true)}
  })
  return syncing
}
async function checkDollar(){
  try{
    const tick=await usdt()
    for(const s of list)snapshot.coins[s].usdt=tick
    schedule()
  }catch{}
}
async function extras(){
  await Promise.all(list.map(async s=>{
    const [stats,depth]=await Promise.all([leverage(s),loadDepth(s)])
    display[s]=stats
    if(depth&&depth.time>(currentDepth(s)?.time??0))snapshot.coins[s].depth=depth
  }))
  schedule()
}
function start(){
  render()
  if('serviceWorker' in navigator){
    const updating=!!navigator.serviceWorker.controller
    if(updating)navigator.serviceWorker.addEventListener('controllerchange',()=>location.reload(),{once:true})
    navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).catch(()=>{})
  }
  synchronize(true)
  stream((s,price,time,source)=>receive({s,price,time,source}),(s,tick)=>{
    references[s]=tick
    const m=snapshot.coins[s],disagreed=m.spread>.005
    compare(s)
    if(disagreed&&m.spread<=.005&&!m.stale)synchronize(true)
    schedule()
  },(s,bar)=>receive({s,bar,time:bar.t+M}),(s,stale)=>{
    const resume=paused[s]&&!stale
    paused[s]=stale
    snapshot.coins[s].stale=stale
    if(resume)synchronize(true)
    schedule()
  })
  checkDollar()
  setTimeout(extras,1500)
  setInterval(checkDollar,30000)
  setInterval(extras,60000)
  setInterval(()=>synchronize(),3*M)
  setInterval(()=>{
    if(!document.hidden&&list.some(s=>{
      const m=snapshot.coins[s]
      return !m.stale&&(m.waiting||m.cursor<floor(Date.now()-10000))
    }))synchronize(true)
  },15000)
  setInterval(schedule,5000)
  window.addEventListener('pagehide',persist)
  window.addEventListener('online',()=>synchronize(true))
  window.addEventListener('offline',schedule)
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){synchronize(true);checkDollar()}})
}
start()
