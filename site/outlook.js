import { history } from './history.js'
import { jst, layers, number, pct } from './config.js'

const signed = (x, digits = 2) => (x > 0 ? '+' : '') + number(x, digits)
const range = (values, format) => values?.length === 2 ? values.map(format).join(' 至 ') : '样本不足'
const interval = (metric, format) => format(metric.value) + '（' + range(metric.ci, format) + '）'

export function backtestText() {
  const { costs, baseVersion, periods } = history
  const order = ['1h','4h','1d']
  const result = order.map(key => {
    const r = costs[key]
    const tested = r.lift.ci?.[0] > 0
    const direction = tested ? '历史样本中优于只看远近' : '未证实优于只看远近'
    return '<p><b>' + layers[key] + '层，' + number(r.n) + ' 次</b>　' + direction + '。' +
      '平均报 ' + interval(r.probability, v=>pct(v,2)) + '，对 ' + number(r.wins) + ' 次，实际 ' +
      interval(r.hit, v=>pct(v,2)) + '。扣费后每次 ' + interval(r.net, v=>signed(v)) + ' 基点。' +
      '对照只看远近，平均少错 ' + interval(r.lift, v=>signed(v,5)) + ' 分。</p>'
  })
  const earlier = order.map(key => {
    const r = costs[key].window
    return layers[key] + '层 ' + number(r.n) + ' 次，' + interval(r.net, v=>signed(v))
  })
  const [start,end] = periods[1]
  return [
    '<p><b>第 ' + baseVersion + ' 版乙的历史样本</b>　BTC、ETH 合计。括号内是按月分组重抽得到的 95% 估计区间。旧版保留原方向时，报五成也曾计次。权重参考了这些数据，不能当作上线后的成绩。</p>',
    ...result,
    '<p>' + jst(start) + ' 至 ' + jst(end) + ' 前，每次扣费后净基点分别为' + earlier.join('。') + '。</p>',
    '<p>两边目标各离起点两倍波动，只看远近各有五成机会。在相同轮次比较概率和实际结果的平方误差，正数表示比只看远近好，区间跨零时还说不准。要把五成附近的抽样误差缩小到约 3 个百分点，通常要约一千次独立判断，100 次还不够。</p>',
    '<p>币安永续，本层收盘锁定目标。小时内两边都到时按分钟判先后。每轮等权，按目标价成交，扣双边 32 基点和资金费。缺结算标记价时用币安同期 8 小时标记线开盘价估计。100 基点等于 1%。</p>',
    '<p>日本时间，均不含终点。' + periods.map(([a,b])=>jst(a)+' 至 '+jst(b)).join('，') + '。</p>'
  ].join('')
}

export function multiplierText(symbol) {
  const r = history.multipliers[symbol]
  if (!r?.n) return '<p>强平估算与实绩的对照样本不足。</p>'
  return '<p>' + jst(history.start) + ' 至 ' + jst(history.end) + ' 前，Gate 永续 ' +
    number(r.n) + ' 个平常波动小时内，扫过的估算金额合计为实际强平的 ' + number(r.ratio,1) +
    ' 倍，按周重抽的 95% 估计区间为 ' + range(r.ci,v=>number(v,1)) +
    ' 倍。平常波动指小时对数涨跌的绝对值不超过此前 30 天的均方根。不能用这个倍数折算单笔或其他交易所的强平。</p>'
}
