import {number,pct,priceText,shortDate,H,M} from './config.js'
import {sourceTimes} from './engine.js'
import {cascades,contracts,venues} from './rules.js'
import {multiplierText} from './outlook.js'
export const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
export const money=x=>!Number.isFinite(x)?'没算':Math.abs(x)>=1e8?number(x/1e8,2)+' 亿':Math.abs(x)>=1e4?number(x/1e4,1).replace(/\.0$/,'')+' 万':x&&Math.abs(x)<1?'不足 1':number(x)
const usd=x=>Number.isFinite(x)?money(x)+' 美元':'没算'
export const labels={estimate:'币安估算',okx:'OKX 估算',gate:'Gate 估算',whale:'大户实仓',loan:'借贷实仓'}
export const old=(t,ttl,now)=>!!t&&(now>=t+ttl||t>now+M)
export const asOf=(t,ttl,now)=>t?shortDate(t)+(old(t,ttl,now)?' 旧了':''):'没取到'
export function backgroundRows(m,key,now){
  return (m.extras?.background?.[key]??[]).map(r=>r.label+'　'+(r.value??'没取到')+'　'+
    (r.date?'交易日 '+r.date+'，查询于 ':'')+(r.time?asOf(r.time,r.ttl,now)+' · ':'')+r.source)
}
export function buildMap(m,now){
  const sources=sourceTimes(m,now)
  if(now-m.time>=5*M||m.gap||m.spread>.005||Math.abs((m.usdt?.price??1)-1)>.01)
    return {...cascades(m.price,[],sources,null),sources,depth:null}
  const depths={}
  for(const [kind,source] of Object.entries(venues)){
    const d=m.depths?.[kind]??m.depth
    if(d?.source===source&&Array.isArray(d.asks)&&Array.isArray(d.bids)&&d.time>0&&d.time<=now&&!old(d.time,3*M,now)&&Math.abs(d.mid/m.price-1)<=.005)depths[kind]=d
  }
  return {...cascades(m.price,m.points??[],sources,depths),sources,depth:Object.keys(depths).length>0}
}
export const estimateNote='估算，实际成交通常小得多'
export const pileLabel=kind=>contracts[kind]?labels[kind].replace('估算',estimateNote):labels[kind]
export const pileCurrent=(p,now)=>!!p&&p.time>0&&p.time<=now&&p.depthAt>0&&p.depthAt<=now&&!old(p.depthAt,3*M,now)&&
  (contracts[p.kind]?now-p.time<=2*H:now-p.time<4*H)
export function depthRows(m,now){
  return Object.values(m.depths??{a:m.depth}).filter(Boolean).map(d=>d.source+' 盘口 · '+asOf(d.time,3*M,now)+'，实测 '+number(d.low)+' 至 '+number(d.high))
}
export const interestRows=(m,now)=>Object.entries(m.interests??{}).map(([key,v])=>
  ({binance:'币安',okx:'OKX',gate:'Gate'})[key]+' 持仓 · '+shortDate(v.time)+
  (v.time&&now-v.time>2*H?'，旧了，停算':v.markGap?'，标记价有缺口，停算':!v.ready?'，停算':Number.isFinite(v.change)?'，24 小时变化 '+pct(v.change,2,true):''))
export function pushText(p) {
  if(!p.depthAt)return '非同所盘口，未判断推力'
  if(!p.next)return '范围内没有下一堆'
  if(p.cost==null)return '盘口不足或旧了，没算'
  return '发布时盘口 '+usd(p.cost)+'，'+(p.qualified?'触发金额够，未必能推到':p.enough?'未过金额门槛':p.side>0?'要有人接着买':'要有人接着卖')
}
const title=side=>side>0?'往上':'往下'
export function pileText(p,symbol){
  return p?priceText(p.price,symbol)+' · '+pileLabel(p.kind)+' '+usd(p.amount):'没算出这堆'
}
export function pileRows(m,series,now=m.snapshotAt){
  const piles=series.piles.slice()
  if(series.first&&!piles.some(p=>p.price===series.first.price&&p.kind===series.first.kind))piles.push(series.first)
  return piles.flatMap(p=>{
    const stale=p.time>now||(contracts[p.kind]?now-p.time>2*H:old(p.time,4*H,now))
    const staleBook=p.depthAt&&old(p.depthAt,3*M,now)
    return [title(p.side)+' '+pileText(p,m.symbol)+'，距发布价 '+pct(p.change,2,true)+' · '+shortDate(p.time)+(stale?' 旧了':''),
      '沿途累计 '+usd(p.reachable)+'。'+(stale||staleBook?'数据旧了，未判断推力':(p.next?'到 '+priceText(p.next,m.symbol)+'，':'')+pushText(p))]
  })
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
  if(!map)return '<p>未取得本次强平图。</p>'
  const l=m.loans,w=m.whales,real=m.extras?.liquidations
  const both=r=>'上方 '+usd(r?.up)+'，下方 '+usd(r?.down)
  const para=lines=>lines.filter(Boolean).map(s=>'<p>'+esc(s)+'</p>').join('')
  const parts=side=>{
    const series=side>0?map.up:map.down
    const rows=pileRows(m,series,now)
    return '<h3>'+title(side)+' · 近期各组</h3>'+para(rows.length?rows:['目前没有可用的价位'])
  }
  const current=sourceTimes(m,now)
  const matrix=[...map.up.grid].reverse().concat(map.down.grid)
  return para(['三家合约按各自的标记价判定是否触及估算档，触及不代表实际清算。大户和借贷以各自仓位快照为准。','每格 1%，分来源统计。首屏只列该价位的金额，沿途累计只算同一交易所下一堆前能依次触发的金额。首屏要求累计至少 10 万美元，且足以吃完同一交易所到下一堆的挂单。下表为整格上限。',...depthRows(m,now)])+
    multiplierText(m.symbol)+parts(-1)+parts(1)+'<h3>上下 15% · 各格美元金额</h3>'+
    para([...interestRows(m,now),'大户 · Hyperliquid '+asOf(w?.at,4*H,now),'借贷 · '+(l?.source??'')+' '+asOf(l?.at,4*H,now),'币安、OKX、Gate 均为'+estimateNote+'。只用来选价位。杠杆 10、25、50、100 倍各占 35%、30%、25%、10%，维持保证金率 0.4%。空格表示没有观察到。'])+
    '<table class="matrix"><thead><tr><th>至</th><th>边界价</th><th>币安</th><th>OKX</th><th>Gate</th><th>大户</th><th>借贷</th></tr></thead><tbody>'+
    matrix.map(b=>'<tr class="'+(b.distance>0?'up':'down')+'"><th>'+(b.distance>0?'+':'')+b.distance+'%</th><td>'+number(b.end)+'</td>'+
      Object.keys(labels).map(k=>'<td>'+(map.sources[k]&&!current[k]?'旧了':b[k]?money(b[k].usd).replace(' ','')+(contracts[k]?'<small title="'+estimateNote+'">估算</small>':''):map.sources[k]?'—':'没算')+'</td>').join('')+'</tr>').join('')+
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
