import { ALGORITHM_VERSION, number, pct, priceText, shortDate } from './config.js'

// Wilson 比例区间，避免样本全中或全错时给出零误差。
function interval(hits, n) {
  const z = 1.959964, p = hits / n
  const center = hits + z * z / 2
  const half = z * Math.sqrt(n * p * (1 - p) + z * z / 4)
  return [Math.max(0, (center - half) / (n + z * z)), Math.min(1, (center + half) / (n + z * z))]
}
const points = x => (x > .0005 ? '+' : '') + number(Math.abs(x) < .0005 ? 0 : x * 100, 1)
function results(score, hits) {
  const n = score?.count
  if (!n) return '还没有判完的'
  if (!Number.isInteger(hits) || hits < 0 || hits > n) return '没取到'
  const [lo, hi] = interval(hits, n)
  const rate = number(n) + ' 次，对 ' + number(hits) + ' 次，命中率 ' + pct(hits/n,1) +
    '（' + pct(lo,1) + ' 至 ' + pct(hi,1) + '）'
  const saved = Number.isFinite(score.probabilitySum) && (score.probabilityCount ?? n) === n
  if (!saved) return rate + '。原报概率不全，偏差没算'
  const expected = score.probabilitySum / n
  return rate + '。平均报 ' + pct(expected,1) + '，偏差 ' + points(hits / n - expected) +
    ' 个百分点（' + points(lo - expected) + ' 至 ' + points(hi - expected) + '）'
}

function counts(row) {
  return '对 '+number(row.right)+' · 错 '+number(row.wrong)+' · 未到 '+number(row.miss)+' · 待判 '+number(row.pending)+
    (row.ambiguous?' · 顺序不明 '+number(row.ambiguous):'')+
    (row.provisional?'（含暂记 '+number(row.provisional)+'）':'')
}

export function recordSummary(m) {
  const row=m?.questions?.versions?.[ALGORITHM_VERSION]?.[24]
  return row?'24 小时　'+counts(row):'还没有发题'
}

export function recordLines(m) {
  const {current=[],versions={},reactions=[]}=m?.questions??{}
  const lines=[]
  for(const v of Object.keys(versions).sort((a,b)=>b-a)){
    for(const [hours,row] of Object.entries(versions[v])){
      const label=+hours?hours+' 小时':'旧题续判'
      lines.push('第 '+v+' 版 · '+label+'　'+counts(row))
      if(row.neutral)lines.push('其中无信号 '+number(row.neutral)+' 题，按小时轮流选边，记五成。')
      const count=row.right+row.wrong
      if(count)lines.push(results({count,probabilitySum:row.probabilitySum},row.right)+'。')
    }
  }
  for(const [v,layers] of Object.entries(m?.versions??{})){
    const old=layers['4h']
    if(+v<5&&old?.count)lines.push('第 '+v+' 版 · 旧中层两倍波动　'+results(old,old.wins)+'。')
  }
  if(!current.length)lines.push('本小时还没有发题。')
  for(const q of current){
    const price=p=>priceText(p,m.symbol)
    lines.push(q.id+' · '+shortDate(q.start)+' 从 '+price(q.price)+' 出发，'+q.hours+' 小时内先到 '+price(q.up)+' 还是 '+price(q.down)+'。')
  }
  lines.push('中层每小时锁定两道等距题，方向和概率只在后台记录。实时暂记，币安归档复核后替换，不重复计数。未到、顺序不明、待判不计入命中率。')
  lines.push('偏差为命中率减去平均报出的概率。括号为按独立样本估算的 95% 区间，时段重叠时可能偏窄。')
  if(reactions.length){
    lines.push('最近的提醒后涨跌，按发出时的价格算，不参与方向。')
    for(const r of reactions){
      const kind=({break:r.side===1?'上破':'下破',oil:'油价',news:'新闻',war:'战争赔率',peace:'停火赔率',rate:'利率赔率'})[r.kind]??'赔率'
      lines.push(shortDate(r.start)+' '+kind+' · '+r.hours+' 小时后 '+pct(r.change,2,true)+(r.archived?'':'（暂）'))
    }
  }
  return lines
}
