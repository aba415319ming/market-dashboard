import {calculate,sweep} from './rules.js'
import {H,M,span,layers,number,pct} from './config.js'

export function status(state,layer,now) {
  const bar=state?.bars?.[layer]?.at(-1)
  const latest=Math.floor(now/span[layer])*span[layer]
  const missed=bar?(latest-bar.t)/span[layer]-1:Infinity
  const lag=missed>0?now-latest+(missed-1)*span[layer]:0
  const age=now-(state?.time||0)
  const reason=state?.spread>.005?'几家对不上':
    Math.abs((state?.usdt?.price??1)-1)>.01?'USDT 偏离美元超过 1%':
    !state?.price||age>=5*M?'现价中断':missed>=2?'K 线缺失':''
  const warnings=[]
  if(lag>=30*M)warnings.push('K 线晚了 '+Math.floor(lag/M)+' 分')
  if(layer==='4h' && !hasRank(state,now))warnings.push('缺多空人数，用乙')
  return {reason,warnings,old:age>=M}
}
const hasRank=(market,now)=>Number.isFinite(market?.r)&&now-market.ratioTime<8*H&&market.ratioTime<=now
export function selected(record) {
  return record?.a?.version==='A' && record?.score?.version!=='B'?record.a:record?.b
}
export function update(state,btc,layer,{high,low,confirm,web=false}={}) {
  const {symbol,price,time,bars,points}=state
  const old=state.book[layer]??{}
  const args={symbol,price,time,layer,bars:bars[layer],daily:bars['1d'],btcBars:btc?.bars[layer],btcPrice:btc?.price,
    high,low,confirm,points}
  const b=calculate({...args,version:'B',previous:old.b})
  const a=layer==='4h' && hasRank(state,time)?calculate({...args,version:'A',rank:state.r,previous:old.a}):null
  const next={a,b,score:old.score}
  const d=selected(next)
  if(!d?.ok){state.book[layer]=next;return d}
  next.web=web&&(d.event!=='tick'||old.web)
  const before=selected(old)
  next.changed=d.event==='tick'?old.changed:d.rows.map((r,i)=>!!before?.ok&&!!r.side&&r.price!==before.rows[i].price)
  state.book[layer]=next
  return d
}
export function advance(state,btc,opts={}) {
  if(!state?.price)return
  const {high=state.price,low=state.price}=opts
  if(state.spread>.005||Math.abs((state.usdt?.price??1)-1)>.01)return
  state.points=sweep((state.points??[]).filter(p=>p.kind==='estimate'||state.time-(p.kind==='whale'?state.whales:state.loans)?.at<4*H),high,low)
  for(const layer of Object.keys(layers)) {
    if(status(state,layer,state.time).reason)continue
    const closed=opts.minuteEnd && opts.minuteEnd%(span[layer]/(layer==='1d'?6:4))===0
    update(state,btc,layer,{high,low,confirm:closed?(opts.minuteClose??state.price):null,web:opts.web})
  }
}
export function reasons(d,m){
  const good=[],bad=[]
  function add(sign,text){
    if(sign)(Math.sign(sign)===d.direction?good:bad).push(text)
  }
  add(d.m,'涨跌势头 '+number(d.m,2)+(d.m>0?'，近来在涨':'，近来在跌'))
  if(d.r!=null)add(.5-d.r,'多空人数比排在 '+pct(d.r)+(d.r>.5?'，做多的人较挤':'，做多的人较少'))
  const rate=m.funding?.rate
  if(Number.isFinite(rate))add(-rate,'资金费率 '+pct(rate,4,true)+(rate>0?'，多方付钱':'，空方付钱'))
  if(Number.isFinite(m.oiChange)&&m.oiChange>0)add(d.m,'持仓增加 '+pct(m.oiChange,2)+'，钱在跟着走势进场')
  for(const loan of [false,true]){
    const a=[0,0]
    for(const p of m.points||[])if((p.kind==='loan')===loan&&Math.abs(Math.log(p.price/d.price))<=4.5*d.sigma)a[p.side===1?0:1]+=p.usd
    if(a[0]!==a[1])add(a[0]-a[1],(a[0]>a[1]?'上方':'下方')+(loan?'借贷清算':'强平')+'多 '+number(Math.abs(a[0]-a[1])/1e4)+' 万美元')
  }
  return {good:good.slice(0,3),bad:bad.slice(0,3)}
}
