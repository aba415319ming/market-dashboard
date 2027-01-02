// node tests/replay.mjs 回放两次极端日。加 --interval 核对连续样本，加 --cost 核对第 3 版扣费后收益。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { aggregate, archiveDay, archivedRange, replayInputs } from '../jobs/markets.mjs'
import { calculate, estimateLiquidations, percentile, settle, sweep } from '../site/rules.js'
import { hourlyHistory, fundingHistory, periods } from './history.mjs'
import { triggerBar, sourceTimes } from '../site/engine.js'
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
    const available = oi.filter(x => x.t + H <= time && x.t >= time - 721 * H)
    ctx.oiTime = available.length ? available.at(-1).t + H : null
    // 历史对照沿用当时的成交触价口径。
    const observed=bars['1h'].slice(-720)
    ctx.points = available.length ? estimateLiquidations(observed,available,observed) : []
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
    const sources = sourceTimes(ctx, time)
    const current = calculate({
      symbol, layer, version, previous, time, price, points: sources.estimate ? points : [], sources, rank,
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
    const label = current.direction ? sideLabel(current.direction) : layer === '4h' ? '看不出方向' : '只看远近'
    if (!previous) run.first = label
    else if (previous.direction !== current.direction) run.flips.push(short(time) + ' ' + label)
    if (current.event === 'invalid') run.resets++
    if (minute) run.count++
    run.previous = current
    if (version === 'B') {
      ctx.book[layer] = { b: current }
      const a = runs.find(x => x.layer === layer && x.version === 'A')?.previous
      // 用开盘前的收盘价锁定本日第一对目标。
      ctx.scores[layer] = settle(ctx.scores[layer], a, current, ctx.raw ?? { t: time - M, h: price, l: price })
      run.pending = !!ctx.scores[layer].b.pending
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
    const pending = runs.filter(r => key === 'bull' ? r.pending : r.target?.touched).length
    return sum('yes') + '/' + n + (n ? '（' + (100 * sum('yes') / n).toFixed(2) + '%）' : '') +
      '，同分钟双穿 ' + sum('ties') + '，期末待判 ' + pending + (key === 'bull' ? '' : '，到期未触及 ' + sum('untouched'))
  }
  function line(name, runs) {
    const middle = runs.filter(r => r.layer === '4h')
    const base = middle.length ? '中层已判样本中一直看多 ' + describe(middle, 'bull') : '只看远近，不判方向'
    console.log(name + '，' + base + '，到最厚档后继续 ' + describe(runs, 'continuation'))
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

// 历史成绩用发布时的规则。只从本地指定提交读取，避免在 main 保留第二套算法。
export const costCommit = '843c27d702910d88d5df89322c353e6e5388ed35'
async function historicalRules() {
  const dir = await mkdtemp(join(tmpdir(), 'market-history-'))
  try {
    for (const file of ['rules.js', 'config.js']) {
      const source = execFileSync('git', ['show', costCommit + ':site/' + file])
      await writeFile(join(dir, file), source)
    }
    const { ALGORITHM_VERSION } = await import(pathToFileURL(join(dir, 'config.js')))
    assert.equal(ALGORITHM_VERSION, 3)
    return await import(pathToFileURL(join(dir, 'rules.js')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// 若一小时内上下都到过，回到这一小时开始前的判分状态，逐分钟核实先后。
async function resolveHour(symbol, bar, before, score) {
  const day = new Date(bar.t).toISOString().slice(0, 10)
  const minutes = (await archiveDay(symbol, day)).filter(m => m.t >= bar.t && m.t < bar.t + H)
  assert.equal(minutes.length, 60)
  assert.ok(minutes.every((m, i) => m.t === bar.t + i * M))
  assert.equal(Math.max(...minutes.map(m => m.h)), bar.h)
  assert.equal(Math.min(...minutes.map(m => m.l)), bar.l)
  let state = before
  for (const m of minutes) {
    state = score(state, null, m, false)
    if (state.finished) return state
  }
  assert.fail(symbol + ' 分钟与小时先后无法核对 ' + day)
}

const fee = 32
function profit(result, rates) {
  const { time, end, up, down, side, direction, price } = result
  const gross = direction * ((side === 1 ? up : down) / price - 1) * 10000
  // 开仓在收盘时点结算后。平仓在触及目标的小时/分钟内，计入其起点的资金费。
  let funding = 0
  for (const r of rates) {
    if (r.t > end) break
    if (r.t > time) funding += direction * r.rate * r.mark / price * 10000
  }
  return { gross, funding, net: gross - fee - funding }
}

async function trades(symbol, layer, market, bars, rates, { calculate, score }) {
  const rows = [], width = span[layer] / H
  let current, state
  for (let i = 181 * width - 1; i < market[symbol].length; i++) {
    const raw = market[symbol][i], n = (i + 1) / width
    const closed = Number.isInteger(n)
    if (closed) {
      current = calculate({
        symbol, layer, version: 'B', previous: current, price: raw.c, time: raw.t + H,
        bars: bars[symbol].slice(n - 181, n), btcBars: bars.BTC.slice(n - 181, n),
        btcPrice: market.BTC[i].c, confirm: raw.c
      })
      assert.ok(current.ok && current.version === 'B')
    }
    // 只有本层收盘才用收盘价更新判断。原始小时高低只判旧目标，判完的该小时不重开。
    const before = state
    state = score(before, closed && !before?.pending ? current : null, raw, false)
    if (!state.finished) continue
    const hourTie = state.finished.side === 0
    if (hourTie) {
      state = await resolveHour(symbol, raw, before, score)
      console.log(symbol, layers[layer] + '层小时双穿', new Date(state.finished.end).toISOString(),
        state.finished.side === 0 ? '同分钟双穿' : state.finished.side === 1 ? '先上' : '先下')
    }
    const result = state.finished
    rows.push({
      symbol, layer, hourTie, t: result.time, hit: result.hit,
      probability: result.direction > 0 ? result.probabilityUp : 1 - result.probabilityUp,
      ...(result.side ? { ...profit(result, rates), lift: .25 - result.loss } : {})
    })
  }
  assert.equal(state.count, rows.filter(r => r.hit !== null).length)
  assert.equal(state.wins, rows.reduce((wins, r) => wins + r.hit, 0))
  assert.equal(state.unresolved, rows.length - state.count)
  return rows
}

function costSummary(title, rows, hourlyOnly = false) {
  console.log(title, hourlyOnly ? '仅小时，剔除小时双穿' : '小时双穿以分钟定序')
  for (const layer of ['1h', '4h', '1d']) {
    const all = rows.filter(r => r.layer === layer)
    const settled = all.filter(r => r.hit !== null && !(hourlyOnly && r.hourTie))
    const n = settled.length, wins = settled.reduce((sum, r) => sum + r.hit, 0)
    const avg = key => (settled.reduce((sum, r) => sum + r[key], 0) / n).toFixed(2)
    assert.ok(n && settled.every(r => Number.isFinite(r.net)))
    console.log(layers[layer] + '层', wins + '/' + n, (100 * wins / n).toFixed(2) + '%',
      '每次毛收益', avg('gross'), '减资金费', avg('funding'), '再减', fee, '净收益', avg('net'),
      '基点，未定先后', all.length - n)
  }
}

export async function replayCost() {
  const baseline = await historicalRules()
  console.log('规则版本 3', costCommit.slice(0, 7), '币安 USDT 永续乙版。各段 UTC 独立预热 181 根本层 K 线。')
  console.log('本层收盘按收盘价更新方向、锁定上下 2σ。逐小时判定，结束小时过后的下一次本层收盘再开。期末未决不计。')
  console.log('每次等权，以目标成交，不复利。双边共扣 32 基点，按持仓期间结算标记价与实际费率计资金费，负值为收到。')
  console.log('结算时点与开仓重合不计，平仓所在小时起点计入。早期缺标记价以币安同合约对应 8 小时标记线开盘价估算。')
  const all = []
  for (const [start, end] of periods) {
    const date = t => new Date(t).toISOString().slice(0, 10)
    const title = date(start) + ' 至 ' + date(end - 1)
    const market = await hourlyHistory(start, end), rates = {}, rows = []
    for (const symbol of ['BTC', 'ETH']) {
      rates[symbol] = await fundingHistory(symbol, start, end)
      console.log(title, symbol, market[symbol].length, '小时，资金费', rates[symbol].length,
        '笔，其中标记线估值', rates[symbol].filter(r => r.bar).length, '笔')
    }
    for (const layer of ['1h', '4h', '1d']) {
      const bars = { BTC: aggregate(market.BTC, span[layer]), ETH: aggregate(market.ETH, span[layer]) }
      for (const symbol of ['BTC', 'ETH']) rows.push(...await trades(symbol, layer, market, bars, rates[symbol], baseline))
    }
    costSummary(title + ' 两币', rows)
    costSummary(title + ' 两币', rows, true)
    all.push(...rows)
  }
  for (const symbol of ['BTC', 'ETH']) costSummary('全期 ' + symbol, all.filter(r => r.symbol === symbol))
  costSummary('全期两币', all, true)
  costSummary('全期两币', all)
  return all
}

if (import.meta.main && process.argv.includes('--cost')) {
  await replayCost()
} else if (import.meta.main) {
  console.log('规则版本 ' + ALGORITHM_VERSION + '，币安 USDT 永续合约。判对错使用原始一分钟最高、最低，未加入无法追溯的大户和借贷快照。')
  if (continuous) {
    console.log('UTC 2026-09-01 至 2026-12-29，首尾日均含。日线预热从 2026-03-01 起，小时及持仓从 2026-08-01 起。')
    console.log('每币每层各自不重叠，跨层或跨币可能相关。分母只计有明确先后的样本，排除同分钟双穿和期末未决。')
    console.log('只有中层有方向时开判。一直看多沿用乙版锁住的上下 2σ，以上方先到为赢。')
    console.log('每根本层 K 线收盘时锁定六步中估算强平美元最多且尚未触及的一格。到下次收盘还没碰到就重选。')
    console.log('触及后从下一完整分钟起，比较原方向与反方向各 0.5σ 哪边先到，采用锁定时的 σ。没有新样本覆盖尚未判完的样本。')
    await replay('2026-09-01', 120)
  } else {
    console.log('2020 年只跑版本乙。2024 年中层另跑甲，按币安 metrics 的 count_long_short_ratio 取最近 720 个整点分位，用 sum_open_interest 估算强平。')
    for (const day of ['2020-03-12', '2024-08-05']) await replay(day)
  }
}
