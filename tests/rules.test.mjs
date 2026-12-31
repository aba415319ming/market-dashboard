import assert from 'node:assert/strict'
import test from 'node:test'
import { calculate, estimateLiquidations, filterSpike, percentile, regime, score, settle, sweep, table } from '../site/rules.js'
import { H, M, span } from '../site/config.js'

const near = (actual, target, err = 1e-10) =>
  assert.ok(Number.isFinite(actual) && Math.abs(actual - target) < err, actual + ' ≠ ' + target)

const time = Date.UTC(2026, 11, 31)
const makeBars = (layer = '4h', trend = .001, shift = 0, vol = .01) =>
  Array.from({ length: 181 }, (_, i) => {
    const c = 50000 * Math.exp((i - 180) * trend + (i % 2) * vol)
    return { t: time + (i - 181 + shift) * span[layer], o: c, h: c, l: c, c, v: 100 + i }
  })
const inputs = { symbol: 'BTC', layer: '4h', time, price: 50000, bars: makeBars() }
const initial = calculate(inputs)
const update = (previous, price, options = {}) => calculate({ ...inputs, previous, price, time: previous.time + M, ...options })

test('4.6 验算，先比取整前的全部概率、时间、区间和作废价', () => {
  const model = table({ price: 50000, sigma: .03, s: .2, up: [51500, 53500, 55500], down: [48800, 47000, 45200] })
  const { rows, z, routes, invalid } = model
  const probabilities = [.189377764701899, .222441851970702, .294651318393661, .473379004774777, 1,
    .526620995225223, .290593242440683, .189435062723367, .148117116346489]
  const units = [5.725447043185, 6.000202010116, 2.940288243710, .820512725857, 0,
    .677829850490, 2.768821203583, 6.044944312114, 5.733557343499]
  near(z, 1)
  near(invalid, 47088.226679212436)
  near(rows[0].price, 56950.53139491049)
  near(rows[0].end, 62877.16245509074)
  near(rows[8].price, 44048.75492038318)
  near(rows[8].end, 39896.83856665347)
  near(rows[0].toUnits, 13.048820974343016)
  near(rows[8].toUnits, 13.197800619543614)
  for (let i = 0; i < rows.length; i++) {
    near(rows[i].probability, probabilities[i])
    near(rows[i].units, units[i])
  }
  routes.forEach((v, i) => near(v, [.294651318393661, .178727686381116, .236027752784540, .290593242440683][i]))
  assert.deepEqual(routes.map(p => Math.round(p * 100)), [29, 18, 24, 29])
  assert.deepEqual(rows.map(r => Math.round(r.probability * 100)), [19, 22, 29, 47, 100, 53, 29, 19, 15])
  assert.deepEqual(rows.map(r => +r.units.toFixed(1)), [5.7, 6, 2.9, .8, 0, .7, 2.8, 6, 5.7])
})

test('近格、远格同一分母，零偏向、临碰到、长时间未到都数值稳定', () => {
  for (const s of [0, -.59, .59]) for (const dist of [.00000001, .6, 1.5, 4]) {
    const levels = side => [0, 1, 2].map(i => 100 * Math.exp(side * (dist + i) * .03))
    const { rows, routes, z, miss } = table({ price: 100, sigma: .03, s, up: levels(1), down: levels(-1) })
    near(rows[3].probability + rows[5].probability, 1)
    near(routes.reduce((sum, x) => sum + x), 1)
    near(z + miss, 1)
    if (s === 0) near(rows[3].probability, .5, 1e-6)
    for (const i of [0, 1, 2, 6, 7, 8]) assert.ok(rows[i].probability <= rows[i < 4 ? i + 1 : i - 1].probability)
    assert.ok(rows.every(r => Number.isFinite(r.units) && r.units >= 0 && r.units <= 30))
    if (dist === 4) assert.ok(miss > 0)
  }
})

