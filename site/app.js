import {coins,H,M,span} from './config.js'
import {more} from './details.js'
import {advance} from './engine.js'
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
const references={},display={}
let lastSaved=0
function current(){return snapshot.coins[symbol]}
function render(){
  dirty=false
  const now=Date.now(),m=current()
  const offline=!navigator.onLine
  if(m.book?.['4h']?.a && now-m.ratioTime>=8*H)m.book['4h'].a=null
  const values={coins:tabs(symbol),quote:quote(m,now,offline),forecast:forecast(m,layer,open,now,loading,offline)}
  for(const [id,value] of Object.entries(values)){
    const node=$(id)
    if(node.__html===value)continue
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
    book:Object.fromEntries(Object.entries(snapshot.coins[s].book).map(([k,r])=>[k,(r.a||r.b)?.direction]))}])))
}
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
  advance(m,snapshot.coins.BTC,{web:true,high:bar.h,low:bar.l,minuteEnd:end})
  if(end%H===0)refreshBars()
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
      if(m.price)advance(m,snapshot.coins.BTC,{web:true})
      schedule()
    }catch{}
  })))
  for(const s of list)advance(snapshot.coins[s],snapshot.coins.BTC,{web:true})
  loading=false
  schedule()
}
async function getSnapshot(){
  try{
    const response=await fetch('latest.json',{cache:'no-cache',signal:AbortSignal.timeout(5500)})
    if(!response.ok)return
    const fresh=await response.json()
    if(!(fresh.generated>snapshot.generated)||!list.every(s=>fresh.coins?.[s]?.book))return
    const previous=snapshot
    snapshot=fresh
    for(const s of list){
      const m=previous.coins[s]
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
  stream(quoteTick,(s,tick)=>{references[s]=tick;compare(s);schedule()},minute)
  getSnapshot()
  refreshBars()
  checkDollar()
  extras()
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
