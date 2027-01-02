import {coins,H,M,time,jst,shortDate,layers,pct,number,priceText} from './config.js'
import {selected,sourceTimes,status} from './engine.js'
import {phaseFacts} from './rules.js'
import {esc,pileCurrent,pileLabel,money} from './cascade.js'
import {breakHeadline,riskHeadline} from './risk.js'

export const chevron='<i class="chevron" aria-hidden="true"></i>'
export const logo=s=>s==='ETH'?'<span class="coin eth"><svg width="12" height="17" viewBox="0 0 20 32" fill="white"><path d="M10 0 0 16l10 5 10-5zM0 18l10 14 10-14-10 6z"/></svg></span>':'<span class="coin">₿</span>'
export const tabs=symbol=>Object.keys(coins).map(s=>'<button data-coin="'+s+'" aria-pressed="'+(s===symbol)+'">'+logo(s)+s+'</button>').join('')
export const switchText=r=>r.switched?time(r.switched.time)+' 从 '+number(r.switched.from)+' 换成 '+number(r.switched.to):''
export const layerNames={'1d':'日线','4h':'4 小时','1h':'1 小时'}
export const nav=(symbol,layer)=>'<div>'+tabs(symbol)+'</div><div>'+Object.keys(layers).map(k=>
  '<button data-layer="'+k+'" aria-pressed="'+(k===layer)+'">'+layerNames[k]+'</button>').join('')+'</div>'

const stamp=(t,now)=>t&&jst(t).slice(0,10)!==jst(now).slice(0,10)?shortDate(t):time(t)
function top(m,now,live){
  const {price=m.price,time:t=m.time}=live
  const times=sourceTimes(m,now)
  const fields=[
    ['币安仓',m.interests?.binance?.time??m.oiTime,times.estimate],
    ['OKX仓',m.interests?.okx?.time,times.okx],['Gate仓',m.interests?.gate?.time,times.gate],
    ['借贷',m.loans?.at,times.loan],['大户',m.whales?.at,times.whale],
    ['人数',m.ratioTime,Number.isFinite(m.r)&&now-m.ratioTime<8*H]]
  const inactive=fields.filter(f=>!f[2]).map(f=>f[0])
  const oldest=fields.filter(f=>f[1]).sort((a,b)=>a[1]-b[1])[0]
  const stopped=!m.snapshotAt||now-m.snapshotAt>=75*M||m.gap||m.stale
  const missing=!t||now-t>=5*M
  const warning=missing?'现价停算':stopped?'云端停算':inactive.length>2?inactive.length+'项停算':inactive.length?inactive.join('、').replaceAll('仓、','、')+'停算':''
  return [missing?'—':priceText(price,m.symbol),stamp(t,now),oldest?'最早 '+stamp(oldest[1],now):'缺数据',warning]
}
export function quote(m,now,offline,live={}){
  const [price,t,old,warning]=top(m,now,live)
  return '<strong>'+price+'</strong><time>'+t+'</time><span>'+old+'</span>'+
    (warning?'<b>'+warning+'</b>':offline?'<b>离线</b>':'')
}

const touched=(p,side,m,live)=>side>0?Math.max(live.price??m.price,live.h??m.price)>=p:Math.min(live.price??m.price,live.l??m.price)<=p
function phaseLine(m,d,live){
  if(!d?.phase||!m.bars?.[d.layer]?.length||status(m,d.layer,m.snapshotAt??m.time).reason)return '数据不够，不下结论'
  const f=phaseFacts(d.phase,live.price??m.price,live)
  const up=f.side>0
  return (up?'涨段距高':'跌段距低')+' '+pct(Math.abs(f.change),1)+' · '+(f.broken?'已破起点 ':'起点未破 ')+number(f.origin)+
    ' · '+priceText(f.turn,m.symbol)+(f.turned?' 已到转向价':up?' 转跌':' 转涨')
}
function pile(m,key,now){
  const series=m.cascade?.[key],first=series?.first
  const p=pileCurrent(first,now)&&sourceTimes(m,now)[first.kind]?first:null
  const title=key==='up'?'上方强平':'下方强平'
  const missing=first?'数据旧了':series?.piles?.some(x=>!x.depthAt)?'没有 · 非同所盘口':'没有'+(!m.cascade?.depth?' · 盘口不足':'')
  return [title,p?priceText(p.price,m.symbol):missing,
    p?money(p.amount).replace(' ','')+' 美元':'',p?pileLabel(p.kind):''].filter(Boolean)
}
export function screenRows(snapshot,m,layer,now,live={},risk=snapshot.risk){
  const d=selected(m.book?.[layer])
  return [top(m,now,live).filter(Boolean).join(' '),m.symbol+' · '+layerNames[layer],
    '24 小时等距先到哪边　没有可靠优势',
    phaseLine(m,d,live),...['up','down'].map(key=>pile(m,key,now).join('　')),
    breakHeadline(risk,now),riskHeadline(risk,now)]
}
export function six(m,layer,live={}){
  const d=selected(m.book?.[layer])
  if(!d?.ok||!m.bars?.[layer]?.length||status(m,layer,m.snapshotAt??m.time).reason)return []
  return d.rows.filter(r=>r.step>0&&r.step<4).map(r=>({
    label:(r.side===1?'上':'下')+r.step,price:number(r.price),chance:pct(r.neutral),
    change:pct(r.price/(live.price??m.price)-1,2,true),
    hit:r.touched||touched(r.price,r.side,m,live),note:switchText(r),source:r.source,at:r.pickedAt
  }))
}
export function forecast(m,layer,open,now,live={},risk){
  const rows=screenRows({risk},m,layer,now,live)
  const when=time(m.snapshotAt??m.time)
  const strong=(s,cls)=>'<div class="line '+cls+'">'+s+'</div>'
  const main=strong('<span>'+rows[2].split('　')[0]+'</span><b>没有可靠优势</b>','stance')+
    strong(rows[3],rows[3].includes('已')?'phase warn':'phase')+
    rows.slice(4,6).map(r=>strong(r.split('　').map((v,i)=>['<span>','<b>','<strong>','<small>'][i]+esc(v)+['</span>','</b>','</strong>','</small>'][i]).join(''),'pile')).join('')+
    rows.slice(6).map((r,i)=>'<button data-news class="line alert '+(/同破|原文|点|%|停|没取到/.test(r)?'warn':'')+'"><span>'+(i?'消息':'破位')+'</span><b>'+esc(r)+'</b>'+chevron+'</button>').join('')
  const list=six(m,layer,live)
  return '<section class="board">'+main+'</section><details id="steps"'+(open?' open':'')+'><summary><b>六步价位</b><span>只看远近，不是方向</span>'+chevron+'</summary>'+
    (list.length?'<table><thead><tr><th>档位</th><th>价格</th><th>距现价</th><th>只看远近</th><th>状态</th></tr></thead><tbody>'+
      list.map(r=>'<tr class="step"><th>'+r.label+'</th><td>'+r.price+'</td><td>'+r.change+'</td><td>'+r.chance+'</td><td>'+(r.hit?'已到':'—')+'</td></tr>').join('')+
    '</tbody></table><div class="detail"><p>'+when+' 发布。以对面最近的未触及档位为界，只按发布时的距离计算。盘中只更新距离和已到标记。— 表示未观察到或未计算。</p>'+
    list.map(r=>'<p>'+r.label+' · '+r.price+'　'+esc(r.source)+'　'+shortDate(r.at)+(r.note?' · '+r.note:'')+'</p>').join('')+'</div>':'<p>数据不够，暂停这一层。</p>')+'</details>'
}
