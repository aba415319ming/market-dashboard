import {reasons} from '../site/engine.js'
import {kinds} from '../site/rules.js'
import {screenRows,six,layerNames} from '../site/view.js'
import {interestRows,loanRows,pileRows,backgroundRows} from '../site/cascade.js'
import {riskLines} from '../site/risk.js'
import {recordLines} from '../site/records.js'
import {multiplierText} from '../site/outlook.js'
import {ALGORITHM_VERSION,jst,layers,span} from '../site/config.js'

export function describe(m,d,fingerprint) {
  const sources={price:[m.source,m.time],bars:[d.lastBar.source,d.lastBar.t+span[d.layer]],
    ratio:[m.ratioSource,m.ratioTime],openInterest:['币安整点持仓',m.oiTime],okx:['OKX 持仓',m.interests?.okx?.time],gate:['Gate 持仓',m.interests?.gate?.time],funding:[m.funding?.source,m.funding?.time],
    whales:[m.whales?.source,m.whales?.at],loans:[m.loans?.source,m.loans?.at],flows:[m.flows?.source,m.flows?.at]}
  return {fingerprint,sources,reasons:reasons(d)}
}
const trim=(v,n=6)=>Number.isFinite(v)?+v.toFixed(n):null
export function entry(m,d,hash,late=false){
  const result={algorithmVersion:ALGORITHM_VERSION,oiTime:m.oiTime??null,t:d.time,symbol:d.symbol,layer:d.layer,bar:d.lastBar.t,price:d.price,event:d.turned&&d.event==='tick'?'turn':d.event,version:d.version,
    direction:d.direction,probability:d.probability,invalid:d.invalid,sigma:d.sigma,m:d.m,r:d.r,routes:d.routes,miss:d.miss,
    ratioAt:d.ratioAt??null,phase:d.phase,movement:d.movement,rows:d.rows.map(r=>[r.price,r.end??null,trim(r.change),trim(r.probability),trim(r.units),r.touched,r.source,trim(r.neutral),r.near??null,r.switched??null]),
    cells:[...d.up,...d.down].map(p=>[p.anchor,p.sigma,p.chosen,p.cells.map(c=>kinds.map(k=>trim(c[k],2))),p.kind,p.pickedAt,p.sources]),
    lastBar:d.lastBar,...describe(m,d,hash)}
  if(late)result.late='迟到'
  result.status=m.source==='币安归档'?'已确认':'暂'
  return result
}
const plain=x=>x.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replace(/([\[\]\\*_])/g,'\\$1').replace(/[\r\n]/g,' ')
export function markdown(snapshot){
  const now=snapshot.generated
  const rows=['# 行情仪表盘','日本时间 '+jst(now)+' · 第 '+snapshot.algorithmVersion+' 版 · '+snapshot.revision,
    '手机只更新现价、距离、已到标记和风险提醒。下面保留发布时的数。','']
  for(const m of Object.values(snapshot.coins)){
    rows.push('## '+m.symbol+' · '+m.issue.id,'',...interestRows(m,now),'')
    for(const key of Object.keys(layers)){
      rows.push('### '+layerNames[key],'',...screenRows(snapshot,m,key,now).map(s=>'- '+s),'',
        '六步价位 · 只看远近，不是方向','','档位 | 价格 | 距发布价 | 只看远近 | 状态 | 来源与时间 | 换档',
        '---|---:|---:|---:|---|---|---')
      const list=six(m,key)
      for(const r of list)rows.push([r.label,r.price,r.change,r.chance,r.hit?'已到':'—',r.source+' '+jst(r.at),r.note].join(' | '))
      if(!list.length)rows.push('数据不够')
      rows.push('')
    }
    rows.push('### 对错记录','',...recordLines(m),'','### 强平 · 美元','',
      '首堆只列该价金额。沿途累计至少 10 万美元，且足以吃掉同所到下一堆的盘口。',multiplierText(m.symbol).replace(/<[^>]*>/g,''),
      ...[m.cascade.down,m.cascade.up].flatMap(series=>pileRows(m,series,now)),...loanRows(m,now),'',
      '### 数据时间','',...Object.entries(m.issue.inputs).map(([k,t])=>'- '+k+' '+jst(t)),
      ...['events','misc'].flatMap(key=>backgroundRows(m,key,now).map(plain)),'')
  }
  return rows.concat('## 风险提醒','',...riskLines(snapshot.risk,now).map(s=>'- '+plain(s)),'','规则指纹 '+snapshot.fingerprint,'').join('\n')
}
