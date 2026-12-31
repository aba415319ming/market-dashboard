// node tests/replay.mjs 回放两次极端日。加 --interval 单独核对连续样本。
import assert from 'node:assert/strict'
import { aggregate, archivedRange, replayInputs } from '../jobs/markets.mjs'
import { calculate, estimateLiquidations, percentile, settle, sweep } from '../site/rules.js'
import { triggerBar } from '../site/engine.js'
import { H, M, D, ALGORITHM_VERSION, jst, layers, sideLabel, span } from '../site/config.js'

const continuous = process.argv.includes('--interval')
const intervals = { '1h': 15 * M, '4h': H, '1d': 4 * H }
const short = t => jst(t).slice(5)

function start(symbol, { bars, metrics }, day, days = 1) {
  const minutes = bars['1m']
  assert.equal(minutes.length, 1440 * days)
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
    run.bull = { yes: 0, no: 0, ties: 0 }
    run.continuation = { yes: 0, no: 0, ties: 0, untouched: 0 }
  }
  return { symbol, bars, minutes, hours, oi, runs, book: {}, candles: [], scores: {}, spikes: 0, price: bars['1h'].at(-1).c }
}

function updateInputs(ctx, i, time) {
  const { bars, minutes, candles, hours, oi } = ctx
  ctx.raw = i < 0 ? null : minutes[i]
  const minute = ctx.raw && triggerBar(ctx, ctx.raw)
  ctx.minute = minute
  if (minute) {
    if (minute !== ctx.raw) ctx.spikes++
    ctx.price = minute.c
    candles.push(ctx.raw)
    ctx.points = sweep(ctx.points, minute.h, minute.l)
    for (const layer of Object.keys(layers)) {
      if (time % span[layer] !== 0) continue
      const completed = aggregate(candles.slice(-span[layer] / M), span[layer], M)
      assert.equal(completed.length, 1)
      bars[layer].push(completed[0])
    }
  }
  if (time % H === 0) {
    const samples = continuous ? [] : hours.filter(x => x.t <= time).slice(-720)
    if (!continuous && hours.length) {
      assert.equal(samples.length, 720)
      assert.ok(samples.every((x, i) => x.t === samples[0].t + i * H))
    }
    ctx.rank = percentile(samples.map(x => x.ratio))
    // 只允许已收盘小时对应的持仓参与开仓，未发布的尾部不补。
    ctx.points = oi.length ? estimateLiquidations(bars['1h'].slice(-720), oi.filter(x => x.t + H <= time && x.t >= time - 721 * H)) : []
  }
}

// 每币每层只允许一个在途样本。未碰到就等到下次收盘重选，碰到后锁住
// 当时的价位、方向和 σ，从下一整分钟起比较两侧同样远的点，直至有结果。
function checkContinuation(run, current, raw, time) {
  const stats = run.continuation, p = run.target
  if (p && raw) {
    if (!p.touched) {
      p.touched = p.side === 1 ? raw.h >= p.price : raw.l <= p.price
    } else {
      const up = raw.h >= p.high, down = raw.l <= p.low
      if (up || down) {
        if (up && down) stats.ties++
        else if (up === (p.side === 1)) stats.yes++
        else stats.no++
        delete run.target
      }
    }
  }
  if (time % span[run.layer] !== 0 || run.target?.touched) return
  if (run.target) stats.untouched++
  delete run.target
  // 六步中由估算强平定出的最厚小格。与保留价位一致，不混入真实爆仓量。
  const choices = [...current.up, ...current.down].filter(p => !p.touched && p.amounts.estimate > 0)
    .sort((a, b) => b.amounts.estimate - a.amounts.estimate)
  if (!choices.length || choices[0].amounts.estimate === choices[1]?.amounts.estimate) return
  const price = choices[0].price
  const gap = Math.exp(.5 * current.sigma)
  run.target = { price, side: price > current.price ? 1 : -1, high: price * gap, low: price / gap, touched: false }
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
      ctx.book[layer] = { b: current }
      const a = runs.find(x => x.layer === layer && x.version === 'A')?.previous
      // 用开盘前的收盘价锁定本日第一对目标。
      ctx.scores[layer] = settle(ctx.scores[layer], a, current, ctx.raw ?? { t: time - M, h: price, l: price })
      const result = ctx.scores[layer].b.finished
      if (result) run.bull[result.side === 1 ? 'yes' : result.side === -1 ? 'no' : 'ties']++
      if (continuous) checkContinuation(run, current, ctx.raw, time)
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
      assert.equal(count, ctx.minutes.length)
      console.log(label + '，' + count + '/1440，起始' + first + '，改向 ' + (flips.join('、') || '无') + '，作废 ' + resets + ' 次')
    }
  }
}

