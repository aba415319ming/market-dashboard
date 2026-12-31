// 时间、收盘线、分钟极值和快照均由调用方给出。价格用 USDT，概率和涨跌幅用小数。
import { coins, span, H as HOUR } from './config.js'
const WEIGHT = { '1h': .25, '4h': .45, '1d': .40 }
const positive = x => Number.isFinite(x) && x > 0
const bounded = x => Math.min(1, Math.max(0, x))
const amounts = () => ({ estimate: 0, whale: 0, loan: 0 })
const total = a => a.estimate + a.whale + a.loan
const distance = (p, from, side) => side * ln(p / from)
const shifted = (p, d) => p * exp(d)
const last = list => list?.[list.length - 1]

// 不同浏览器的原生超越函数末位可能相差一个浮点间隔。先缩小自变量，
// 再按相同次序做四则运算，端上与任务可逐位复算。以下展开的截断误差小于 1e-17。
const LN2_HI = .6931471803691238, LN2_LO = 1.9082149292705877e-10
function ln(x) {
  if (!positive(x)) return x === 0 ? -Infinity : x === Infinity ? Infinity : NaN
  let k = 0
  while (x > Math.SQRT2) { x /= 2; k++ }
  while (x < Math.SQRT1_2) { x *= 2; k-- }
  // ln(x) = 2 atanh(z)，|z| ≤ 0.172。
  const z = (x - 1) / (x + 1), square = z * z
  let sum = 1 / 21
  for (let n = 19; n > 0; n -= 2) sum = 1 / n + sum * square
  return k * LN2_HI + (k * LN2_LO + 2 * z * sum)
}
function expm1(x) {
  if (Math.abs(x) > .5) return exp(x) - 1
  let sum = 1
  for (let n = 16; n >= 2; n--) sum = 1 + x * sum / n
  return x * sum
}
function exp(x) {
  if (x < -746) return 0
  if (x > 709.782712893384) return Infinity
  const k = Math.min(1023, Math.max(-1074, Math.round(x / Math.LN2)))
  const reduced = (x - k * LN2_HI) - k * LN2_LO
  return (1 + expm1(reduced)) * 2 ** k
}
function tanh(x) {
  const e = expm1(-2 * Math.abs(x))
  return -Math.sign(x) * e / (2 + e)
}
function sinPi(x) {
  const k = Math.round(x), r = Math.PI * (x - k)
  let sum = 1
  for (let n = 21; n >= 3; n -= 2) sum = 1 - r * r * sum / (n * (n - 1))
  return (k % 2 ? -r : r) * sum
}

export function percentile(ratios = []) {
  const values = ratios.slice(-720)
  if (values.length !== 720 || !values.every(positive)) return null
  const r = last(values)
  return values.reduce((n, x) => n + (x < r ? 1 : x === r ? .5 : 0), 0) / 720
}

function momentum(bars, partialPrice, interval) {
  // 盘中重定时，未收盘的这根占一个位置，共计仍为 181 根。
  const partial = positive(partialPrice)
  const start = bars.length - (partial ? 180 : 181)
  if (start < 0) return null
  const first = bars[start].c
  if (!positive(first)) return null
  let prev = first, mean = 0, variance = 0
  for (let i = 1; i <= 180; i++) {
    const live = partial && i === 180
    const close = live ? partialPrice : bars[start + i].c
    if (!positive(close) || (!live && bars[start + i].t - bars[start + i - 1].t !== interval)) return null
    const step = ln(close / prev)
    const delta = step - mean
    mean += delta / i
    variance += delta * (step - mean)
    prev = close
  }
  const sigma = Math.sqrt(variance / 180 * 6)
  // 等比序列的真实波动为零，浮点除法和对数仍可能残留几个末位的噪声。
  if (!positive(sigma) || sigma <= 8 * Number.EPSILON) return null
  return { sigma, m: ln(prev / first) / (sigma * Math.sqrt(30)) }
}

function signal(m, layer, rank, previous, reset) {
  const r = layer === '4h' && Number.isFinite(rank) && rank >= 0 && rank <= 1 ? rank : null
  const raw = WEIGHT[layer] * tanh(m / 1.5) - (r === null ? 0 : .15 * (2 * r - 1))
  const proposed = Math.sign(raw) || previous?.direction || 1
  const held = !reset && previous && proposed !== previous.direction && Math.abs(raw) < .06
  const direction = held ? previous.direction : proposed
  const s = held ? 0 : direction * Math.max(.01, Math.abs(raw))
  return { version: r === null ? 'B' : 'A', m, r, s, direction, probability: 1 / (1 + exp(-Math.abs(s))) }
}

