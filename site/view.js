import {nextTouch} from './rules.js'
import {mapFor,esc,money,pileText,freshness} from './cascade.js'
import {historyText} from './records.js'
import {aftershock,backtestText} from './outlook.js'
import {coins,time,jst,number,priceText,pct,duration,routeNames,rowNames,sideLabel,layers} from './config.js'
import {selected,status,reasons,firstTouchNote} from './engine.js'
export const color=d=>d>0?'up':d<0?'down':''
export const arrow=d=>d>0?'↑':d<0?'↓':''
export const chevron='<i class="chevron" aria-hidden="true"></i>'
const icon=path=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>'
const history=icon('M3 11a9 9 0 1 1 2 7 M3 5v6h6 M12 7v5l3 2')
export const logo=s=>s==='ETH'?'<span class="coin eth"><svg width="12" height="17" viewBox="0 0 20 32" fill="white"><path d="M10 0 0 16l10 5 10-5zM0 18l10 14 10-14-10 6z"/></svg></span>':'<span class="coin">₿</span>'
export const tabs=symbol=>Object.keys(coins).map(s=>'<button data-coin="'+s+'" aria-pressed="'+(s===symbol)+'">'+logo(s)+s+'</button>').join('')
export function quote(m,now,offline){
  if(m.waiting&&m.live)m={...m,...m.live,waiting:false}
  if(!m.time||!m.price)return '<strong>—</strong><small>币安永续 · 没取到</small>'
  const old=m.stale||m.waiting||now-m.time>=60_000
  return '<strong>'+priceText(m.price,m.symbol)+'</strong><small class="'+(old?'warn':'')+'">'+(offline?'离线 · ':old?'上次 ':'')+ '币安永续 · '+time(m.time)+'</small>'
}
function directionDetail(d){
  const {good,bad}=reasons(d)
  const routes=d.routes.map(v=>v===null?null:Math.floor(v*100))
  if(!routes.includes(null)){
    const remainder=100-routes.reduce((a,b)=>a+b,0)
    const order=[0,1,2,3].sort((a,b)=>(d.routes[b]*100-routes[b])-(d.routes[a]*100-routes[a]))
    for(let i=0;i<remainder;i++)routes[order[i]]++
  }
  return '<div class="routes">'+routes.map((v,i)=>'<span>'+routeNames[i]+'<b>'+(v==null?'—':v+'%')+'</b></span>').join('')+'</div>'+
    '<p>两边第一步都没碰到 '+pct(d.miss,2)+'。当前界限为 '+number(d.bounds[0])+' 和 '+number(d.bounds[1])+'。已碰未确认时用下一档。</p>'+(!d.direction?'<p>只按价位远近计算，未计为一次方向判断。</p>':
    [['支持',good],['反对',bad]].map(([name,arr])=>'<p><b>'+name+'</b>　'+(arr.length?arr.map(esc).join('<br>'):'暂无可用数据')+'</p>').join('')+
    '<p>版本'+(d.version==='A'?'甲，势头加多空人数':'乙，只看价格势头')+'。强平和清算只用来选价位。</p>')
}
export const signalText=d=>d.direction?arrow(d.direction)+' '+sideLabel(d.direction)+' '+pct(d.probability):d.layer==='4h'?'看不出方向':'只看远近'
export const invalidText=d=>d.direction?(d.direction>0?'跌到 ':'涨到 ')+number(d.invalid)+'，这次判断作废':'没有方向判断，不设作废价'
export const turnText=d=>(d.phase.side>0?'跌到 ':'涨到 ')+priceText(d.phase.turn,d.symbol)+'，这一段算走完'
export const rangeText=r=>r.near?number(r.near)+'–'+number(r.end):''
export const switchText=r=>r.switched?time(r.switched.time)+' 从 '+number(r.switched.from)+' 换成 '+number(r.switched.to):''
export function movementText(d) {
  if(!d.movement)return ''
  return time(d.movement.time)+' 未换档，'+(d.movement.repriced?'方向或波动重算':'现价变动')
}
export function phaseText(d) {
  const p=d.phase,up=p.side>0
  return (up?'涨':'跌')+'段从 '+jst(p.start)+' 的 '+priceText(p.origin,d.symbol)+' 开始，'+(up?'最高':'最低')+'到 '+priceText(p.extreme,d.symbol)+'。'+
    (up?'跌破':'涨破')+'掉头价 '+priceText(p.turn,d.symbol)+'，才算这一段'+(up?'涨':'跌')+'完。碰到就换段。'
}
function explain(d,r,i){
  const opposite=d.rows.find(row=>row.side===-r.side&&row.price===d.bounds[r.side>0?1:0])??d.rows[r.side>0?5:3],next=d.rows[i-r.side]
  const parts=[]
  if(d.direction&&r.step===1&&r.side!==d.direction&&r.probability>.5)
    parts.push('这一格近，所以先碰到的可能大。方向比的是上下同样远的两点。')
  parts.push('只看远近时去掉方向影响。第一步碰到还没确认，先用下一步作界限。')
  if(r.switched)parts.push(switchText(r)+'。')
  if(r.step===1&&d.movement)parts.push(movementText(d)+'。')
  if(opposite.switched)parts.push('另一边第一步在 '+switchText(opposite)+'。')
  parts.push(esc(r.source)+' · '+jst(r.pickedAt)+' 定价。')
  if(r.kind)parts.push(...[['estimate','合约估算'],['whale','链上大户'],['loan','借贷清算']].map(([k,label])=>
    label+' '+(Number.isFinite(r.amounts[k])?money(r.amounts[k])+' 美元 · '+jst(r.sources?.[k]):'没算')))
  parts.push((r.step<3?'冲破看 '+number(next.price):'冲破后重算下一档')+'，冲不破看另一边第一步 '+number(opposite.price)+'。')
  parts.push('限 '+duration(30,d.layer)+'，先到这里，且没先到另一边第一步。')
  return parts.map(p=>'<p>'+p+'</p>').join('')
}
export function forecast(m,layer,open,now,loading=false,offline=false) {
  const record=m.book?.[layer],d=selected(record)
  const health=status(m,layer,now)
  const fatal=health.reason||!d?.ok
  const other=k=>status(m,k,now).reason?null:selected(m.book[k])?.direction
  const nav='<nav id="layers" aria-label="选择层级">'+Object.entries(layers).map(([k,name])=>
    '<button data-layer="'+k+'" aria-pressed="'+(layer===k)+'">'+name+' <span class="'+color(other(k))+'">'+(arrow(other(k))||'—')+'</span></button>').join('')+'</nav>'
  if(fatal){
    if(loading)return '<div class="empty" role="status">正在读取行情…</div>'
    const switcher=m.time?'<div class="dir"><b>'+layers[layer]+'层数据不够</b>'+nav+'</div>':''
    const since=m.snapshotAt?' · 数据停在 '+jst(m.snapshotAt):''
    return switcher+'<div class="empty" role="status">数据不够，不下结论<small>'+esc(health.reason||'K 线不足或波动为零')+since+'</small></div>'
  }
  const detail=(key,fn)=>open===key?'<div class="detail">'+fn()+'</div>':''
  const disclosure=key=>' data-open="'+key+'" aria-expanded="'+(key===open)+'"'
  const last=record.score?.selected?.last??[]
  const map=mapFor(m,now),stamp=freshness(m,now,map)
  const flags=[firstTouchNote(d),movementText(d),m.waiting?'分钟线未补齐，保留上次判断':'',
    d.lastBar?.source?.includes('换算')?'K 线换算':'',offline?'断网 · '+time(m.time):'',...health.warnings].filter(Boolean)
  const turn=d.phase.side>0?d.rows[0]:d.rows[8]
  const direction=d.phase.side>0?'反弹':'下跌'
  const touch=nextTouch(d)
  const route=(r,i)=>'<div class="chance"><span class="'+color(r.side)+'">'+(i?'或先到':'先到')+(r.side>0?'上面':'下面')+'</span>'+
    '<b>'+number(r.price)+'</b>'+(d.direction?'<b>'+pct(r.probability)+'</b>':'')+'<span>只看远近 '+pct(r.neutral)+'</span></div>'
  const pile=(series,side)=>{
    const p=series.piles[0],ref=aftershock(m.symbol,side,p?.price)
    return '<div class="pile"><b class="'+color(side)+'">'+(side<0?'往下':'往上')+'</b><div><strong>'+pileText(p,m.symbol)+'</strong><small>'+ref.brief+'</small></div></div>'
  }
  let html='<div id="overview"><div class="dir"><button id="direction"'+disclosure('direction')+'><span class="'+color(d.direction)+'">'+signalText(d)+'</span><small>'+(d.direction?'历史样本':'六步价位')+'</small></button>'+nav+'</div>'+
    detail('direction',()=>directionDetail(d)+'<p>方向判断时间 '+jst(d.at)+'。中层依据历史样本，详见战绩。</p>')+
    '<button class="phase"'+disclosure('invalid')+'><span class="phase-title"><strong>'+direction+'还没走完</strong><span>估计停在 <b>'+number(turn.price)+'</b></span></span>'+
      '<span class="turn">'+turnText(d)+'</span><small class="invalid">'+invalidText(d)+'</small></button>'+
    detail('invalid',()=>'<p>'+phaseText(d)+'</p>'+[d.rows[0],d.rows[8]].map(r=>'<p>阶段'+(r.side>0?'顶':'底')+' '+number(r.price)+'，中间范围 '+rangeText(r)+'，'+(r.side===turn.side?'续创新极值':'先掉头')+'的机会 '+pct(r.probability)+'。</p>').join('')+
      (d.direction?'<p>判断作废价最初离现价两倍波动，每根 K 线收盘时只往现价收。碰到就重算。</p>':''))+
    '<div class="chances">'+(touch.length?touch.map(route).join(''):'还没有可用的界限')+
      (flags.length?'<small>'+flags.join(' · ')+'</small>':'')+'</div>'+
    '<div class="bursts"><div class="cap">连环强平 · 第一堆 <span>从爆完那小时收盘算涨跌</span></div>'+
      pile(map.down,-1)+pile(map.up,1)+'</div>'+
    '<div class="stamp'+(stamp.includes('停在')||stamp.includes('旧了')?' warn':'')+'">'+esc(stamp)+'</div></div>'+
    '<div class="grid labels"><span>六步</span><span>价位</span><span>距现价</span><span>'+(d.direction?'概率 / ':'')+'只看远近</span><span>大约多久</span></div>'
  html+=d.rows.map((r,i)=>{
    if(!r.step||r.step>3)return ''
    const k='row'+i,note=switchText(r)
    return '<button class="grid level'+(note?' changed':'')+'"'+disclosure(k)+'>'+
      '<span class="name '+color(r.side)+'"><i>'+arrow(r.side)+'</i>'+rowNames[i]+'</span>'+
      '<span class="price">'+number(r.price)+'</span><span class="'+color(r.side)+'">'+pct(r.change,1,true)+'</span>'+
      (r.touched?'<span class="wait">已碰到，等确认</span>':'<b>'+(d.direction?pct(r.probability)+'<small class="neutral"> / '+pct(r.neutral)+'</small>':pct(r.neutral))+'</b><span class="eta">'+duration(r.units,layer)+'</span>')+
      (note?'<small class="switch">'+note+'</small>':'')+'</button>'+detail(k,()=>explain(d,r,i))
  }).join('')
  html+='<button class="line"'+disclosure('history')+'>'+history+(last.length?'<span>'+layers[layer]+'层最近 '+last.length+' 次，对了 <b>'+last.reduce((a,b)=>a+b,0)+'</b> 次</span>':'<span>'+layers[layer]+'层'+(layer==='4h'?'还没有判完的':'不判方向')+' · 战绩与回放</span>')+chevron+'</button>'+
    detail('history',()=>historyText(record,m,layer)+backtestText())
  return html
}
