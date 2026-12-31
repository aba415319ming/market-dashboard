import {coins,H,M,span} from './config.js'
import {more} from './details.js'
import {advance,selected} from './engine.js'
import {filterSpike} from './rules.js'
import {tabs,quote,forecast} from './view.js'
import {stream,usdt,candles,leverage} from './feed.js'
const list=Object.keys(coins)
const $=id=>document.getElementById(id)
const blank=s=>({symbol:s,bars:{},points:[],book:{},time:0,price:null})
const read=key=>{try{return JSON.parse(localStorage.getItem(key))}catch{return null}}
const save=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value))}catch{}}
const prior=read('last')
let snapshot=read('snapshot')||{generated:0,coins:Object.fromEntries(list.map(s=>[s,blank(s)]))}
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
function compare(s){
  const m=snapshot.coins[s],other=references[s]
  if(m.price&&other&&Math.abs(m.time-other.time)<15000){
    m.spread=m.source.includes('OKX')?null:Math.abs(m.price/other.price-1)
    m.checked=other.time
  }else if(m.checked&&Date.now()-m.checked>60000)m.spread=null
}
function quoteTick(s,price,time,source){
  const m=snapshot.coins[s]
  if(!(time>=m.time)||!(price>0)||time>Date.now()+30000)return
  const base=closed[s],sigma=selected(m.book['4h'])?.sigma
  if(base&&time-base.t<4*M&&sigma&&Math.abs(Math.log(price/base.c))>3*sigma){
    spikes[s]??=time
    if(time-spikes[s]<2*M)return
  }else delete spikes[s]
  const old=m.price
  Object.assign(m,{price,time,source})
  compare(s)
  if(old!==price||!m.book[layer])advance(m,snapshot.coins.BTC,{web:true})
  if(symbol===s)schedule()
}
function minute(s,bar){
  const m=snapshot.coins[s]
  if(!m.price||Date.now()-bar.t>2*M)return
  const end=bar.t+M
  if(spikes[s]&&end-spikes[s]<2*M)return
  const checked=filterSpike(closed[s]?.c,bar,[],selected(m.book['4h'])?.sigma)
  closed[s]=checked
  if(end%H===0)refreshBars()
  advance(m,snapshot.coins.BTC,{web:true,high:checked.h,low:checked.l,minuteEnd:end,minuteClose:checked.c})
  schedule()
}
async function refreshBars(){
  const now=Date.now()
  await Promise.all(list.flatMap(s=>['4h','1h','1d'].map(async k=>{
    const m=snapshot.coins[s]
    if(m.bars[k]?.at(-1)?.t+span[k]>=Math.floor(now/span[k])*span[k])return
    try{
      const rows=await candles(s,k,now)
      if(rows.length>=181&&rows.at(-1).t>=(m.bars[k]?.at(-1)?.t||0))m.bars[k]=rows
      if(m.price&&(!m.book[k]||s==='BTC'))advance(m,snapshot.coins.BTC,{web:true})
      schedule()
    }catch{}
  })))
  for(const s of list)advance(snapshot.coins[s],snapshot.coins.BTC,{web:true})
  loading=false
  schedule()
}
async function getSnapshot(){
  try{
    const first=window.firstMarketData
    window.firstMarketData=null
    const response=await (first||fetch('latest.json',{cache:'no-cache',signal:AbortSignal.timeout(6500)}))
    if(!response?.ok)return
    const fresh=await response.json()
    if(!(fresh.generated>snapshot.generated)||!list.every(s=>fresh.coins?.[s]?.book))return
    const previous=snapshot
    snapshot=fresh
    for(const s of list){
      const m=previous.coins[s],received=snapshot.coins[s]
      if(m.usdt?.time>(received.usdt?.time??0))received.usdt=m.usdt
      if(m.time>snapshot.coins[s].time)quoteTick(s,m.price,m.time,m.source)
    }
    loading=false
    schedule()
  }catch{}
}
async function checkDollar(){
  try{
    const tick=await usdt()
    for(const s of list)snapshot.coins[s].usdt=tick
    schedule()
  }catch{}
}
async function extras(){
  for(const s of list)display[s]=await leverage(s)
}
function start(){
  render()
  if('serviceWorker' in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js').catch(()=>{}))
  stream(quoteTick,(s,tick)=>{
    references[s]=tick
    const m=snapshot.coins[s],paused=m.spread>.005
    compare(s)
    if(paused&&m.spread<=.005)advance(m,snapshot.coins.BTC,{web:true})
    schedule()
  },minute)
  getSnapshot()
  refreshBars()
  checkDollar()
  setTimeout(extras,1500)
  setInterval(checkDollar,30000)
  setInterval(refreshBars,60000)
  setInterval(extras,60000)
  setInterval(getSnapshot,3*M)
  setInterval(schedule,5000)
  window.addEventListener('pagehide',persist)
  window.addEventListener('online',()=>{getSnapshot();refreshBars()})
  window.addEventListener('offline',schedule)
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){getSnapshot();refreshBars();checkDollar()}})
}
start()
