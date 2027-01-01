import {selected,status,reasons,firstTouchNote} from '../site/engine.js'
import {nextTouch} from '../site/rules.js'
import {aftershock} from '../site/outlook.js'
import {money,backgroundRows,loanRows,mapFor,pileRows,freshness} from '../site/cascade.js'
import {movementText,phaseText,rangeText,signalText,invalidText,turnText,switchText} from '../site/view.js'
import {ALGORITHM_VERSION,jst,pct,number,layers,routeNames,rowNames,duration,span,priceText} from '../site/config.js'

export function describe(m,d,fingerprint) {
  const sources={price:[m.source,m.time],bars:[d.lastBar.source,d.lastBar.t+span[d.layer]],
    ratio:[m.ratioSource,m.ratioTime],openInterest:['币安整点持仓',m.oiTime],funding:[m.funding?.source,m.funding?.time],
    whales:[m.whales?.source,m.whales?.at],loans:[m.loans?.source,m.loans?.at],flows:[m.flows?.source,m.flows?.at]}
  return {fingerprint,sources,reasons:reasons(d)}
}
const trim=(v,n=6)=>Number.isFinite(v)?+v.toFixed(n):null
export function entry(m,d,hash,late=false){
  const result={algorithmVersion:ALGORITHM_VERSION,oiTime:m.oiTime??null,t:d.time,symbol:d.symbol,layer:d.layer,bar:d.lastBar.t,price:d.price,event:d.turned&&d.event==='tick'?'turn':d.event,version:d.version,
    direction:d.direction,probability:d.probability,invalid:d.invalid,sigma:d.sigma,m:d.m,r:d.r,routes:d.routes,miss:d.miss,
    phase:d.phase,movement:d.movement,rows:d.rows.map(r=>[r.price,r.end??null,trim(r.change),trim(r.probability),trim(r.units),r.touched,r.source,trim(r.neutral),r.near??null,r.switched??null]),
    cells:[...d.up,...d.down].map(p=>[p.anchor,p.sigma,p.chosen,p.cells.map(c=>[trim(c.estimate,2),trim(c.whale,2),trim(c.loan,2)]),p.kind,p.pickedAt,p.sources]),
    lastBar:d.lastBar,...describe(m,d,hash)}
  if(late)result.late='迟到'
  result.status=m.source==='币安归档'?'已确认':'暂'
  return result
}
const sourceNames={price:'成交',bars:'K 线',ratio:'多空分位',openInterest:'持仓',funding:'费率',whales:'大户',loans:'借贷',flows:'转进转出'}
const stamp=x=>x?.[1]?x[0]+' '+jst(x[1]):'没取到'
export function markdown(snapshot) {
  const rows=['生成时间 '+jst(snapshot.generated)+' 日本时间','', '# 行情仪表盘','',
    '价格以 USDT 计。日线按 UTC 收盘。方向判断上下同样远的两点，六步按另一侧未碰到的最近一步作界限。只看远近时方向取零。阶段顶底给中间价与 75% 至 25% 的范围，概率分别指续创新极值或先掉头的机会。未归档的判断为暂记。','',
    '算法版本 '+snapshot.algorithmVersion+' · 规则指纹 '+snapshot.fingerprint,'']
  for(const m of Object.values(snapshot.coins)){
    rows.push('## '+m.symbol+'　'+priceText(m.price,m.symbol)+' · '+m.source+' '+jst(m.time),'')
    const map=mapFor(m,snapshot.generated)
    rows.push(freshness(m,snapshot.generated,map),'')
    if(snapshot.generated-m.time<300000)for(const series of [map.down,map.up]){
      rows.push(...pileRows(m,series),aftershock(m.symbol,series.piles[0]?.side,series.piles[0]?.price).brief,'')
    }
    rows.push(...loanRows(m,snapshot.generated),'')
    for(const [layer,name] of Object.entries(layers)){
      const rec=m.book[layer],d=selected(rec)
      const health=status(m,layer,snapshot.generated)
      if(!d?.ok || health.reason){rows.push('### '+name+'层　数据不够，不下结论 '+health.reason,'');continue}
      const info=describe(m,d,snapshot.fingerprint)
      rows.push('### '+name+'层　'+signalText(d)+' · '+jst(d.at)+' 版本'+(d.version==='A'?'甲':'乙'),'',
        '本表与四条路径均按 '+stamp(info.sources.price)+' 及 '+stamp(info.sources.bars)+' 的收盘线计算。'+(d.direction&&d.probability<.52?'几乎对半。':'')+[firstTouchNote(d),...health.warnings].filter(Boolean).join('，'),'',
        phaseText(d)+movementText(d),'',turnText(d),'',invalidText(d),'',
        ...nextTouch(d).map(r=>'先到'+(r.side>0?'上面 ':'下面 ')+number(r.price)+(d.direction?' '+pct(r.probability):'')+'，只看远近 '+pct(r.neutral)),'','| 阶段 | 价位 | 距现价 | 概率 | 只看远近 | 大约多久 | 依据 |','|---|---:|---:|---:|---:|---:|---|')
      d.rows.forEach((r,i)=>r.step&&r.step<4&&rows.push('| '+[rowNames[i],r.side?number(r.price)+(r.near?'（'+rangeText(r)+'）':''):priceText(r.price,m.symbol),
        pct(r.change,r.side?1:0,true),r.touched?'已碰到，等确认':d.direction?pct(r.probability):'—',pct(r.neutral),
        r.side?duration(r.units,layer):'现在',r.source+(r.pickedAt?' · '+jst(r.pickedAt):'')+(r.switched?'，'+switchText(r):'')].join(' | ')+' |'))
      const history=rec.score?.selected?.last??[]
      rows.push('',(history.length?'最近 '+history.length+' 次对 '+history.reduce((a,b)=>a+b,0)+' 次。':'还没有判完的。'),
        '',d.routes.map((v,i)=>routeNames[i]+' '+pct(v,2)).join('，')+'。两边都没碰到 '+pct(d.miss,4)+'。',
        '','σ '+trim(d.sigma)+'，m '+trim(d.m)+'，s '+trim(d.s)+'，多空人数分位 '+pct(d.r,2)+'。','',
        '支持　'+(info.reasons.good.join('，')||'无')+'。反对　'+(info.reasons.bad.join('，')||'无')+'。','',
        '本层输入　'+Object.entries(info.sources).map(([k,x])=>sourceNames[k]+' '+stamp(x)).join(' / '),'')
    }
    const total=v=>Number.isFinite(v)?money(v)+' 美元':'没算'
    for(const [k,label] of [['whales','大户风险估计'],['loans','借贷清算']]){
      const x=m[k]
      rows.push(label+'　上方 '+total(x?.up)+'，下方 '+total(x?.down)+'。'+stamp([x?.source,x?.at]),'')
    }
    rows.push('合约强平按假设杠杆估的，只用来选价位。'+(map.sources.estimate?'持仓 24 小时变化 '+pct(m.oiChange,2,true):'未补齐，没算')+'，'+stamp(['币安整点持仓',m.oiTime])+'。','',
      ...backgroundRows(m,'events',snapshot.generated),...backgroundRows(m,'misc',snapshot.generated),'')
    rows.push('借贷名单从 '+(m.loans?.indexSince?jst(m.loans.indexSince):'未知日期')+' 起。清算估计　'+(m.loans?.coverage??'没取到')+'。'+(m.warnings||[]).join('，'),'')
  }
  return rows.join('\n')+'\n'
}
