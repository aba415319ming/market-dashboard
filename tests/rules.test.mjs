import assert from 'node:assert/strict'
import test from 'node:test'
import { calculate, estimateLiquidations, filterSpike, percentile, regime, score, settle, sweep, table, nextPhase, phaseLevels } from '../site/rules.js'
import { ALGORITHM_VERSION, H, M, span } from '../site/config.js'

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

test('阶段价脱离第三步，六步的概率、用时、四条路径和作废价不变', () => {
  assert.equal(ALGORITHM_VERSION, 6)
  const model = table({ price: 50000, sigma: .03, s: .2, up: [51500, 53500, 55500], down: [48800, 47000, 45200] })
  const { rows, z, routes, invalid } = model
  const probabilities = [1, .222441851970702, .294651318393661, .473379004774777, 1,
    .526620995225223, .290593242440683, .189435062723367, 0]
  const units = [null, 6.000202010116, 2.940288243710, .820512725857, 0,
    .677829850490, 2.768821203583, 6.044944312114, null]
  near(z, 1)
  assert.equal(invalid, 47088)
  near(rows[0].price, 50000 * Math.exp(.06*Math.log(2)))
  near(rows[0].near, 50000 * Math.exp(.06*Math.log(1/.75)))
  near(rows[0].end, 50000 * Math.exp(.06*Math.log(4)))
  near(rows[8].price, 50000 * Math.exp(-1.693*.06))
  near(rows[8].near, 50000 * Math.exp(-1.288*.06))
  near(rows[8].end, 50000 * Math.exp(-2.386*.06))
  assert.ok(rows.every(row => !('toUnits' in row)))
  for (let i = 0; i < rows.length; i++) {
    near(rows[i].probability, probabilities[i])
    if (units[i]!=null) near(rows[i].units, units[i])
  }
  routes.forEach((v, i) => near(v, [.294651318393661, .178727686381116, .236027752784540, .290593242440683][i]))
  assert.deepEqual(routes.map(p => Math.round(p * 100)), [29, 18, 24, 29])
  assert.deepEqual(rows.map(r => Math.round(r.probability * 100)), [100,22,29,47,100,53,29,19,0])
  assert.deepEqual(rows.map(r=>r.neutral),table({ price:50000,sigma:.03,s:0,up:[51500,53500,55500],down:[48800,47000,45200] }).rows.map(r=>r.probability))
})

test('近格、远格同一分母，零偏向、临碰到、长时间未到都数值稳定', () => {
  for (const s of [0, -.59, .59]) for (const dist of [.00000001, .6, 1.5, 4]) {
    const levels = side => [0, 1, 2].map(i => 100 * Math.exp(side * (dist + i) * .03))
    const { rows, routes, z, miss } = table({ price: 100, sigma: .03, s, up: levels(1), down: levels(-1) })
    near(rows[3].probability + rows[5].probability, 1)
    near(routes.reduce((sum, x) => sum + x), 1)
    near(z + miss, 1)
    if (s === 0) {
      near(rows[3].probability, .5, 1e-6)
      for (const row of rows) assert.equal(row.probability, row.neutral)
    }
    for (const i of [1, 2, 6, 7]) assert.ok(rows[i].probability <= rows[i < 4 ? i + 1 : i - 1].probability)
    assert.ok(rows.every(r => Number.isFinite(r.units) && r.units >= 0 && r.units <= 30))
    if (dist === 4) assert.ok(miss > 0)
  }
})

