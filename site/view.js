import {coins,time,number,priceText,pct,duration,routeNames,rowNames,sideLabel,layers} from './config.js'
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
    '<p>两边第一步都没碰到 '+pct(d.miss,2)+'。方向看上下同样远的两点，表格看实际价位。</p>'+
    [['支持',good],['反对',bad]].map(([name,arr])=>'<p><b>'+name+'</b>　'+(arr.length?arr.map(esc).join('<br>'):'暂无可用数据')+'</p>').join('')+
    '<p>版本'+(d.version==='A'?'甲，势头加多空人数':'乙，只看价格势头')+'。强平和清算只用来选价位。</p>'
}
function explain(d,r,i,m){
  if(!r.side)return esc(m.source)+' · '+time(m.time)+'。现价每次变化，重新计算距离、概率和时间。'
  const opposite=d.rows[r.side>0?5:3],next=d.rows[i-r.side]
  const parts=[]
  if(r.step===1&&r.side!==d.direction&&r.probability>.5)
    parts.push('这一格近，所以先碰到的可能大；方向比的是上下同样远的两点。')
  if(r.end)parts.push('从第三步向外延伸 0.86 到 4.16 倍波动。概率按区间近端计算，时间是到达近端所需时间的中位数。')
  else{
    parts.push(esc(r.source)+'。强平 '+money(r.amounts.estimate)+' 美元，按假设杠杆估的，只用来选价位。大户 '+money(r.amounts.whale)+' 美元，借贷 '+money(r.amounts.loan)+' 美元。')
    parts.push('冲破看 '+number(next.price)+'，冲不破看另一边第一步 '+number(opposite.price)+'。')
  }
  if(r.end)parts.push('越过区间外沿要重算，没冲破看 '+number(opposite.price)+'。')
  parts.push('限 '+duration(30,d.layer)+'，先到这里，且没先到另一边第一步。')
  return parts.map(p=>'<p>'+p+'</p>').join('')
}
export const honesty='<p>下面是原始回测说明，未计入上线后的战绩。2020 年至 2026 年 12 月，币安永续小时线、两套程序，BTC 和 ETH 合计，均剔除两段考试时间。</p><p>只看价格时，小层 3,700 至 5,000 次，对 52% 至 53%，只比瞎猜好一点。中层 1,060 至 1,270 次，对 57% 至 59%，2023 年以后约 56%。大层 150 至 180 次，对 57% 至 60%，次数太少，看不出真假。权重是看着这段历史定的，以后的实绩才算数。</p><p>2021 年 12 月起，中层加多空人数与只看价格分不出高下，720 次对 58.2%，729 次对 57.7%。强平较厚的一边先到占 50%。</p><p>版本 2 另用币安永续分钟线复算。日本时间 2026-09-01 09:00 至 2026-12-30 09:00 前，BTC 和 ETH 三层合计。按上下各两倍波动的同一批目标，一直看多对了 148/361 次（41.00%）。</p><p>触到六步中估算强平最厚的一档后，从下一分钟比较顺向和反向各半倍波动，继续走的有 84/151 次（55.63%）。不计同分钟两边都到或未判完的样本。</p>'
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
    const switcher=Object.keys(layers).some(other)?'<div class="dir"><b>'+layers[layer]+'层数据不够</b>'+nav+'</div>':''
    return switcher+'<div class="empty" role="status">数据不够，不下结论<small>'+esc(health.reason||'K 线不足或波动为零')+'</small></div>'
  }
  const detail=(key,fn)=>open===key?'<div class="detail">'+fn()+'</div>':''
  const disclosure=key=>' data-open="'+key+'" aria-expanded="'+(key===open)+'"'
  const last=record.score?.selected?.last??[]
  const flags=[]
  if(!record.score?.selected?.proven)flags.push('还没赢过瞎猜')
  if(d.probability<.52)flags.push('几乎对半')
  if(other('1d')*other('1h')===-1)flags.push('小的在逆着大的走')
  if(firstTouchNote(d))flags.push(firstTouchNote(d))
  if(m.waiting)flags.push('分钟线未补齐，保留上次判断')
  if(record.web)flags.push('网页算的')
  if(d.lastBar?.source?.includes('换算'))flags.push('K 线换算')
  if(offline)flags.push('断网 · '+time(m.time))
  flags.push(...health.warnings)
  let html='<div class="dir"><button id="direction"'+disclosure('direction')+'><span class="'+color(d.direction)+'">'+arrow(d.direction)+' '+sideLabel(d.direction)+' '+pct(d.probability)+'</span><small>'+time(d.at)+' 算</small></button>'+nav+'</div>'+
    '<div class="note'+(flags.join(" ").length>27?" long":"")+'">'+flags.map(f=>'<span>'+f+'</span>').join('')+'</div>'+detail('direction',()=>directionDetail(d))+
    '<div class="grid labels"><span>阶段</span><span>价位</span><span>距现价</span><span>概率</span><span>大约多久</span></div>'
  html+=d.rows.map((r,i)=>{
    const k='row'+i
    const price=r.side?number(r.price):priceText(r.price,m.symbol)
    return '<button class="grid level '+(r.end?'edge':r.side?'':'current')+'"'+disclosure(k)+'>'+
      '<span class="name '+color(r.side)+'"><i>'+arrow(r.side)+'</i>'+rowNames[i]+'</span>'+
      '<span class="price">'+price+(r.end?'<small>至 '+number(r.end)+'</small>':'')+'</span>'+
      '<span class="'+color(r.side)+'">'+pct(r.change,r.side?1:0,true)+'</span>'+
      (r.touched?'<span class="wait">已碰到，等确认</span>':'<b>'+pct(r.probability)+'</b><span class="eta">'+(r.side?duration(r.units,layer):'现在')+'</span>')+'</button>'+detail(k,()=>explain(d,r,i,m))
  }).join('')
  html+='<button class="line"'+disclosure('invalid')+'>'+shield+'<span>'+(d.direction>0?'跌破':'涨破')+' <b class="'+color(-d.direction)+'">'+number(d.invalid)+'</b>，这次判断作废</span>'+chevron+'</button>'+
    detail('invalid',()=>'<p>最初离现价两倍波动，每根 K 线收盘时只往现价收。碰到就重算，新方向可能和原来一样。</p>')+
    '<button class="line"'+disclosure('history')+'>'+history+(last.length?'<span>'+layers[layer]+'层最近 '+last.length+' 次，对了 <b>'+last.reduce((a,b)=>a+b,0)+'</b> 次</span><span class="end">已确认</span>':'<span>'+layers[layer]+'层还没有判完的</span>')+chevron+'</button>'+
    detail('history',()=>historyText(record))
  return html
}