test('固定输入可重算，三层用 180 个收益率的总体标准差，ETH 取双币 m 平均', () => {
  for (const [layer, weight] of Object.entries({ '1h': .25, '4h': .45, '1d': .40 })) {
    const bars = makeBars(layer)
    const btc = calculate({ ...inputs, layer, bars })
    near(btc.sigma, .01 * Math.sqrt(6))
    near(btc.m, .18 / (btc.sigma * Math.sqrt(30)))
    near(btc.s, weight * Math.tanh(btc.m / 1.5))
    const eth = calculate({ ...inputs, layer, bars: makeBars(layer, -.0005), symbol: 'ETH', btcBars: bars })
    near(eth.m, .25 * btc.m)
    assert.ok(eth.up.every(step => Number.isInteger(step.price)))
    assert.ok(btc.up.every(step => step.price % 50 === 0))
  }
  const original = JSON.stringify(initial)
  update(initial, 50400)
  assert.equal(JSON.stringify(initial), original)
  assert.equal(JSON.stringify(calculate(JSON.parse(JSON.stringify(inputs)))), original)
  assert.equal(initial.up[0].source, '按波动补的')
})

test('零波动、缺根、ETH 缺 BTC 停用，不混入过期日线', () => {
  const gap = makeBars()
  gap[30].t += H
  for (const opt of [{ bars: makeBars('4h', 0, 0, 0) }, { bars: makeBars('4h', .001, 0, 0) },
    { bars: inputs.bars.slice(1) }, { bars: gap }, { symbol: 'ETH' }]) {
    const d = calculate({ ...inputs, ...opt })
    assert.equal(d.ok, false)
    assert.equal(d.reason, '数据不够，不下结论')
    assert.equal(d.price, inputs.price)
  }
})

test('720 整点按半个并列名次算分位，甲只在中层生效', () => {
  const ratios = Array.from({ length: 720 }, (_, i) => i + 1)
  assert.equal(percentile(ratios.slice(1)), null)
  assert.equal(percentile(ratios.map(() => 1)), .5)
  near(percentile(ratios), 719.5 / 720)
  const a = calculate({ ...inputs, rank: .8 })
  const b = calculate({ ...inputs, rank: .8, version: 'B' })
  near(a.s, b.s - .09)
  assert.equal(a.version, 'A')
  assert.equal(initial.version, 'B')
  for (const layer of ['1h', '1d']) assert.equal(calculate({ ...inputs, layer, bars: makeBars(layer), rank: .8 }).version, 'B')
})

test('小幅反向沿用原方向且显示 50%，作废后立即解除限制', () => {
  const bars = makeBars('4h', -.00009, 1)
  const held = update(initial, 50000, { bars })
  assert.equal(held.direction, 1)
  assert.equal(held.probability, .5)
  const reset = update(initial, 50000, { bars, low: initial.invalid })
  assert.equal(reset.event, 'invalid')
  assert.equal(reset.direction, -1)
  assert.ok(reset.probability > .5)
  const strong = update(initial, 50000, { bars: makeBars('4h', -.001, 1) })
  assert.equal(strong.direction, -1)
  const zero = calculate({ ...inputs, bars: makeBars('4h', 0) })
  assert.equal(zero.s, .01)
})

test('只累计同侧三类被迫成交，按美元加权对数均值定格，弱格退到技术位', () => {
  const sigma = initial.sigma
  const point = (d, usd, kind, side = 1) => ({ price: 50000 * Math.exp(d * sigma), usd, kind, side })
  const points = [point(.85, 100, 'estimate'), point(.92, 200, 'whale'), point(.99, 300, 'loan'), point(.95, 30000, 'whale', -1)]
  const d = calculate({ ...inputs, points })
  const expected = 50000 * Math.exp(sigma * (.85 + 2 * .92 + 3 * .99) / 6)
  const level = d.up[0]
  assert.equal(level.price, Math.round(expected / 50) * 50)
  assert.equal(level.source, '被迫成交')
  assert.deepEqual(level.amounts, { estimate: 100, whale: 200, loan: 300 })
  assert.equal(level.chosen, 1)
  near(level.threshold, 1.2 * 600 * .225 / 3.9)
  const daily = Array.from({ length: 3 }, () => ({ h: 50800, l: 49100, c: 50000 }))
  const thin = calculate({ ...inputs, daily, points: [...points, point(4.4, 1e5, 'loan')] })
  assert.equal(thin.up[0].source, '3 天前高')
  assert.equal(thin.up[0].price, 50800)
  assert.equal(thin.down[0].price, 49100)
})