test('固定输入可重算，三层用 180 个收益率的总体标准差，ETH 取双币 m 平均', () => {
  for (const [layer, weight] of Object.entries({ '1h': 0, '4h': .45, '1d': 0 })) {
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

test('小幅反向分值为零时不下方向判断，作废后解除限制', () => {
  const bars = makeBars('4h', -.00009, 1)
  const held = update(initial, 50000, { bars })
  assert.equal(held.direction, 0)
  assert.equal(held.probability, null)
  assert.equal(held.invalid,null)
  assert.equal(score(null,held,{t:time,h:50000,l:50000}).pending,undefined)
  const reset = update(initial, 50000, { bars, low: initial.invalid })
  assert.equal(reset.event, 'invalid')
  assert.equal(reset.direction, -1)
  assert.ok(reset.probability > .5)
  const strong = update(initial, 50000, { bars: makeBars('4h', -.001, 1) })
  assert.equal(strong.direction, -1)
  const zero = calculate({ ...inputs, bars: makeBars('4h', 0) })
  assert.equal(zero.s, 0)
})

test('三类各自选最厚格，各自过线后优先最近一格，弱格退到技术位', () => {
  const sigma = initial.sigma
  const point = (d, usd, kind, side = 1) => ({ price: 50000 * Math.exp(d * sigma), usd, kind, side })
  const points = [point(.85, 100, 'estimate'), point(.92, 200, 'whale'), point(.99, 300, 'loan'), point(.95, 30000, 'whale', -1)]
  const d = calculate({ ...inputs, points })
  const expected = 50000 * Math.exp(sigma * .85)
  const level = d.up[0]
  assert.equal(level.price, Math.round(expected / 50) * 50)
  assert.equal(level.kind, 'estimate')
  assert.deepEqual(level.amounts, { estimate: 100, whale: 200, loan: 300, okx: 0, gate: 0 })
  assert.equal(level.chosen, 1)
  assert.equal(level.pickedAt,time)
  const daily = Array.from({ length: 3 }, () => ({ h: 50800, l: 49100, c: 50000 }))
  const thin = calculate({ ...inputs, daily, points: [...points, ...['loan','estimate','whale'].map(k=>point(4.4,1e5,k))] })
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
  assert.ok(touch.rows[5].probability>0)
  assert.equal(touch.bounds[0],second.price)
  near(touch.rows[2].probability+touch.rows[5].probability,1)
  near(touch.routes.reduce((n,v)=>n+v,0),1)
  const check=table({...touch,up:[second.price,third.price,third.price+500]})
  near(touch.rows[5].probability,check.rows[5].probability)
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
  assert.equal(reset.invalid, Math.round(initial.invalid * Math.exp(-2 * reset.sigma)))
  assert.equal(reset.at, reset.time)
})

test('持仓增量、两边独立扫仓、减少量扣除已扫、缺失持仓只清不增', () => {
  const bar = (i, oi, h = 100, l = 100) => ({ t: i * H, h, l, c: 100, oi })
  const simulated = rows => estimateLiquidations(rows, rows, rows)
  const rows = [bar(0, 100), bar(1, 200)]
  const p = simulated(rows)
  assert.equal(p.length, 8)
  near(p[0].price, 90.4)
  near(p[0].usd, 35 * 90.4)
  near(p[7].price, 109.6)
  near(p[7].usd, 35 * 109.6)
  const swept = simulated([...rows, bar(2, 180, 101)].reverse())
  assert.equal(swept.length, 7)
  near(swept[0].usd, p[0].usd * .9)
  near(swept.at(-1).usd, p.at(-1).usd * 180 / 190)
  const missing = simulated([...rows, bar(2, 0, 101), bar(3, 300)])
  assert.deepEqual(missing, sweep(p, 101, 100))
  assert.deepEqual(simulated([...rows, bar(721, 0)]), [])
  near(simulated([...rows, bar(2, 195, 101)]).at(-1).usd, p.at(-1).usd)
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

test('没有换算成交密集，仍可使用 90 天真实高低点', () => {
  const daily = Array.from({ length: 90 }, () => ({ h: 53000, l: 50000, c: 50000, v: 100 }))
  const noProfile = calculate({ ...inputs, daily })
  assert.equal(noProfile.up[0].source, '按波动补的')
  const historical = daily.map((bar, i) => ({ ...bar, h: i === 0 ? 51000 : 50000 }))
  assert.equal(calculate({ ...inputs, daily: historical }).up[0].source, '90 天前高')
})

test('ETH 存储、显示与触发用同一美元，独立判分继续保留完整 2σ 目标', () => {
  const price = 1493.02 * Math.exp(2 * initial.sigma)
  const bars = makeBars().map(b => ({ ...b, c: b.c / 50000 * price }))
  const args = { ...inputs, symbol: 'ETH', bars, btcBars: inputs.bars, btcPrice: 50000, price }
  const d = calculate(args)
  assert.equal(d.invalid, 1493)
  const old = { ...d, invalid: 1493.02 }
  for (const previous of [d, old]) {
    const step = low => calculate({ ...args, previous, time: time + M, low })
    assert.notEqual(step(1493.01).event, 'invalid')
    assert.equal(step(1493).event, 'invalid')
  }
  const first = score(null, d, { t: time, h: price, l: price })
  near(first.pending.down, 1493.02)
  const hit = score(first, d, { t: time + M, h: price, l: 1493.01 })
  assert.equal(hit.finished.side, -1)
  const bear = calculate({ ...inputs, bars: makeBars('4h', -.001) })
  assert.equal(bear.invalid, Math.round(inputs.price * Math.exp(2 * bear.sigma)))
  assert.equal(update(bear, bear.invalid).event, 'invalid')
})

test('30 次对 20 次仍不足以超过新门槛，对 21 次才超过', () => {
  for (const n of [20, 21]) {
    let history
    for (let i = 0; i <= 30; i++) history = score(history, initial,
      { t: time + i * M, h: i <= n ? 60000 : 50000, l: i <= n ? 50000 : 40000 })
    assert.equal(history.wins, n)
    assert.equal(history.proven, n === 21)
  }
})

const a = { ...initial, direction: -1, version: 'A', r: .8, probability: .8 }
const b = { ...initial, direction: 1, version: 'B', probability: .7 }
const candle = (i, h = 50000, l = 50000) => ({ t: time + i * M, h, l })

test('人数缺失不冻结甲，原始分钟先判旧目标，甲和配对等人数恢复再开', () => {
  const start = settle(null, a, b, candle(0))
  const paused = settle(start, null, b, candle(1))
  assert.deepEqual(paused.a.pending, start.a.pending)
  const hit = settle(paused, null, b, candle(2, 60000))
  assert.equal(hit.a.count, 1)
  assert.equal(hit.b.count, 1)
  assert.equal(hit.pairs, 1)
  assert.equal(hit.a.finished.side, 1)
  assert.equal(hit.a.pending, undefined)
  assert.equal(hit.waiting, undefined)
  assert.equal(hit.selected.pending.direction, b.direction)
  assert.equal(hit.b.pending.t, time + 2 * M)
  const again = settle(hit, { ...a, r: null }, b, candle(3, 60000))
  assert.equal(again.a.count, 1)
  assert.equal(again.a.finished, null)
  assert.equal(again.a.pending, undefined)
  assert.equal(again.pairs, 1)
  const resumed = settle(again, a, b, candle(4))
  assert.equal(resumed.a.pending.t, time + 4 * M)
  assert.equal(resumed.waiting.a.t, resumed.waiting.b.t)
  const noFeed = settle(resumed, null, null, candle(5, 60000, 40000))
  assert.equal(noFeed.a.unresolved, 1)
  assert.equal(noFeed.b.unresolved, 1)
  assert.equal(noFeed.selected.pending, undefined)
  assert.equal(noFeed.pairs, 1)
})

test('不同时间、不同起价、不同 2σ 目标不能配对，也不能把两个独立结果拼在一起', () => {
  for (const options of [{ time: time + M }, { at: time - M }, { price: 50000.01 }, { sigma: .04 }, { symbol: 'ETH' }]) {
    const candidate = { ...a, ...options }
    const start = settle(null, candidate, b, candle(0))
    assert.equal(start.waiting, undefined)
    const result = settle(start, candidate, b, candle(1, 60000))
    assert.equal(result.a.count, 1)
    assert.equal(result.b.count, 1)
    assert.equal(result.pairs, 0)
  }
  const prior = settle(null, a, b, candle(0))
  for (const key of ['up', 'down', 't']) {
    const restored = structuredClone(prior)
    restored.waiting.a[key]++
    assert.equal(settle(restored, a, b, candle(1, 60000)).pairs, 0)
  }
})

test('同一批甲乙预测按先到上方的 Brier 差和标准误切换', () => {
  let state = settle(null, a, b, candle(0))
  for (let i = 1; i <= 30; i++) {
    state = settle(state, a, b, i % 10 === 0 ? candle(i, 50000, 40000) : candle(i, 60000))
    if (i === 1) near(state.mean, .3 ** 2 - .8 ** 2)
    if (i === 29) assert.equal(state.version, 'A')
  }
  assert.equal(state.pairs, 30)
  assert.ok(state.t < -2)
  assert.equal(state.version, 'B')
  for (let i = 31; i < 100; i++) state = settle(state, a, b, candle(i, 50000, 40000))
  assert.ok(state.t > 2)
  assert.equal(state.version, 'A')
})

test('本分钟内收回只剔除触发尖峰，原始分钟仍参与判分。牛熊比较 200 日均线', () => {
  const spike = { h: 120, l: 99, c: 100 }
  const filtered = filterSpike(100, spike, .03)
  assert.equal(filtered.h, 100)
  assert.equal(filtered.l, 99)
  const outside = { ...spike, c: 118 }
  assert.equal(filterSpike(100, outside, .03), outside)
  const raw = candle(1, 60000)
  raw.c = 50000
  const start = settle(null, a, b, candle(0))
  assert.equal(filterSpike(50000, raw, .03).h, 50000)
  assert.equal(settle(start, a, b, raw).selected.finished.side, 1)
  const trend = Array.from({ length: 230 }, (_, i) => ({ c: 100 + i }))
  assert.equal(regime(trend).label, '牛')
  assert.equal(regime(trend.reverse()).label, '熊')
  assert.equal(regime(trend.slice(1)).label, '数据不够')
  assert.equal(regime(trend.map(() => ({ c: 5 }))).label, '正在换')
})

test('跌段和涨段对称。回落后各分位止于极值，恰到掉头价就换段并重锁波动', () => {
  let phase = nextPhase(null, 100, time, .03)
  for (const side of [1, -1]) {
    const extreme = phase.origin * Math.exp(side * .1)
    phase = nextPhase(phase, extreme, time + M, .1)
    const { d, turn } = phase
    assert.equal(phase.side, side)
    assert.equal(phase.extreme, extreme)
    const price = extreme * Math.exp(-side * .4 * d)
    const partial = nextPhase(phase, price, time + 2*M, .12)
    assert.deepEqual(phase, partial)
    const { chance, near:inner, median, far } = phaseLevels(partial, price)
    near(chance, .6)
    assert.equal(inner, extreme)
    near(median, extreme * Math.exp(side * d * Math.log(.6/.5)))
    near(far, extreme * Math.exp(side * d * Math.log(.6/.25)))
    const model=table({...initial,phase,price})
    const [same,opposite]=side>0?[0,8]:[8,0]
    near(model.rows[same].probability, .6)
    near(model.rows[opposite].probability, .4)
    near(model.rows[opposite].price, extreme * Math.exp(-side * d * 1.693))
    near(model.rows[opposite].near, extreme * Math.exp(-side * d * 1.288))
    near(model.rows[opposite].end, extreme * Math.exp(-side * d * 2.386))
    const retraced=phaseLevels(phase,extreme * Math.exp(-side * .8 * d))
    assert.equal(retraced.median,extreme)
    assert.equal(retraced.far,extreme)
    phase=nextPhase(phase,turn,time + 3*M,.035)
    assert.equal(phase.side,-side)
    assert.equal(phase.start,time + 3*M)
    assert.equal(phase.origin,turn)
    assert.equal(phase.d,.07)
  }
})

test('已保存的本段起点和极值能续算，判续创新高与掉头不拿第一步代替', () => {
  const phase=nextPhase(null,initial.price,time,.02)
  const d={...initial,phase,...table({...initial,phase})}
  const high=update(d,50500)
  const restored=JSON.parse(JSON.stringify(high))
  assert.deepEqual(update(restored,50200),update(high,50200))
  assert.equal(high.phase.start,time)
  assert.equal(high.phase.extreme,50500)
  const first=score(null,d,{t:time,h:d.price,l:d.price})
  const stayed=score(first,high,{t:time+M,h:d.price,l:d.price-10})
  assert.equal(stayed.rows[0].count,0)
  const result=score(stayed,high,{t:time+2*M,h:d.price+1,l:d.price})
  assert.equal(result.rows[0].hits,1)
  assert.equal(result.rows[8].hits,0)
  assert.equal(result.rows[8].count,1)
})

test('未突破且在两倍波动内的六档不换。换价时记原价与时间，下一次收盘清除', () => {
  const p=initial.down[0].price*Math.exp(1.72*initial.sigma)
  const close=update(initial,p,{bars:makeBars('4h',.001,1)})
  for (const i of [1,2,3,5,6,7]) {
    assert.equal(close.rows[i].price,initial.rows[i].price)
    assert.equal(close.rows[i].switched,undefined)
  }
  const crossed=initial.up[0].price*Math.exp(.51*initial.sigma)
  const next=update(initial,crossed)
  assert.deepEqual(next.rows[3].switched,{time:next.time,from:initial.up[0].price,to:initial.up[1].price})
  const same=update(next,crossed)
  assert.deepEqual(same.rows[3].switched,next.rows[3].switched)
  const after=update(same,crossed,{bars:makeBars('4h',.001,1)})
  assert.equal(after.rows[3].switched,undefined)
})

test('升级在本层收盘以后。小时和分钟极值都接上，重叠段和未收盘线不重复消费',()=>{
  const bar=(t,h)=>({t,o:50000,c:50000,l:50000,h})
  const args={...inputs,time:time+H+M,hourly:[bar(time-H,60000),bar(time,50500),bar(time+H,60000)]}
  assert.equal(calculate(args).phase.extreme,50500)
  const d=calculate({...args,minutes:[bar(time+M,60000),bar(time+H,51000),bar(time+H+M,60000)]})
  assert.equal(d.phase.extreme,51000)
  assert.equal(d.phase.start,time)
  const r=calculate({...args,previous:JSON.parse(JSON.stringify(d)),time:time+H+2*M})
  assert.deepEqual(r.phase,d.phase)
})

test('整点旧持仓失效，只改后备价位。新持仓补上时重选一次，不改方向和作废价',()=>{
  const sources={estimate:time,loan:null,whale:null}
  const points=[{kind:'estimate',side:1,price:51000,usd:5000000}]
  const a=calculate({...inputs,sources,points})
  assert.equal(a.up[0].kind,'estimate')
  const b=update(a,50000,{time:time+H,sources:{...sources,estimate:null},points:[]})
  assert.equal(b.up[0].kind,null)
  const c=update(b,50000,{time:time+H+M,sources:{...sources,estimate:time+H},points})
  assert.equal(c.up[0].kind,'estimate')
  assert.equal(c.up[0].price,51000)
  assert.equal(c.event,'refresh')
  assert.equal(c.invalid,a.invalid)
  assert.equal(c.at,a.at)
  assert.equal(c.direction,a.direction)
  assert.equal(c.up[0].switched.time,c.time)
})
