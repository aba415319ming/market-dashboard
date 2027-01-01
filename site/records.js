import { ALGORITHM_VERSION, number, pct } from './config.js'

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

const labels = ['阶段顶','向上第三步','向上第二步','向上第一步',null,'向下第一步','向下第二步','向下第三步','阶段底']
export function historyText(record, m, layer) {
  const sections = []
  for (let v = ALGORITHM_VERSION; v >= 1; v--) {
    const current = v === ALGORITHM_VERSION
    const score = current ? record?.score?.selected : m?.versions?.[v]?.[layer]
    const name = '<b>第 ' + v + ' 版' + (current ? '（当前）' : '') + '</b>　'
    if (!current && !score) {
      // 第 1、2 版未留快照汇总，日志中均无归档确认的有效结果。
      sections.push('<p>' + name + (v <= 2 ? '日志里没有判完的' : '未取到该版战绩') + '。</p>')
      continue
    }
    const disabled = v >= 4 && layer !== '4h'
    const heading = disabled ? '只看远近，不判方向' + (score?.count ? '。停判前' + results(score, score.wins) : '')
      : '方向　' + results(score, score?.wins)
    const excluded = score?.unresolved ? '同一分钟两边都到 ' + number(score.unresolved) + ' 次，已排除。' : ''
    sections.push('<p>' + name + heading + '。' + excluded + '</p>')
    score?.rows?.forEach((row, i) => {
      if (labels[i] && row?.count) sections.push('<p>' + labels[i] + '　' + results(row, row.hits) + '。</p>')
    })
  }
  sections.push('<p>只算归档确认的结果。方向按先走完两倍波动判。六步按先到哪边判，30 个单位内两边都没到的跳过。顶底判先创新高或新低，还是先掉头。各行分开算。</p>',
    '<p>偏差是命中率减去当时报的平均概率。括号内是按每次独立估算的 95% 区间，行情相关时可能偏窄。每版每项未满 1,000 次，通常难以分清 3 个百分点的差别。</p>')
  return sections.join('')
}