// 将对数距离都除以 σ，漂移与波动也同样缩放，数值不受币价大小影响。
function passage(a, b, signedS) {
  const theta = signedS / 2, v = .9, mu = theta * v ** 2 / 2, L = a + b
  const g = theta === 0 ? b / L : theta > 0
    ? expm1(-theta * b) / expm1(-theta * L)
    : exp(theta * a) * expm1(theta * b) / expm1(theta * L)
  const scale = exp(mu * a / v ** 2) * Math.PI * v ** 2 / L ** 2
  const base = mu ** 2 / (2 * v ** 2)
  const frequency = Math.PI ** 2 * v ** 2 / (2 * L ** 2)
  const terms = [], rates = []
  function cdf(t) {
    // 极近的目标在极短时间内只有最近的镜像项有贡献。避免级数项数随距离趋零而发散。
    if (frequency * t < .0001) {
      const root = v * Math.sqrt(t)
      if ((a - mu * t) / root > 39) return 0
      return normalTail((a - mu * t) / root) + exp(theta * a) * normalTail((a + mu * t) / root)
    }
    let sum = 0
    const limit = Math.floor(Math.sqrt(43 / (frequency * t)))
    for (let n = 1; n <= limit; n++) {
      if (rates[n] === undefined) {
        rates[n] = base + n * n * frequency
        const wave = a <= b ? sinPi(n * a / L) : (n % 2 ? 1 : -1) * sinPi(n * b / L)
        terms[n] = scale * n * wave / rates[n]
      }
      sum += terms[n] * exp(-rates[n] * t)
    }
    return bounded(g - sum)
  }
  const f = cdf(30)
  function quantile(q) {
    if (f <= 0) return null
    let lo = 0, hi = 30
    for (let i = 0; i < 43; i++) {
      const mid = (hi + lo) / 2
      if (cdf(mid) < f * q) lo = mid
      else hi = mid
    }
    return (hi + lo) / 2
  }
  return { f, quantile }
}

// 标准正态右尾。短时分支中仅用于求中位数和四分位数。
function normalTail(x) {
  if (x < 0) return 1 - normalTail(-x)
  if (x >= 8.3) return 0
  let term = x, sum = term
  for (let k = 3; k <= 221; k += 2) {
    term *= x * x / k
    sum += term
    if (term <= 1e-16 * sum) break
  }
  return Math.max(0, .5 - sum * exp(-x * x / 2) / Math.sqrt(2 * Math.PI))
}

function pathPoint(point, side, step, price) {
  const { price: p, end, touched, source = '价位', amounts: money = amounts() } =
    typeof point === 'number' ? { price: point } : point
  return { side, step, price: p, ...(end === undefined ? {} : { end }),
    change: p / price - 1, touched: Boolean(touched || side * (price - p) >= 0), source, amounts: money }
}

export function table({ price, sigma, s, up, down, direction = Math.sign(s) || 1 }) {
  const sides = [up, down].map((points, i) => {
    const side = i ? -1 : 1
    const levels = points.map((p, k) => pathPoint(p, side, k + 1, price))
    const third = levels[2].price
    levels.push(pathPoint({
      price: shifted(third, side * .86 * sigma), end: shifted(third, side * 4.16 * sigma), source: '第三步外推'
    }, side, 4, price))
    return levels
  })
  const stats = sides.map((rows, i) => {
    const opposite = sides[1 - i][0]
    const b = distance(opposite.price, price, opposite.side) / sigma
    return rows.map(row => {
      if (opposite.touched) return { f: 0 }
      if (row.touched) return { f: 1 }
      return passage(distance(row.price, price, row.side) / sigma, b, s * row.side)
    })
  })
  const z = stats[0][0].f + stats[1][0].f
  for (const [i, rows] of sides.entries()) {
    rows.forEach((row, k) => {
      const { f, quantile } = stats[i][k]
      row.probability = quantile && z > 0 ? bounded(f / z) : null
      row.units = quantile ? quantile(k === 3 ? .25 : .5) : null
      if (k === 3) row.toUnits = quantile ? quantile(.75) : null
    })
  }
  const [u, d] = stats
  const routes = z > 0 ? [u[1].f, u[0].f - u[1].f, d[0].f - d[1].f, d[1].f].map(x => bounded(x / z))
    : [null, null, null, null]
  const now = { side: 0, step: 0, price, change: 0, touched: false, source: '现价', amounts: amounts(), probability: 1, units: 0 }
  const rows = [...sides[0].reverse(), now, ...sides[1]]
  return { rows, routes, z, miss: rows[3].touched && rows[5].touched ? null : bounded(1 - z), invalid: shifted(price, -2 * direction * sigma) }
}

