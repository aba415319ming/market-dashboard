import {coins,time,jst,number,priceText,pct,duration,routeNames,rowNames,sideLabel,layers} from './config.js'
import {selected,status,reasons,firstTouchNote} from './engine.js'
export const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
export const color=d=>d>0?'up':d<0?'down':''
export const arrow=d=>d>0?'↑':d<0?'↓':''
export const money=x=>!Number.isFinite(x)?'没取到':x>=1e8?number(x/1e8,2)+' 亿':x>=1e4?number(x/1e4,1)+' 万':number(x)
export const chevron='<i class="chevron" aria-hidden="true"></i>'
const icon=path=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>'
const shield=icon('M12 2L3 6v6q1 6 9 10 8-4 9-10V6L12 2z M12 8v5 M12 16v.1')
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
function explain(d,r,i,m){
  if(!r.side)return esc(m.source)+' · '+time(m.time)+'。现价每次变化，重新计算距离、概率和时间。'
  if(r.step===4){
    const active=d.phase.side===r.side
    return '<p>'+phaseText(d)+'</p><p>'+(active?'这一段再创'+(r.side>0?'新高':'新低'):'先掉头，再估计下一段停在哪')+
      '。概率指'+(active?'先刷新本段极值':'先掉头')+'的机会。大字是中间价，小字是 75% 到 25% 的价位范围，未必在第三步之外。用时按到中间价估算。</p>'
  }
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
export const honesty=[
  '历史回放不计入上线战绩。日本时间 2020-01-01 09:00 至 2026-12-31 09:00 前，跳过两段保留期。BTC 和 ETH 合计，乙版按本层收盘判断，先走完上下两倍波动的一边结算，同小时两边都到用分钟线分先后。',
  '每次按目标价成交，双边共扣 32 基点和持有期间的资金费。早期缺结算标记价时按币安同一合约 8 小时标记线的开盘价估计。100 基点等于 1%。',
  '小层 3,719 次，对 53.13%，每次净 −20.49 基点。只看远近，不够付手续费。',
  '中层 1,061 次，对 57.78%，每次净 +57.94 基点。大层 151 次，对 58.28%，每次净 +257.82 基点。',
  '2023-01-06 09:00 至 2025-06-28 09:00 前，三层都亏。每次净收益小层 −24.25、中层 −4.57、大层 −71.81 基点。权重参考了这段历史，回放不能代替后续实绩。',
  '另用第 3 版逐分钟复算。2026-09-01 09:00 至 2026-12-30 09:00 前，两币三层合计，一直看多对了 147/357 次（41.18%）。触到六步中估算强平最厚的一档后，从下一分钟比较顺向和反向各半倍波动，继续走的有 51/116 次（43.97%）。不计同分钟两边都到或未判完的样本。'
].map(line=>'<p>'+line+'</p>').join('')
export function historyText(record){
  const score=record?.score?.selected
  return '<p>归档确认 '+(score?.count||0)+' 次，对 '+(score?.wins||0)+' 次，判不出 '+(score?.unresolved||0)+' 次。未归档的记「暂」，不计入正确率。</p><p>偏上持有、偏下空仓 '+pct(score?.returnRate,2,true)+'，一直持有 '+pct(score?.holdRate,2,true)+'。每次换手扣 0.1%。</p>'+
    (score?.rows?'<p>各行命中　'+score.rows.map((v,i)=>['顶','↑三','↑二','↑一','现价','↓一','↓二','↓三','底'][i]+' '+v.hits+'/'+v.count).join('　')+'</p>':'')+
    (record?.a?'<p>甲乙已配对 '+(record.score?.pairs||0)+' 次，统计量 '+number(record.score?.t,2)+'。</p>':'')+honesty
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
    const switcher=Object.keys(layers).some(k=>other(k)!=null)?'<div class="dir"><b>'+layers[layer]+'层数据不够</b>'+nav+'</div>':''
    return switcher+'<div class="empty" role="status">数据不够，不下结论<small>'+esc(health.reason||'K 线不足或波动为零')+'</small></div>'
  }
  const detail=(key,fn)=>open===key?'<div class="detail">'+fn()+'</div>':''
  const disclosure=key=>' data-open="'+key+'" aria-expanded="'+(key===open)+'"'
  const last=record.score?.selected?.last??[]
  const flags=[]
  if(d.direction&&d.probability<.52)flags.push('几乎对半')
  if(m.snapshotAt&&now-m.snapshotAt>4500000)flags.push('数据停在 '+time(m.snapshotAt))
  if(firstTouchNote(d))flags.push(firstTouchNote(d))
  if(m.waiting)flags.push('分钟线未补齐，保留上次判断')
  if(record.web)flags.push('网页算的')
  if(d.lastBar?.source?.includes('换算'))flags.push('K 线换算')
  if(offline)flags.push('断网 · '+time(m.time))
  flags.push(...health.warnings)
  let html='<div class="dir"><button id="direction"'+disclosure('direction')+'><span class="'+color(d.direction)+'">'+signalText(d)+'</span><small>'+time(d.at)+' 算</small></button>'+nav+'</div>'+
    '<div class="note'+(flags.join(" ").length>27?" long":"")+'">'+flags.map(f=>'<span>'+f+'</span>').join('')+'</div>'+detail('direction',()=>directionDetail(d))+
    '<div class="grid labels"><span>阶段</span><span>价位</span><span>距现价</span><span>概率 / 只看远近</span><span>大约多久</span></div>'
  html+=d.rows.map((r,i)=>{
    const k='row'+i
    const note=switchText(r)||(i===4&&movementText(d))
    const price=r.side?number(r.price):priceText(r.price,m.symbol)
    return '<button class="grid level '+(r.end?'edge':r.side?'':'current')+(note?' changed':'')+'"'+disclosure(k)+'>'+
      '<span class="name '+color(r.side)+'"><i>'+arrow(r.side)+'</i>'+rowNames[i]+'</span>'+
      '<span class="price">'+price+(r.near?'<small>'+rangeText(r)+'</small>':'')+'</span>'+
      '<span class="'+color(r.side)+'">'+pct(r.change,r.side?1:0,true)+'</span>'+
      (r.touched?'<span class="wait">已碰到，等确认</span>':'<b>'+pct(r.probability)+'<small class="neutral"> / '+pct(r.neutral)+'</small>'+'</b><span class="eta">'+(r.side?duration(r.units,layer):'现在')+'</span>')+
      (note?'<small class="switch">'+note+'</small>':'')+'</button>'+detail(k,()=>explain(d,r,i,m))
  }).join('')
  html+='<button class="line"'+disclosure('invalid')+'>'+shield+'<span>'+turnText(d)+'<small>'+invalidText(d)+'</small></span>'+chevron+'</button>'+
    detail('invalid',()=>'<p>最初离现价两倍波动，每根 K 线收盘时只往现价收。碰到就重算，新方向可能和原来一样。</p>')+
    '<button class="line"'+disclosure('history')+'>'+history+(last.length?'<span>'+layers[layer]+'层最近 '+last.length+' 次，对了 <b>'+last.reduce((a,b)=>a+b,0)+'</b> 次</span><span class="end">已确认</span>':'<span>'+layers[layer]+'层还没有判完的</span>')+chevron+'</button>'+
    detail('history',()=>historyText(record))
  return html
}
