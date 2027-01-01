import {number,pct,priceText,shortDate,H,M,D,jst,time} from './config.js'
import {sourceTimes} from './engine.js'
import {cascades} from './rules.js'
import {aftershock} from './outlook.js'
export const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
export const money=x=>!Number.isFinite(x)?'没算':Math.abs(x)>=1e8?number(x/1e8,2)+' 亿':Math.abs(x)>=1e4?number(x/1e4,1)+' 万':x&&Math.abs(x)<1?'不足 1':number(x)
const usd=x=>Number.isFinite(x)?money(x)+' 美元':'没算'
const labels={estimate:'合约估算',whale:'大户',loan:'借贷'}
export const old=(t,ttl,now)=>!!t&&(now>=t+ttl||t>now+M)
export const asOf=(t,ttl,now)=>t?shortDate(t)+(old(t,ttl,now)?' 旧了':''):'没取到'
export function backgroundRows(m,key,now){
  return (m.extras?.background?.[key]??[]).map(r=>r.label+'　'+(r.value??'没取到')+'　'+
    (r.date?'交易日 '+r.date+'，查询于 ':'')+(r.time?asOf(r.time,r.ttl,now)+' · ':'')+r.source)
}
export function mapFor(m,now){
  const sources=sourceTimes(m,now)
  if(now-m.time>=5*M||m.waiting||m.gap||m.spread>.005||Math.abs((m.usdt?.price??1)-1)>.01)
    return {...cascades(m.price,[],sources,null),sources,depth:null}
  const depth=m.depth?.time&&!old(m.depth.time,3*M,now)&&Math.abs(m.depth.mid/m.price-1)<=.005?m.depth:null
  return {...cascades(m.price,m.points??[],sources,depth),sources,depth}
}
export function freshness(m,now,map){
  const t=m.snapshotAt
  const stamp=t?now-t>D?shortDate(t):time(t):'没取到'
  const x=m.extras??{}
  const stale=[
    ['持仓',m.oiTime,!map.sources.estimate],['大户',m.whales?.at,!map.sources.whale],
    ['借贷',m.loans?.at,!map.sources.loan],['盘口',m.depth?.time,!map.depth],
    ['人数',m.ratioTime,old(m.ratioTime,8*H,now)],['费率',m.funding?.time,old(m.funding?.time,8*H,now)],
    ['强平记录',x.liquidations?.time,old(x.liquidations?.time,2*H,now)],['转账',m.flows?.at,old(m.flows?.at,4*H,now)],
    ['日程',x.events?.time,old(x.events?.time,D,now)],['恐惧贪婪',x.fear?.time,old(x.fear?.time,2*D,now)],
    ['MVRV',x.mvrv?.time,old(x.mvrv?.time,3*D,now)],['芝商所',x.cme?.time,old(x.cme?.time,12*D,now)]
  ]
  const list=stale.filter(([,t,expired])=>t&&expired).map(([name])=>name)
  const missed=stale.slice(0,4).filter(([,t])=>!t).map(([name])=>name)
  for(const r of [...x.background?.misc??[],...x.background?.events??[]])if(old(r.time,r.ttl,now))list.push(r.label.includes('痛点')?'期权':r.label.includes('ETF')?'ETF':r.label.replace('10 年期美债收益率','美债').replace('1 美元兑日元','日元').replace('稳定币流通总市值','稳定币'))
  const stopped=t&&(now-t>=75*M||Math.floor(now/H)-Math.floor(t/H)>=2)
  return [(stopped?'数据停在 ':'快照 ')+stamp,list.length?[...new Set(list)].join('、')+'旧了':'',
    missed.length?missed.join('、')+'没取到':'',m.loans?.partial?'借贷不全':''].filter(Boolean).join(' · ')
}
export function pushText(p) {
  if(!p.next)return '范围内没有下一堆'
  if(p.cost==null)return '盘口不足或旧了，没算'
  return '盘口 '+usd(p.cost)+'，'+(p.enough?'整堆金额够，未必能推到':p.side>0?'要有人接着买':'要有人接着卖')
}
const title=side=>side>0?'往上':'往下'
export function pileText(p,symbol){
  return p?priceText(p.price,symbol)+' · '+labels[p.kind]+' '+usd(p.usd):'没算出这堆'
}
export function pileRows(m,series){
  return series.piles.map(p=>title(p.side)+' '+pileText(p,m.symbol)+'，距现价 '+pct(p.change,2,true)+' · '+shortDate(p.time)+
    '。'+(p.next?'到 '+priceText(p.next,m.symbol)+'，':'')+pushText(p))
}
export function loanRows(m,now){
  const ref=m.loans?.reference
  const check=ref?'固定核对 · '+ref.protocol+' '+ref.chain+' '+number(ref.low)+'–'+number(ref.high)+'，'+
    (ref.count?ref.count+' 笔，押 '+usd(ref.collateralUSD)+'，借 '+usd(ref.debtUSD):ref.insufficient?'不足两笔，不列单笔':'没算')+
    ' · '+asOf(ref.at,4*H,now)+'。不重复计入。':''
  const rows=(m.loans?.large??[]).map(r=>r.protocol+' · '+r.chain+' · '+title(r.side)+' '+(r.low===r.high?number(r.price)+' 一带':number(r.low)+'–'+number(r.high))+'，'+r.count+' 笔。押 '+usd(r.collateralUSD)+'，借 '+usd(r.debtUSD)+
    '。强平价 '+number(r.price)+(r.protocol?.startsWith('Aave')?'，可全清价 '+(r.fullPrice?number(r.fullPrice):'没算'):'')+' · '+asOf(r.at,4*H,now))
  return check?[check,...rows]:rows
}
export function cascadeHTML(m,map,now) {
  const l=m.loans,w=m.whales,real=m.extras?.liquidations
  const both=r=>'上方 '+usd(r?.up)+'，下方 '+usd(r?.down)
  const para=lines=>lines.filter(Boolean).map(s=>'<p>'+esc(s)+'</p>').join('')
  const parts=side=>{
    const series=side>0?map.up:map.down
    const rows=pileRows(m,series)
    return '<h3>'+title(side)+'的三堆</h3>'+para(rows.length?rows:['目前没有可用的价位'])+
      '<details><summary>爆完到哪 · 用时和三天、七天涨跌</summary>'+aftershock(m.symbol,side,series.piles[0]?.price).detail+'</details>'
  }
  const matrix=[...map.up.grid].reverse().concat(map.down.grid)
  return para(['每格 1%，三类分开算。同类第一笔触发价作起点，金额是整格全爆的上限。按起点由近到远排，比较下一价之间单一市场的挂单。挂单会撤，跨市场也未必同步。','盘口 '+(m.depth?.source??'')+' · '+asOf(m.depth?.time,3*M,now)+(map.depth?'，实测 '+number(map.depth.low)+' 至 '+number(map.depth.high):'，未用')])+
    parts(-1)+parts(1)+'<h3>上下 15% · 各格美元金额</h3>'+
    para(['合约估算 · 币安持仓 '+shortDate(m.oiTime)+(map.sources.estimate?'':'，旧了或未补齐，没算'),'大户 · Hyperliquid '+asOf(w?.at,4*H,now),'借贷 · '+(l?.source??'')+' '+asOf(l?.at,4*H,now),'按假设杠杆估的，只用来选价位。杠杆 10、25、50、100 倍各占 35%、30%、25%、10%，维持保证金率 0.4%。空格表示没有观察到。'])+
    '<table class="matrix"><thead><tr><th>至</th><th>边界价</th><th>合约估算</th><th>大户</th><th>借贷</th></tr></thead><tbody>'+
    matrix.map(b=>'<tr class="'+(b.distance>0?'up':'down')+'"><th>'+(b.distance>0?'+':'')+b.distance+'%</th><td>'+number(b.end)+'</td>'+
      Object.keys(labels).map(k=>'<td>'+(b[k]?money(b[k].usd):map.sources[k]?'—':'没算')+'</td>').join('')+'</tr>').join('')+
    '</tbody></table><h3>借款核对与 2,000 万美元以上的大额借款</h3>'+
    para(['同链、同协议、同方向先取借款最多的区间，每笔只计一次。BTC 触发价相隔不超过 500 美元，ETH 不超过 10 美元。区间向外取整，强平价按借款加权。固定核对区间单列，不受金额门槛限制。Aave 健康度低于 1、高于 0.95 时通常最多清一半，达到 0.95 或更低可全清。',...loanRows(m,now),!l?.large?.length?'当前样本没有可列出的合计。':'',
      l?.coverage,'Aave 和 Spark 只查债务超过 10 万美元、抵押至少 2,000 美元的账户。BTC 和 ETH 视为同比例变动，其他价格不变。Morpho 只查列名市场里单边涉及 BTC 或 ETH 的借款。',
      l?.backfillFailed?'补名单中断，下一轮继续。':'',l?.forwardFailed?'最新借款人尚未补全。':'',
      '借贷清算 · '+both(l)+(l?.partial?'，仅已查部分':'')+'。'+asOf(l?.at,4*H,now),
      ...l?.pools?.map(p=>p.name+' · '+asOf(p.at,4*H,now)+'　'+(p.error?'没取到':'查 '+number(p.checked)+' / '+number(p.total)+(p.protocol==='Morpho'?' 个市场，':' 户，')+both(p)))??[],
      m.symbol==='ETH'?'ETH 循环借贷 '+usd(l?.loopUSD)+'，'+(l?.loopCount!=null?number(l.loopCount)+' 户':'没算'):'',
      '大户 · '+both(w)+'。Hyperliquid 已查 '+number(w?.checked)+' / '+number(w?.total)+' 户，统计强平价在 30% 以内的仓位。名单 '+shortDate(w?.listAt)])+
    '<p><a href="https://aave.com/help/borrowing/liquidations" rel="noopener">Aave 清算条件与小额例外</a></p>'+
    '<h3>近 24 小时实际强平 · '+asOf(real?.time,2*H,now)+'</h3>'+
    para([['Gate 成交价','gate'],['OKX 公开抽样破产价','okx']].map(([name,k])=>{
      const r=real?.value?.[k]
      return name+'　'+(r?'多单 '+usd(r.long)+'，空单 '+usd(r.short):'没取到')
    }))
}