export function sweep(points, high, low) {
  return points.filter(p => p.side === 1 ? p.price > high : p.price < low)
}

const leverage = [[10, .35], [25, .30], [50, .25], [100, .10]]
export function estimateLiquidations(hourly, oi = hourly) {
  const byTime = new Map(oi.filter(x => positive(x.oi)).map(x => [x.t, x.oi]))
  const ordered = hourly.slice().sort((a, b) => a.t - b.t)
  const bars = ordered.filter(bar => bar.t > last(ordered).t - 720 * HOUR)
  const buckets = new Map()
  for (const side of [1, -1]) {
    let open = []
    for (const { t, h, l, c } of bars) {
      if (![h, l, c].every(positive)) continue
      let swept = 0
      open = open.filter(p => {
        if (side === 1 ? p.price > h : p.price < l) return true
        swept += p.quantity
        return false
      })
      const prev = byTime.get(t - HOUR), current = byTime.get(t)
      if (!prev || !current) continue
      const delta = current - prev
      if (delta > 0) {
        const entry = (h + l + c) / 3
        for (const [multiple, weight] of leverage) {
          open.push({ quantity: delta * weight, price: entry * (1 + side * (1 / multiple - .004)) })
        }
      } else if (-delta > swept && prev > swept) {
        const surviving = bounded(current / (prev - swept))
        for (const p of open) p.quantity *= surviving
      }
    }
    for (const { price, quantity } of open) {
      const key = side + '/' + Math.floor(ln(price) * 1000)
      const bucket = buckets.get(key) ?? { side, usd: 0, log: 0 }
      const usd = quantity * price
      bucket.usd += usd
      bucket.log += usd * ln(price)
      buckets.set(key, bucket)
    }
  }
  return [...buckets.values()].filter(x => positive(x.usd)).map(({ side, usd, log }) =>
    ({ price: exp(log / usd), usd, side, kind: 'estimate' })).sort((a, b) => a.price - b.price)
}

function average(bars) {
  return bars.reduce((sum, bar) => sum + bar.c, 0) / bars.length
}

export function regime(daily = []) {
  const recent = daily.slice(-230)
  if (recent.length < 230 || !recent.every(b => positive(b.c))) return { label: '数据不够', change: null, ma: null }
  const ma = average(recent.slice(30)), old = average(recent.slice(0, 200))
  const change = last(recent).c / ma - 1
  const label = change > 0 && ma > old ? '牛' : change < 0 && ma < old ? '熊' : '正在换'
  return { label, change, ma }
}

function references(daily) {
  const refs = []
  const add = (price, source) => { if (positive(price)) refs.push({ price, source }) }
  for (const n of [3, 14, 90, 365]) {
    let bars = daily.slice(-n)
    if (n === 365) {
      // 一年高低只取允许的 2026-03-01 UTC 以后的部分。
      bars = bars.filter(bar => bar.t >= 1772323200000)
      if (bars.length <= 90) continue
    } else if (bars.length < n) continue
    add(Math.max(...bars.map(b => b.h)), bars.length + ' 天前高')
    add(Math.min(...bars.map(b => b.l)), bars.length + ' 天前低')
  }
  for (const n of [20, 50, 200]) {
    if (daily.length >= n) add(average(daily.slice(-n)), n + ' 日均线')
  }
  if (daily.length >= 90) {
    // 按典型价将日成交量落入 0.1% 对数格，取成交量最大的格。
    const bins = new Map()
    for (const { h, l, c, v } of daily.slice(-90)) {
      if (![h, l, c, v].every(positive)) continue
      const p = (h + l + c) / 3
      const key = Math.floor(ln(p) * 1000)
      const bin = bins.get(key) ?? { sum: 0, v: 0 }
      bin.v += v
      bin.sum += p * v
      bins.set(key, bin)
    }
    const densest = [...bins.values()].sort((a, b) => b.v - a.v)[0]
    if (densest) add(densest.sum / densest.v, '90 天成交密集')
  }
  return refs
}