async function intervalInputs(symbol, from, end) {
  const dailyStart = Date.parse('2026-03-01'), hourStart = Date.parse('2026-08-01')
  assert.ok(hourStart >= dailyStart && from >= hourStart + 30 * D && end > from)
  const daily = await archivedRange(symbol, '1d', dailyStart, from)
  const hours = await archivedRange(symbol, '1h', hourStart, from)
  const minutes = await archivedRange(symbol, '1m', from, end)
  const metrics = await archivedRange(symbol, 'metrics', hourStart, end)
  assert.equal(daily.length, (from - dailyStart) / D)
  assert.equal(hours.length, (from - hourStart) / H)
  const snapshots = metrics.filter(x => x.t % H === 0)
  assert.equal(snapshots.filter(x => x.oi > 0).length, (end - hourStart) / H)
  console.log(symbol, '归档分钟', minutes.length, '整点持仓', snapshots.length, '/', (end - hourStart) / H)
  return { bars: { '1m': minutes, '1h': hours, '4h': aggregate(hours, 4 * H), '1d': daily }, metrics }
}

function summary(markets) {
  function describe(runs, key) {
    const sum = field => runs.reduce((n, r) => n + r[key][field], 0)
    const n = sum('yes') + sum('no')
    const pending = runs.filter(r => key === 'bull' ? r.count : r.target?.touched).length
    return sum('yes') + '/' + n + (n ? '（' + (100 * sum('yes') / n).toFixed(2) + '%）' : '') +
      '，同分钟双穿 ' + sum('ties') + '，期末待判 ' + pending + (key === 'bull' ? '' : '，到期未触及 ' + sum('untouched'))
  }
  function line(name, runs) {
    console.log(name + '，一直看多 ' + describe(runs, 'bull') + '，到最厚档后继续 ' + describe(runs, 'continuation'))
  }
  const all = markets.flatMap(m => m.runs)
  for (const market of markets) {
    console.log(market.symbol + ' 触发用的异常分钟过滤或暂缓 ' + market.spikes + ' 次，判分始终使用原始高低。')
    for (const run of market.runs) line(market.symbol + ' ' + layers[run.layer] + '层', [run])
  }
  for (const [key, label] of Object.entries(layers)) line('两币 ' + label + '层', all.filter(r => r.layer === key))
  line('两币三层合计', all)
}

async function replay(day, days = 1) {
  const from = Date.parse(day), end = from + days * D
  console.log('\n' + day + ' UTC 起，共 ' + days + ' 天。日本时间 ' + jst(from) + ' 至 ' + jst(end) + '，不含终点。')
  const markets = []
  for (const symbol of ['BTC', 'ETH']) {
    const input = continuous ? await intervalInputs(symbol, from, end) : await replayInputs(symbol, day)
    markets.push(start(symbol, input, day, days))
  }
  for (let i = -1; i < 1440 * days; i++) {
    const time = from + (i + 1) * M
    for (const ctx of markets) updateInputs(ctx, i, time)
    for (const ctx of markets) evaluate(ctx, markets[0], time)
  }
  if (continuous) {
    for (const ctx of markets) for (const run of ctx.runs) {
      assert.equal(run.count, days * 1440)
      assert.equal(run.bull.yes + run.bull.no, ctx.scores[run.layer].b.count)
    }
    summary(markets)
  } else for (const ctx of markets) report(ctx)
}

console.log('规则版本 ' + ALGORITHM_VERSION + '，币安 USDT 永续合约。判对错使用原始一分钟最高、最低，未加入无法追溯的大户和借贷快照。')
if (continuous) {
  console.log('UTC 2026-09-01 至 2026-12-29，首尾日均含。日线预热从 2026-03-01 起，小时及持仓从 2026-08-01 起。')
  console.log('每币每层各自不重叠，跨层或跨币可能相关。分母只计有明确先后的样本，排除同分钟双穿和期末未决。')
  console.log('一直看多沿用乙版每次开判时锁住的上下 2σ，以上方先到为赢，判完才开下一次。')
  console.log('每根本层 K 线收盘时锁定六步中估算强平美元最多且尚未触及的一格。到下次收盘还没碰到就重选。')
  console.log('触及后从下一完整分钟起，比较原方向与反方向各 0.5σ 哪边先到，采用锁定时的 σ。没有新样本覆盖尚未判完的样本。')
  await replay('2026-09-01', 120)
} else {
  console.log('2020 年只跑版本乙。2024 年中层另跑甲，按币安 metrics 的 count_long_short_ratio 取最近 720 个整点分位，用 sum_open_interest 估算强平。')
  for (const day of ['2020-03-12', '2024-08-05']) await replay(day)
}
