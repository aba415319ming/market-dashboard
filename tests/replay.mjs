// 单独运行 node tests/replay.mjs。只请求两个指定的 UTC 日期及其预热数据。
import assert from 'node:assert/strict'
import { aggregate, replayInputs } from '../jobs/markets.mjs'
import { calculate, estimateLiquidations, filterSpike, percentile, settle, sweep } from '../site/rules.js'
import { H, M, jst, layers, sideLabel, span } from '../site/config.js'

const intervals = { '1h': 15 * M, '4h': H, '1d': 4 * H }
const short = t => jst(t).slice(5)

function start(symbol, { bars, metrics }, day) {
  const minutes = bars['1m']
  assert.equal(minutes.length, 1440)
  assert.ok(minutes.every((x, i) => x.t === Date.parse(day) + i * M && x.source === '币安归档'))
  const hours = metrics.filter(x => x.t % H === 0)
  const oi = hours.map(({ t, oi }) => ({ t: t - H, oi }))
  const runs = ['1h', '4h', '1d'].map(layer => ({ layer, version: 'B' }))
  if (day === '2024-08-05') runs.splice(1, 0, { layer: '4h', version: 'A' })
  for (const run of runs) {
    run.flips = []
    run.resets = 0
    run.count = 0
    run.history = bars[run.layer].length
  }
  return { symbol, bars, minutes, hours, oi, runs, candles: [], scores: {}, spikes: 0, price: bars['1h'].at(-1).c }
}

function updateInputs(ctx, i, time) {
  const { bars, minutes, candles, hours, runs, oi } = ctx
  const sigma = runs.find(r => r.layer === '4h' && r.version === 'B').previous?.sigma
  const minute = i < 0 ? null : filterSpike(ctx.price, minutes[i], minutes.slice(i + 1, i + 3), sigma)
  ctx.minute = minute
  if (minute) {
    if (minute.spike) ctx.spikes++
    ctx.price = minute.c
    candles.push(minute)
    ctx.points = sweep(ctx.points, minute.h, minute.l)
    for (const layer of Object.keys(layers)) {
      if (time % span[layer] !== 0) continue
      const completed = aggregate(candles.slice(-span[layer] / M), span[layer], M)
      assert.equal(completed.length, 1)
      bars[layer].push(completed[0])
    }
  }
  if (time % H === 0) {
    const samples = hours.filter(x => x.t <= time).slice(-720)
    if (hours.length) {
      assert.equal(samples.length, 720)
      assert.ok(samples.every((x, i) => x.t === samples[0].t + i * H))
    }
    ctx.rank = percentile(samples.map(x => x.ratio))
    // 只允许已收盘小时对应的持仓参与开仓，未发布的尾部不补。
    ctx.points = oi.length ? estimateLiquidations(bars['1h'], oi.filter(x => x.t + H <= time)) : []
  }
}

function evaluate(ctx, btc, time) {
  const { symbol, bars, runs, rank, price, points, minute } = ctx
  for (const run of runs) {
    const { layer, version, previous } = run
    const current = calculate({
      symbol, layer, version, previous, time, price, points, rank,
      bars: bars[layer], daily: bars['1d'], btcBars: btc.bars[layer], btcPrice: btc.price,
      high: minute?.h, low: minute?.l, confirm: time % intervals[layer] === 0 ? price : null
    })
    if (!current.ok) {
      // 上市不足 181 日时，保留现价与明确故障，禁止填入现货或短历史。
      assert.equal(symbol, 'ETH')
      assert.equal(layer, '1d')
      assert.ok(bars[layer].length < 181)
      assert.equal(current.reason, '数据不够，不下结论')
      run.reason = current.reason
      continue
    }
    assert.equal(current.version, version)
    assert.equal(current.rows.length, 9)
    assert.ok(current.rows.every(r => Number.isFinite(r.price) && (r.probability === null || r.probability >= 0 && r.probability <= 1)))
    if (!previous) run.first = sideLabel(current.direction)
    else if (previous.direction !== current.direction) run.flips.push(short(time) + ' ' + sideLabel(current.direction))
    if (current.event === 'invalid') run.resets++
    if (minute) run.count++
    run.previous = current
    if (version === 'B') {
      const a = runs.find(x => x.layer === layer && x.version === 'A')?.previous
      // 用开盘前的收盘价锁定本日第一对目标。
      ctx.scores[layer] = settle(ctx.scores[layer], a, current, minute ?? { t: time - M, h: price, l: price })
    }
  }
}

function report(ctx) {
  console.log(ctx.symbol + '  共 ' + ctx.minutes.length + ' 分钟，剔除插针 ' + ctx.spikes + ' 根')
  for (const { layer, version, first, flips, resets, history, count, reason } of ctx.runs) {
    const label = '  ' + layers[layer] + '层' + (version === 'A' ? '甲' : '乙') + '，预热 ' + history + ' 根'
    if (reason) {
      console.log(label + '，' + reason + '。币安永续首根日线为 ' + jst(ctx.bars[layer][0].t) + '，不计方向和作废。')
    } else {
      assert.equal(count, 1440)
      console.log(label + '，' + count + '/1440，起始' + first + '，改向 ' + (flips.join('、') || '无') + '，作废 ' + resets + ' 次')
    }
  }
}

console.log('币安 USDT 永续合约，按指定 UTC 日回放，报告时间为日本时间。分钟结束时按该根最高、最低和收盘判定。')
console.log('2020 年只跑版本乙。2024 年中层另跑甲，按币安 metrics 的 count_long_short_ratio 取最近 720 个整点分位，用 sum_open_interest 估算强平。')
console.log('未加入事后无法取得的大户和借贷快照。日线按 UTC 0 时收盘。')
for (const day of ['2020-03-12', '2024-08-05']) {
  console.log('\n' + day + ' UTC  ' + short(Date.parse(day)) + ' 至 ' + short(Date.parse(day) + span['1d']))
  const markets = []
  for (const symbol of ['BTC', 'ETH']) markets.push(start(symbol, await replayInputs(symbol, day), day))
  for (let i = -1; i < 1440; i++) {
    const time = Date.parse(day) + (i + 1) * M
    for (const ctx of markets) updateInputs(ctx, i, time)
    for (const ctx of markets) evaluate(ctx, markets[0], time)
  }
  for (const ctx of markets) report(ctx)
}