function chooseStep(anchor, side, sigma, tick, points, threshold, refs) {
  const cells = Array.from({ length: 4 }, amounts)
  const logs = [0, 0, 0, 0]
  for (const p of points) {
    const d = distance(p.price, anchor, side) / sigma
    if (d < .6 - 1e-12 || d > 1.5 + 1e-12) continue
    const i = Math.min(3, Math.floor((d - .6 + 1e-12) / .225))
    cells[i][p.kind] += p.usd
    logs[i] += p.usd * ln(p.price)
  }
  const best = cells.reduce((index, cell, i) => total(cell) > total(cells[index]) ? i : index, 0)
  const largest = total(cells[best])
  let source, price, money = amounts(), chosen = null
  if (largest > 0 && largest >= threshold) {
    price = exp(logs[best] / largest)
    money = cells[best]
    chosen = best
    source = '被迫成交'
  } else {
    let near = Infinity
    for (const ref of refs) {
      const d = distance(ref.price, anchor, side) / sigma
      if (d >= .6 - 1e-12 && d <= 1.5 + 1e-12 && d < near) {
        near = d
        source = ref.source
        price = ref.price
      }
    }
    if (price === undefined) {
      price = shifted(anchor, side * 1.05 * sigma)
      source = '按波动补的'
    }
  }
  price = Math.round(price / tick) * tick
  // 极小波动时，舍入不能令两格重叠。
  if (side * (price - anchor) <= 0) price = (side > 0 ? Math.floor(anchor / tick) + 1 : Math.ceil(anchor / tick) - 1) * tick
  return { price, source, amounts: money, cells, chosen, anchor, sigma, threshold, touched: false }
}

function ladder(previous, side, ctx) {
  const { price, sigma, tick, points, refs, confirm, high, low, oldSigma, event } = ctx
  const crossed = p => distance(side === 1 ? high : low, p.price, side) / oldSigma
  const confirmed = p => positive(confirm) && distance(confirm, p.price, side) / oldSigma >= .1 - 1e-12
  const broken = previous.length && (confirmed(previous[0]) || crossed(previous[0]) >= .5 - 1e-12)
  let keep
  if (event === 'tick') keep = previous
  else if (broken) keep = previous.filter(p => !confirmed(p) && crossed(p) < .1 - 1e-12)
  else if (previous.length && Math.abs(distance(previous[0].price, price, side)) <= 1.5 * sigma) keep = previous.slice(0, 1)
  else keep = []
  const result = keep.map(p => ({
    ...p, touched: crossed(p) >= 0 || (p.touched && !positive(confirm))
  }))
  if (result.length === 3) return result
  let sum = 0
  const eligible = points.filter(p => {
    if (p.side !== side || !positive(p.price) || !positive(p.usd) || !['estimate', 'whale', 'loan'].includes(p.kind)) return false
    const d = distance(p.price, price, side) / sigma
    if (d >= .6 - 1e-12 && d <= 4.5 + 1e-12) sum += p.usd
    return d > 0
  })
  const threshold = 1.2 * sum * .225 / (4.5 - .6)
  while (result.length < 3) {
    result.push(chooseStep(last(result)?.price ?? price, side, sigma, tick, eligible, threshold, refs))
  }
  return result
}

