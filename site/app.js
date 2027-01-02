import {coins,M,H,ALGORITHM_VERSION} from './config.js'
import {nav,quote,forecast} from './view.js'
import {more} from './details.js'
import {pollSnapshot} from './refresh.js'
import {stream,minuteHistory} from './feed.js'
import {mobileBreakouts} from './risk.js'

const get=id=>document.getElementById(id)
let symbol='BTC',layer='4h',snapshot,risk,refresh,busy=false,scheduled=false
const live={BTC:{},ETH:{}},references={}
function render(){
  scheduled=false
  const now=Date.now(),m=snapshot?.coins[symbol]
  const key=symbol+layer
  if(get('coins').dataset.key!==key){
    get('coins').innerHTML=nav(symbol,layer)
    get('coins').dataset.key=key
  }
  if(!m)return
  const tick=live[symbol]
  get('quote').innerHTML=quote(m,now,!navigator.onLine,tick)
  const view=get('forecast')
  const html=forecast(m,layer,get('steps')?.open,now,tick,risk)
  if(html!==view.content){
    view.innerHTML=html
    view.content=html
  }
  more(get('more'),snapshot,m,layer,risk,now,refresh)
}
function schedule(){
  if(!scheduled&&!document.hidden){scheduled=true;setTimeout(render,180)}
}
get('coins').onclick=e=>{
  const b=e.target.closest('button')
  if(!b)return
  symbol=b.dataset.coin??symbol
  layer=b.dataset.layer??layer
  render()
}
get('forecast').onclick=e=>{
  if(e.target.closest('[data-news]')){
    get('more-news').open=true
    get('more-news').scrollIntoView({behavior:'smooth',block:'start'})
  }
}
function observe(tick,h,l){
  tick.h=Math.max(h,tick.h??h)
  tick.l=Math.min(l,tick.l??l)
}
function trade(s,price,time){
  const ref=references[s],tick=live[s]
  if(time<(tick.time??0)||ref&&Math.abs(time-ref.time)<M&&Math.abs(price/ref.price-1)>.005)return
  Object.assign(tick,{price,time})
  observe(tick,price,price)
  if(symbol===s)schedule()
}
async function catchUp(m,now){
  const tick=live[m.symbol]
  const from=tick.cursor
  if(!from||from>now||now-from>24*H)return
  const bars=await minuteHistory(m.symbol,from,now).catch(()=>[])
  if(live[m.symbol]!==tick)return
  for(const row of bars){
    if(row.t<from||row.t>now)continue
    if(row.t<m.time){
      if(row.t+M<=now)observe(tick,row.c,row.c)
    }else observe(tick,row.h,row.l)
    if(row.t===tick.cursor&&row.t+M<=now)tick.cursor+=M
  }
}
function accept(data){
  if(data?.algorithmVersion!==ALGORITHM_VERSION||!Object.keys(coins).every(s=>data.coins?.[s]?.issue)||
    !Number.isFinite(data.generated)||data===snapshot||data.generated<(snapshot?.generated??0))return
  if(data.generated===snapshot?.generated){
    // 同一批次只更新来源数据。保留当时锁定的方向、题目、分钟游标和盘中触及。
    for(const [s,m] of Object.entries(snapshot.coins)){
      const next=data.coins[s]
      if(next.issue.id!==m.issue.id)continue
      for(const key of ['cascade','points','depths','interests','whales','loans','funding'])m[key]=next[key]
      m.extras={...m.extras,liquidations:next.extras?.liquidations}
    }
    render()
    return
  }
  snapshot=data
  const later=risk?.breakAt>data.risk?.breakAt
  risk=later?{...data.risk,breakAt:risk.breakAt,breakSource:risk.breakSource,
    alerts:[...data.risk.alerts.filter(a=>a.kind!=='break'),...risk.alerts.filter(a=>a.kind==='break')]}:data.risk
  for(const [s,m] of Object.entries(data.coins)){
    const current=live[s]
    const {time,price}=current.time>m.time?current:m
    live[s]={time,price,cursor:Math.floor(m.time/M)*M,h:Math.max(price,m.price),l:Math.min(price,m.price)}
  }
  document.documentElement.dataset.revision=data.revision
  document.documentElement.dataset.generated=data.generated
  render()
}
async function sync(initial=false){
  if(busy||document.hidden)return
  busy=true
  try{
    let data
    if(initial){
      const response=await window.firstMarketData.catch(()=>null)
      if(response?.ok)data=await response.json().catch(()=>null)
    }else{
      const result=await pollSnapshot(snapshot).catch(()=>null)
      data=result?.snapshot
      refresh={at:Date.now(),bytes:result?.bytes,failed:!data}
    }
    if(data&&data!==snapshot){
      accept(data)
      if(snapshot)try{localStorage.setItem('market6',JSON.stringify(snapshot))}catch{}
    }
    if(!snapshot)try{accept(JSON.parse(localStorage.getItem('market6')))}catch{}
    if(!snapshot){
      get('forecast').innerHTML='<div class="empty">数据不够，不下结论。等待云端快照。</div>'
      return
    }
    const now=Date.now()
    // 慢的补线请求不占下一分钟的来源检查。
    const previous=risk
    mobileBreakouts(now,previous).then(x=>{if(risk===previous){risk=x;schedule()}})
    for(const m of Object.values(snapshot.coins))catchUp(m,now).then(schedule)
  }finally{busy=false;schedule()}
}
render()
sync(true)
stream(trade,(s,ref)=>{references[s]=ref},(s,bar)=>{
  if(bar.t>=snapshot?.coins[s].time)observe(live[s],bar.h,bar.l)
  schedule()
})
setInterval(schedule,5000)
setInterval(()=>sync(),M)
window.addEventListener('online',()=>sync())
document.addEventListener('visibilitychange',()=>{if(!document.hidden){render();sync()}})
if('serviceWorker' in navigator){
  if(navigator.serviceWorker.controller)navigator.serviceWorker.addEventListener('controllerchange',()=>location.reload(),{once:true})
  navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).catch(()=>{})
}