test('触碰后等确认，确认越过 0.1σ 挪一格，现价越过 0.5σ 一次可挪两格', () => {
  const [first, second, third] = initial.up
  const touch = update(initial, first.price)
  assert.equal(touch.event, 'tick')
  assert.equal(touch.at, initial.at)
  assert.ok(touch.rows[3].touched)
  assert.equal(touch.rows[3].probability, null)
  assert.equal(touch.rows[5].probability, null)
  assert.equal(touch.up[0].price, first.price)
  const back = update(touch, 50000)
  assert.ok(back.rows[3].touched)
  assert.equal(back.up[0].price, first.price)
  assert.equal(update(back, 50000, { confirm: 50000 }).rows[3].touched, false)
  const one = first.price * Math.exp(.11 * initial.sigma)
  assert.equal(update(initial, one).event, 'tick')
  const moved = update(initial, one, { confirm: one })
  assert.equal(moved.event, 'break')
  assert.equal(moved.up[0].price, second.price)
  assert.equal(moved.up[1].price, third.price)
  const leap = update(initial, second.price * Math.exp(.12 * initial.sigma))
  assert.equal(leap.event, 'break')
  assert.equal(leap.up[0].price, third.price)
  assert.ok(leap.up[2].price > leap.up[1].price)
  const down = update(initial, initial.down[0].price * Math.exp(-.51 * initial.sigma))
  assert.equal(down.down[0].price, initial.down[1].price)
})

test('作废优先于收盘和冲破。收盘只收紧作废价，保留未冲破的近端', () => {
  const close = update(initial, 50300, { bars: makeBars('4h', .001, 1) })
  assert.equal(close.event, 'close')
  assert.equal(close.up[0].price, initial.up[0].price)
  assert.ok(close.invalid > initial.invalid)
  const retreat = update(close, 50000, { bars: makeBars('4h', .001, 2) })
  assert.equal(retreat.invalid, close.invalid)
  const reset = update(initial, initial.invalid, { bars: makeBars('4h', .001, 1) })
  assert.equal(reset.event, 'invalid')
  assert.equal(reset.direction, initial.direction)
  near(reset.invalid, initial.invalid * Math.exp(-2 * reset.sigma))
  assert.equal(reset.at, reset.time)
})

test('持仓增量、两边独立扫仓、减少量扣除已扫、缺失持仓只清不增', () => {
  const bar = (i, oi, h = 100, l = 100) => ({ t: i * H, h, l, c: 100, oi })
  const rows = [bar(0, 100), bar(1, 200)]
  const p = estimateLiquidations(rows)
  assert.equal(p.length, 8)
  near(p[0].price, 90.4)
  near(p[0].usd, 35 * 90.4)
  near(p[7].price, 109.6)
  near(p[7].usd, 35 * 109.6)
  const swept = estimateLiquidations([...rows, bar(2, 180, 101)].reverse())
  assert.equal(swept.length, 7)
  near(swept[0].usd, p[0].usd * .9)
  near(swept.at(-1).usd, p.at(-1).usd * 180 / 190)
  const missing = estimateLiquidations([...rows, bar(2, 0, 101), bar(3, 300)])
  assert.deepEqual(missing, sweep(p, 101, 100))
  assert.deepEqual(estimateLiquidations([...rows, bar(721, 0)]), [])
  near(estimateLiquidations([...rows, bar(2, 195, 101)]).at(-1).usd, p.at(-1).usd)
})