// confirm 只在对应的 15 分钟、1 小时、4 小时收盘时传入。
export function calculate({
  symbol, layer, price, time, bars = [], btcBars = [], btcPrice, daily = [], points = [], rank = null,
  previous = null, version = 'A', high = price, low = price, confirm = null, reset = false
}) {
  const failed = { ok: false, symbol, layer, price, time, reason: '数据不够，不下结论' }
  if (!WEIGHT[layer] || !positive(price) || bars.length < 181 || !positive(last(bars)?.c)) return failed
  const old = previous?.ok && previous.layer === layer && previous.symbol === symbol ? previous : null
  high = Math.max(price, positive(high) ? high : price)
  low = Math.min(price, positive(low) ? low : price)
  const invalidated = old && (old.direction > 0 ? low <= old.invalid : high >= old.invalid)
  const closed = old && last(bars).t !== old.lastBar.t
  const broken = (p, side) => distance(side === 1 ? high : low, p.price, side) >= (.5 - 1e-12) * old.sigma ||
    (positive(confirm) && distance(confirm, p.price, side) >= (.1 - 1e-12) * old.sigma)
  const event = !old ? 'initial' : invalidated || reset ? 'invalid' : closed ? 'close' :
    broken(old.up[0], 1) || broken(old.down[0], -1) ? 'break' : 'tick'
  let state
  if (event === 'tick') {
    const { at, version, direction, probability, s, sigma, m, r, lastBar } = old
    state = { at, version, direction, probability, s, sigma, m, r, lastBar }
  } else {
    const partial = !closed && (event === 'invalid' || event === 'break')
    const interval = span[layer]
    const own = momentum(bars, partial ? price : null, interval)
    if (!own) return failed
    let m = own.m
    if (symbol === 'ETH') {
      const btc = momentum(btcBars, partial ? btcPrice : null, interval)
      if (!btc || last(btcBars).t !== last(bars).t) return failed
      m = (m + btc.m) / 2
    }
    const next = signal(m, layer, version === 'A' ? rank : null, old, event === 'invalid')
    state = { at: time, ...next, sigma: own.sigma, lastBar: last(bars) }
  }
  const ctx = {
    price, sigma: state.sigma, tick: coins[symbol] ?? 1,
    points, refs: event === 'tick' ? [] : references(daily), confirm, high, low, oldSigma: old?.sigma, event
  }
  const up = ladder(old?.up ?? [], 1, ctx), down = ladder(old?.down ?? [], -1, ctx)
  if (!positive(down[2].price)) return failed
  const result = table({ price, sigma: state.sigma, s: state.s, direction: state.direction, up, down })
  if (old && event !== 'invalid' && old.direction === state.direction) {
    result.invalid = closed ? (state.direction > 0 ? Math.max : Math.min)(old.invalid, result.invalid) : old.invalid
  }
  return { ok: true, symbol, layer, price, time, event, ...state, up, down, ...result }
}

// 回放时最多看后面两根分钟线来确认异常尖峰是否已收回。只剔除尖峰一侧。
export function filterSpike(previousClose, minute, nextTwo = [], sigma) {
  if (!positive(previousClose) || !positive(sigma)) return minute
  const hi = shifted(previousClose, 3 * sigma), lo = shifted(previousClose, -3 * sigma)
  const closes = [minute, ...nextTwo.slice(0, 2)].map(x => x.c)
  const up = minute.h > hi && closes.some(c => c <= hi && c >= lo)
  const down = minute.l < lo && closes.some(c => c <= hi && c >= lo)
  if (!up && !down) return minute
  const c = (up && minute.c > hi) || (down && minute.c < lo) ? previousClose : minute.c
  return { ...minute, c, h: up ? Math.max(previousClose, c) : minute.h, l: down ? Math.min(previousClose, c) : minute.l, spike: true }
}

// 判对错用锁定的对称目标。当前方向、价位、跟随收紧的作废线均不能修改旧判断。
function forecast(d, t) {
  return {
    t, up: shifted(d.price, 2 * d.sigma), down: shifted(d.price, -2 * d.sigma),
    direction: d.direction, probabilityUp: d.direction > 0 ? d.probability : 1 - d.probability
  }
}

function finish(pending, minute) {
  if (!pending || minute.t <= pending.t) return null
  const up = minute.h >= pending.up, down = minute.l <= pending.down
  if (!up && !down) return null
  const side = up && down ? 0 : up ? 1 : -1
  return {
    ...pending, end: minute.t, side, hit: side ? Number(side === pending.direction) : null,
    loss: side ? (pending.probabilityUp - Number(up)) ** 2 : null
  }
}

