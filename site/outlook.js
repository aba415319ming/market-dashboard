import { history } from './history.js'
import { jst, layers, number, pct } from './config.js'

const signed = (x, digits = 2) => (x > 0 ? '+' : '') + number(x, digits)
const percent = x => pct(x, 2, true)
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

export function aftershock(symbol, side, price) {
  const data = history.cascades[symbol]
  const r = side === 1 ? data?.up : side === -1 ? data?.down : null
  if (!r?.n || !Number.isFinite(price) || price <= 0) return {brief:'爆完到哪没算',detail:'<p>缺第一堆价位或历史样本。</p>'}
  const target = move => number(price * (1 + move))
  const hours = n => number(n, Number.isInteger(n) ? 0 : 1) + ' 小时'
  const normal = data.normal
  const line = (label, stat, format) => '<p>' + label + '中位数 ' + format(stat.value) +
    '，中间一半 ' + range(stat.quartiles, format) + '。中位数的 95% 估计区间 ' + range(stat.ci, format) + '。</p>'
  const brief = '估停 ' + target(r.stop.value) + '，3天 ' + pct(r.day3.value,1,true) + '，7天 ' + pct(r.day7.value,1,true)
  const detail = [
    '<p><b>' + (side > 0 ? '往上' : '往下') + '，历史 ' + r.n + ' 次</b>　假设从第一堆 ' + number(price) + ' 起算，用历次开始那一小时开盘到结束前' + (side > 0 ? '最高' : '最低') + '的变化估算停点。</p>',
    line('停点',r.stop,target),line('持续时间',r.hours,hours),
    '<p>反弹或回落从爆完那一小时的收盘价算。正数表示涨，负数表示跌。</p>',
    line('3 天后收盘涨跌',r.day3,percent),line('7 天后收盘涨跌',r.day7,percent),
    '<p>' + jst(history.start) + ' 至 ' + jst(history.end) + ' 前，末尾留 7 天跟踪。按 Gate 单侧小时真实强平超过过去 30 天同侧第 99 百分位且大于另一侧识别。连续超过起始时第 90 百分位且仍占主导的小时算同一轮。价格取币安永续，按周分组重抽估计误差，各轮后续时间可能重叠。</p>',
    '<p>平常波动里估算图可能远大于真爆，不能固定按两三倍折算。用 Gate 自己的持仓和价格复算，' +
      number(normal.n) + ' 个小时内扫过的估算总额是真实强平的 ' + number(normal.ratio,1) + ' 倍，95% 估计区间 ' +
      range(normal.ci, v=>number(v,1)) + ' 倍。平常指小时对数涨跌的绝对值不超过此前 30 天小时涨跌的均方根。币安的倍数还没有验证。</p>'
  ].join('')
  return {brief,detail}
}