test('战绩使用上次锁定目标，双穿不计次，盈亏每次换手扣千分之一', () => {
  const minute = (i, h, l) => ({ t: time + i * M, h, l })
  const start = score(null, initial, minute(0, 50000, 50000))
  near(start.returnRate, -.001)
  const changed = { ...initial, direction: -1, price: 51000 }
  const interim = score(start, changed, minute(1, 51000, 50000))
  assert.deepEqual(interim.pending, start.pending)
  near(interim.returnRate, .999 ** 2 * 1.02 - 1)
  near(interim.holdRate, .02)
  const result = score(interim, changed, minute(2, start.pending.up, 51000))
  assert.deepEqual(result.last, [1])
  assert.equal(result.pending.direction, -1)
  const both = score(result, initial, minute(3, 60000, 40000))
  assert.equal(both.count, 1)
  assert.equal(both.unresolved, 1)
  assert.equal(both.finished.side, 0)
  assert.equal(both.rows.length, 9)
  assert.equal(both.rows[3].hits, 1)
  assert.equal(score(both, changed, minute(3, 60000, 40000)), both)
})

test('满 30 次后重验是否胜过瞎猜，最近 30 次单独保留', () => {
  let history
  for (let i = 0; i <= 60; i++) {
    history = score(history, initial, { t: time + i * M, h: i <= 30 ? 60000 : 50000, l: i <= 30 ? 50000 : 40000 })
    if (i === 29) assert.equal(history.proven, false)
    if (i === 30) assert.equal(history.proven, true)
  }
  assert.equal(history.proven, false)
  assert.equal(history.count, 60)
  assert.equal(history.last.length, 30)
  assert.equal(history.last.reduce((a, b) => a + b), 0)
})

test('甲乙独立判完才配对，按先到上方的 Brier 差和标准误切换', () => {
  let state
  const a = { ...initial, direction: -1, version: 'A', sigma: .04, probability: .8 }
  const b = { ...initial, direction: 1, version: 'B', sigma: .01, probability: .7 }
  const tick = (i, h, l) => { state = settle(state, a, b, { t: time + i * M, h, l }) }
  tick(0, 50000, 50000)
  tick(1, 52000, 50000)
  assert.equal(state.pairs, 0)
  assert.equal(state.b.count, 1)
  assert.equal(state.a.count, 0)
  tick(2, 60000, 50000)
  near(state.mean, .3 ** 2 - .8 ** 2)
  for (let i = 3; i <= 31; i++) {
    tick(i, i % 10 === 0 ? 50000 : 60000, i % 10 === 0 ? 40000 : 50000)
    if (i === 30) assert.equal(state.version, 'A')
  }
  assert.equal(state.pairs, 30)
  assert.ok(state.t < -2)
  assert.equal(state.version, 'B')
  for (let i = 32; i < 100; i++) tick(i, 50000, 40000)
  assert.ok(state.t > 2)
  assert.equal(state.version, 'A')
})

test('插针两分钟内收回才剔除。牛熊只看 200 日均线及 30 日前均线', () => {
  const spike = { h: 120, l: 99, c: 118 }
  const filtered = filterSpike(100, spike, [{ c: 116 }, { c: 100 }], .03)
  assert.equal(filtered.h, 100)
  assert.equal(filtered.l, 99)
  assert.equal(filterSpike(100, spike, [{ c: 116 }, { c: 115 }, { c: 102 }], .03), spike)
  const trend = Array.from({ length: 230 }, (_, i) => ({ c: 100 + i }))
  assert.equal(regime(trend).label, '牛')
  assert.equal(regime(trend.reverse()).label, '熊')
  assert.equal(regime(trend.slice(1)).label, '数据不够')
  assert.equal(regime(trend.map(() => ({ c: 5 }))).label, '正在换')
})