function scoreRow(previous, row, d, minute) {
  const state = previous ? { ...previous } : { count: 0, hits: 0, probabilitySum: 0, lossSum: 0, unresolved: 0, missed: 0 }
  const p = state.pending
  if (p && minute.t > p.t) {
    const reached = p.side > 0 ? minute.h >= p.price : minute.l <= p.price
    const opposite = p.side > 0 ? minute.l <= p.opposite : minute.h >= p.opposite
    const first = p.side > 0 ? minute.h >= p.first : minute.l <= p.first
    const expired = minute.t >= p.expires
    if (reached || opposite || expired) {
      if (reached && opposite) state.unresolved++
      else if (!reached && !opposite && !first && !p.firstHit) state.missed++
      else {
        state.count++
        state.hits += Number(reached)
        state.probabilitySum += p.probability
        state.lossSum += (p.probability - Number(reached)) ** 2
      }
      delete state.pending
    } else if (first && !p.firstHit) state.pending = { ...p, firstHit: true }
  }
  if (!state.pending && Number.isFinite(row.probability)) {
    if (row.side === 0) {
      // 现价就是起点，必达，不与其余八行混算。
      state.count++
      state.hits++
      state.probabilitySum++
    } else {
      state.pending = {
        t: minute.t, expires: minute.t + 30 * 6 * span[d.layer], price: row.price, side: row.side,
        probability: row.probability, first: d.rows[row.side > 0 ? 3 : 5].price,
        opposite: d.rows[row.side > 0 ? 5 : 3].price, firstHit: d.rows[row.side > 0 ? 3 : 5].touched
      }
    }
  }
  return state
}

export function score(previous, decision, minute, includeRows = true) {
  if (!decision?.ok || !minute || !positive(minute.h) || !positive(minute.l) || minute.t <= previous?.t) return previous
  const state = previous ? { ...previous } : {
    count: 0, wins: 0, last: [], unresolved: 0, winRate: null, proven: false,
    startPrice: decision.price, lastPrice: decision.price, invested: false, wealth: 1, trades: 0
  }
  state.t = minute.t
  state.finished = finish(state.pending, minute)
  if (state.finished) {
    if (state.finished.side === 0) state.unresolved++
    else {
      state.count++
      state.wins += state.finished.hit
      state.winRate = state.wins / state.count
      state.last = [...state.last.slice(-29), state.finished.hit]
      state.proven = state.count >= 30 && state.winRate - .64 / Math.sqrt(state.count) > .5
    }
  }
  if (!state.pending || state.finished) state.pending = forecast(decision, minute.t)
  if (state.invested) state.wealth *= decision.price / state.lastPrice
  if (state.invested !== (decision.direction > 0)) {
    state.invested = !state.invested
    state.wealth *= .999
    state.trades++
  }
  state.lastPrice = decision.price
  state.returnRate = state.wealth - 1
  state.holdRate = decision.price / state.startPrice - 1
  if (includeRows) state.rows = decision.rows.map((row, i) => scoreRow(previous?.rows?.[i], row, decision, minute))
  return state
}

// 两版必须同时开考，各自先碰到的结果独立冻结。只保留一对待判目标、均值和平方差和。
function pairScores(state, a, b, minute) {
  const p = state.waiting
  if (p) {
    const first = p.finishedA || finish(p.a, minute)
    const second = p.finishedB || finish(p.b, minute)
    if (first && second) {
      if (first.side && second.side) {
        const diff = second.loss - first.loss
        state.pairs++
        const delta = diff - state.mean
        state.mean += delta / state.pairs
        state.sumSquares += delta * (diff - state.mean)
        const se = state.pairs < 2 ? null : Math.sqrt(state.sumSquares / (state.pairs - 1) / state.pairs)
        state.t = se ? state.mean / se : null
        if (state.pairs >= 30) {
          // 方差恰为零且差一直同号时，取标准误趋近零的极限，避免写入无穷大。
          if (se ? state.t >= 2 : state.mean > 0) state.version = 'A'
          if (se ? state.t <= -2 : state.mean < 0) state.version = 'B'
        }
      }
      delete state.waiting
    } else if (first || second) state.waiting = { ...p, finishedA: first, finishedB: second }
  }
  if (!state.waiting && a && b) state.waiting = { a: forecast(a, minute.t), b: forecast(b, minute.t) }
}

export function settle(previous, decisionA, decisionB, minute) {
  if (!decisionB?.ok || !minute || !positive(minute.h) || !positive(minute.l) || minute.t <= previous?.selected?.t) return previous
  const a = decisionA?.ok && decisionA.version === 'A' ? decisionA : null
  const state = previous ? { ...previous } : { pairs: 0, mean: 0, sumSquares: 0, t: null, version: decisionB.layer === '4h' ? 'A' : 'B' }
  if (decisionB.layer === '4h') {
    if (a) state.a = score(previous?.a, a, minute, false)
    state.b = score(previous?.b, decisionB, minute, false)
    pairScores(state, a, decisionB, minute)
  }
  const selected = a && state.version === 'A' ? a : decisionB
  state.selected = score(previous?.selected, selected, minute)
  if (decisionB.layer !== '4h') state.b = state.selected
  return state
}
