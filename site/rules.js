// 时间、收盘线、分钟极值和快照均由调用方给出。价格用 USDT，概率和涨跌幅用小数。
import { coins, span, M, H as HOUR } from './config.js'
const WEIGHT = { '1h': 0, '4h': .45, '1d': 0 }
const positive = x => Number.isFinite(x) && x > 0
const bounded = x => Math.min(1, Math.max(0, x))
const amounts = () => ({ estimate: 0, whale: 0, loan: 0, okx: 0, gate: 0 })
export const contracts = {estimate:'binance',okx:'okx',gate:'gate'}
export const kinds = ['estimate','whale','loan','okx','gate']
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

export function momentum(bars, partialPrice, interval) {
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
  const memory = previous?.memory || previous?.direction
  const held = !reset && memory && Math.sign(raw) !== memory && Math.abs(raw) < .06
  const direction = held ? 0 : Math.sign(raw) || 0
  const s = direction * Math.max(.01, Math.abs(raw))
  return { version: r === null ? 'B' : 'A', m, r, s, memory: direction || memory || 0, direction,
    probability: direction ? 1 / (1 + exp(-Math.abs(s))) : null }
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

// 标准正态右尾。短时分支中仅用于求中位数。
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

// 段内锁定起点的 2σ。首次触及掉头线时按该线开启下一段，越过部分仍计入极值。
export function nextPhase(previous, price, time, sigma) {
  let side = previous?.side ?? 1
  const turned = previous && side * (price - previous.turn) <= 0
  if (turned) side = -side
  else if (previous && side * (price - previous.extreme) <= 0) return previous
  const start = !previous || turned ? time : previous.start
  const origin = turned ? previous.turn : previous?.origin ?? price
  const d = !previous || turned ? 2 * sigma : previous.d
  return { side, start, origin, extreme: price, d, turn: shifted(price, -side * d) }
}

export function phaseLevels({ side, extreme, d }, price) {
  const chance = bounded(1 - distance(extreme, price, side) / d)
  const level = p => chance > p ? shifted(extreme, side * d * ln(chance / p)) : extreme
  return { chance, near: level(.75), median: level(.5), far: level(.25) }
}

function phaseAt(old, bars, interval, price, high, low, time, sigma, hourly, minutes) {
  let phase = old?.phase
  // 逐笔按到达顺序更新。初次加载和历史回放只有 OHLC，阳线先低、阴线先高。
  function visit(open, h, l, close, t, vol) {
    if (h > l) {
      phase = nextPhase(phase, close >= open ? l : h, t, vol)
      phase = nextPhase(phase, close >= open ? h : l, t, vol)
    }
    phase = nextPhase(phase, close, t, vol)
  }
  if (!phase) {
    // 首次建立快照时优先用各时点已收盘的波动。只有 181 根时从首个已知波动起算。
    const start = Math.max(181, bars.length - 181)
    const first = bars[start - 1]
    let vol = momentum(bars.slice(start - 181, start), null, interval)?.sigma ?? sigma
    phase = nextPhase(null, first.c, first.t + interval, vol)
    for (let i = start; i < bars.length; i++) {
      const b = bars[i]
      if (b.t !== bars[i-1].t + interval) {
        phase = nextPhase(null, b.c, b.t + interval, vol)
        continue
      }
      visit(b.o ?? b.c, positive(b.h) ? b.h : b.c, positive(b.l) ? b.l : b.c, b.c, b.t + interval, vol)
      vol = momentum(bars.slice(i - 180, i + 1), null, interval)?.sigma ?? vol
    }
    // 版本切换可能发生在本层收盘数小时之后。按粗到细补完尾段，每个时段只走一次。
    let through = last(bars).t + interval
    for (const [history, width] of [[hourly, HOUR], [minutes, M]]) {
      for (const b of history) {
        if (b.t < through || b.t + width > time) continue
        visit(b.o, b.h, b.l, b.c, b.t + width, vol)
        through = b.t + width
      }
    }
  }
  visit(old?.price ?? last(bars).c, high, low, price, time, sigma)
  return phase
}

function phaseRows(phase, price, sigma) {
  const { side, extreme, d, turn } = phase
  const { chance, near, median, far } = phaseLevels(phase, price)
  const after = k => shifted(extreme, -side * k * d)
  function row(sign, start, target, end, probability, limit, source) {
    const a = distance(target, price, sign) / sigma
    const b = distance(limit, price, -sign) / sigma
    // 用时仍取先到中间价的条件中位数。目标已在现价或另一侧边界为零时单独处理。
    const units = a <= 0 ? 0 : passage(a, Math.max(1e-6, b), 0).quantile(.5)
    return { side: sign, step: 4, price: target, near: start, end, source, change: target / price - 1,
      touched: false, amounts: amounts(), probability, neutral: probability, units }
  }
  return [row(side, near, median, far, chance, turn, '本段极值'),
    row(-side, after(1.288), after(1.693), after(2.386), 1 - chance, extreme, '掉头后')]
}

function pathPoint(point, side, step, price) {
  const { price: p, touched, source = '价位', amounts: money = amounts(), switched } =
    typeof point === 'number' ? { price: point } : point
  return { side, step, price: p, ...(switched ? { switched } : {}),
    pickedAt: point.pickedAt ?? null, sources: point.sources ?? null, kind: point.kind ?? null,
    change: p / price - 1, touched: Boolean(touched || side * (price - p) >= 0), source, amounts: money }
}

export function table({ price, sigma, s, up, down, direction = Math.sign(s), phase = nextPhase(null,price,0,sigma) }) {
  const sides = [up, down].map((points, i) => points.map((p, k) => pathPoint(p, i ? -1 : 1, k + 1, price)))
  // 已触及未确认的行继续展示，边界顺延到第一行未触及的价位。
  const open = sides.map(rows => rows.filter(r => !r.touched))
  const bounds = open.map((rows,i) => rows[0] ?? { side: i ? -1 : 1,
    price: shifted(price, (i ? -1 : 1) * 1.05 * sigma) })
  function chances(bias) {
    return sides.map((rows, i) => {
      const opposite = bounds[1 - i]
      const b = distance(opposite.price, price, opposite.side) / sigma
      const odds = row => passage(distance(row.price, price, row.side) / sigma, b, bias * row.side)
      const byRow = rows.map(row => row.touched ? null : odds(row))
      const first = byRow.find(Boolean) ?? odds(bounds[i])
      const second = byRow.filter(Boolean)[1] ?? odds({ ...bounds[i],
        price: shifted(bounds[i].price, bounds[i].side * 1.05 * sigma) })
      return { byRow, first: first.f, second: second.f }
    })
  }
  const stats = chances(s), neutral = s === 0 ? stats : chances(0)
  const z = stats[0].first + stats[1].first
  const z0 = neutral[0].first + neutral[1].first
  for (const [i, rows] of sides.entries()) {
    rows.forEach((row, k) => {
      const { f, quantile } = stats[i].byRow[k] ?? {}
      row.probability = quantile && z > 0 ? bounded(f / z) : null
      row.neutral = quantile && z0 > 0 ? bounded(neutral[i].byRow[k].f / z0) : null
      row.units = quantile ? quantile(.5) : null
    })
  }
  const [u, d] = stats
  const routes = z > 0 ? [u.second, u.first - u.second, d.first - d.second, d.second].map(x => bounded(x / z))
    : [null, null, null, null]
  const now = { side: 0, step: 0, price, change: 0, touched: false, source: '现价', amounts: amounts(), probability: 1, neutral: 1, units: 0 }
  for (const row of phaseRows(phase, price, sigma)) sides[row.side === 1 ? 0 : 1].push(row)
  const rows = [...sides[0].reverse(), now, ...sides[1]]
  return { rows, routes, bounds: bounds.map(r=>r.price), z, miss: bounded(1 - z),
    invalid: direction ? Math.round(shifted(price, -2 * direction * sigma)) : null }
}

export function sweep(points, high, low, kind='estimate') {
  // 协议预言机直接重算账户健康度，任何交易所的高低价都不能扫掉借贷。
  return points.filter(p => p.kind==='loan'||p.kind!==kind||(p.side===1?p.price>high:p.price<low))
}

const leverage = [[10, .35], [25, .30], [50, .25], [100, .10]]
export function estimateLiquidations(hourly, oi = hourly, marks = []) {
  const ranges = new Map(marks.map(row=>[row.t,row]))
  const byTime = new Map(oi.filter(x => positive(x.oi)).map(x => [x.t, x.oi]))
  const ordered = hourly.slice().sort((a, b) => a.t - b.t)
  const bars = ordered.filter(bar => bar.t > last(ordered).t - 720 * HOUR)
  const buckets = new Map()
  for (const side of [1, -1]) {
    let open = []
    for (const { t, h, l, c } of bars) {
      if (![h, l, c].every(positive)) continue
      // 成交价估计新仓成本，已存量的清算只查同所标记价。
      const mark = ranges.get(t)
      let swept = 0
      open = open.filter(p => {
        if (!mark || (side === 1 ? p.price > mark.h : p.price < mark.l)) return true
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
  return refs
}

function chooseStep(anchor, side, sigma, tick, points, thresholds, refs, time, sources) {
  const cells = Array.from({ length: 4 }, amounts)
  const logs = Array.from({ length: 4 }, amounts)
  for (const p of points) {
    const d = distance(p.price, anchor, side) / sigma
    if (d < .6 - 1e-12 || d > 1.5 + 1e-12) continue
    const i = Math.min(3, Math.floor((d - .6 + 1e-12) / .225))
    cells[i][p.kind] += p.usd
    logs[i][p.kind] += p.usd * ln(p.price)
  }
  // 各列只和本列比较。每列最厚的一格过线后，取离起算价最近的候选。
  let source, price, kind = null, chosen = null
  for (const name of kinds) {
    const best = cells.reduce((j,c,i) => c[name] > cells[j][name] ? i : j, 0)
    const size = cells[best][name]
    if (!size || size < thresholds[name]) continue
    const candidate = exp(logs[best][name] / size)
    if (price == null || side * (candidate - price) < 0) {
      price = candidate
      chosen = best
      kind = name
    }
  }
  if (kind) {
    source = { estimate:'币安合约估算', okx:'OKX 合约估算', gate:'Gate 合约估算', whale:'链上大户', loan:'借贷清算' }[kind]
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
  const money = Object.fromEntries(kinds.map(k => [k, sources && !sources[k] ? null : cells[chosen]?.[k] ?? null]))
  return { price, source, kind, amounts: money, cells, chosen, anchor, sigma, pickedAt: time,
    sources, mark: kind ? logs[chosen][kind] : null, touched: false }
}

function ladder(previous, side, ctx) {
  const { price, sigma, tick, points, confirm, high, low, oldSigma, event } = ctx
  const crossed = p => distance(side === 1 ? high : low, p.price, side) / oldSigma
  const confirmed = p => positive(confirm) && distance(confirm, p.price, side) / oldSigma >= .1 - 1e-12
  const broken = previous.length && (confirmed(previous[0]) || crossed(previous[0]) >= .5 - 1e-12)
  let keep
  if (event === 'tick') keep = previous
  else if (broken) keep = previous.filter(p => !confirmed(p) && crossed(p) < .1 - 1e-12)
  else if (previous.length && distance(previous[0].price, price, side) <= 2 * sigma) keep = previous
  else keep = []
  const result = keep.map(p => ({
    ...p, touched: crossed(p) >= 0 || (p.touched && !positive(confirm))
  }))
  function markChanges() {
    return result.map((p,i) => {
      const prev = previous[i]
      const value = { ...p }
      if (prev && prev.price !== p.price) value.switched = { time: ctx.time, from: prev.price, to: p.price }
      else if (!ctx.closed && prev?.switched) value.switched=prev.switched
      else delete value.switched
      return value
    })
  }
  // 锁定价位也锁定原始格子、金额和时间。过期来源不能为新判断定价。
  const expired = result.findIndex(p=>{
    if (!p.sources || !ctx.sources) return false
    // 已补齐持仓时，只重新挑在缺持仓期间选出的后备档。
    if (!p.kind) return !p.touched && Object.keys(contracts).some(k=>!p.sources[k]&&ctx.sources[k])
    if (!ctx.sources[p.kind]) return true
    const t=p.sources[p.kind]
    return contracts[p.kind] ? ctx.time-t>2*HOUR : ctx.time-t>=4*HOUR
  })
  if (expired >= 0) result.splice(expired)
  if (result.length === 3) return event==='tick'?result:markChanges()
  if (!ctx.refs) ctx.refs=references(ctx.daily)
  const thresholds = amounts()
  const eligible = points.filter(p => {
    if (p.side !== side || !positive(p.price) || !positive(p.usd) || !kinds.includes(p.kind)) return false
    const d = distance(p.price, price, side) / sigma
    if (d >= .6 - 1e-12 && d <= 4.5 + 1e-12) thresholds[p.kind] += p.usd
    return d > 0
  })
  for (const k of kinds) thresholds[k] *= 1.2 * .225 / (4.5 - .6)
  while (result.length < 3) {
    result.push(chooseStep(last(result)?.price ?? price, side, sigma, tick, eligible, thresholds, ctx.refs, ctx.time, ctx.sources))
  }
  return markChanges()
}

// confirm 只在对应的 15 分钟、1 小时、4 小时收盘时传入。
export function calculate({
  symbol, layer, price, time, bars = [], btcBars = [], btcPrice, daily = [], points = [], rank = null,
  previous = null, observedPhase, sources = null, hourly = [], minutes = [], version = 'A', high = price, low = price, confirm = null, reset = false
}) {
  const failed = { ok: false, symbol, layer, price, time, reason: '数据不够，不下结论' }
  if (!Object.hasOwn(WEIGHT,layer) || !positive(price) || bars.length < 181 || !positive(last(bars)?.c)) return failed
  const old = previous?.ok && previous.layer === layer && previous.symbol === symbol ? previous : null
  high = Math.max(price, positive(high) ? high : price)
  low = Math.min(price, positive(low) ? low : price)
  const oldInvalid = old && Math.round(old.invalid)
  const invalidated = old?.direction && (old.direction > 0 ? low <= oldInvalid : high >= oldInvalid)
  const closed = old && last(bars).t !== old.lastBar.t
  const broken = (p, side) => distance(side === 1 ? high : low, p.price, side) >= (.5 - 1e-12) * old.sigma ||
    (positive(confirm) && distance(confirm, p.price, side) >= (.1 - 1e-12) * old.sigma)
  const event = !old ? 'initial' : invalidated || reset ? 'invalid' : closed ? 'close' :
    broken(old.up[0], 1) || broken(old.down[0], -1) ? 'break' : 'tick'
  let state
  if (event === 'tick') {
    const { at, version, direction, probability, s, sigma, m, r, lastBar, memory } = old
    state = { at, version, direction, probability, s, sigma, m, r, lastBar, memory }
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
    price, time, closed, sources, sigma: state.sigma, tick: coins[symbol] ?? 1,
    points, daily, confirm, high, low, oldSigma: old?.sigma, event
  }
  const up = ladder(old?.up ?? [], 1, ctx), down = ladder(old?.down ?? [], -1, ctx)
  if (!positive(down[2].price)) return failed
  const phase = observedPhase ?? phaseAt(old, bars, span[layer], price, high, low, time, state.sigma, hourly, minutes)
  const result = table({ phase, price, sigma: state.sigma, s: state.s, direction: state.direction, up, down })
  if (old && state.direction && event !== 'invalid' && old.direction === state.direction) {
    result.invalid = closed ? (state.direction > 0 ? Math.max : Math.min)(oldInvalid, result.invalid) : oldInvalid
  }
  // 比较相邻分钟，逐笔推送时也保留上一分钟末的参照。换档本身在对应一格说明。
  const current = { ok: true, symbol, layer, price, time, event, ...state, phase, up, down, ...result }
  if (old) {
    if(event==='tick' && [...up,...down].some((p,i)=>p.pickedAt!==(i<3?old.up:old.down)[i%3].pickedAt))
      current.event='refresh'
    if (old.phase && old.phase.side !== phase.side) current.turned = true
    const ref = current.reference = old.reference && Math.ceil(old.time/M) === Math.ceil(time/M)
      ? old.reference : { price: old.price, upper: old.up[0].price, lower: old.down[0].price,
        probability: old.rows[3].probability, s: old.s, sigma: old.sigma }
    if (up[0].price === ref.upper && down[0].price === ref.lower) {
      const probability = result.rows[3].probability
      if (Number.isFinite(probability) && Number.isFinite(ref.probability) &&
          Math.abs(price/ref.price - 1) < .003 && Math.abs(probability - ref.probability) >= .1) {
        current.movement = { time, repriced: ref.s !== state.s || ref.sigma !== state.sigma }
      } else if (!closed && old.movement) current.movement = old.movement
    }
  }
  return current
}

// 只处理本分钟内已收回的尖峰。跨分钟的观察由 engine.js 顺序推进。
export function filterSpike(previousClose, minute, sigma) {
  if (!positive(previousClose) || !positive(sigma)) return minute
  const hi = shifted(previousClose, 3 * sigma), lo = shifted(previousClose, -3 * sigma)
  if (minute.c < lo || minute.c > hi) return minute
  const up = minute.h > hi, down = minute.l < lo
  if (!up && !down) return minute
  return { ...minute, h: up ? Math.max(previousClose, minute.c) : minute.h,
    l: down ? Math.min(previousClose, minute.c) : minute.l, spike: true }
}

// 判对错用锁定的对称目标。当前方向、价位、跟随收紧的作废线均不能修改旧判断。
function forecast(d, t) {
  return {
    t, time: d.time, at: d.at, price: d.price, symbol: d.symbol, layer: d.layer,
    up: shifted(d.price, 2 * d.sigma), down: shifted(d.price, -2 * d.sigma),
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
    if (p.phase) {
      const {side,extreme,turn} = p.phase
      const renewed = side > 0 ? minute.h > extreme : minute.l < extreme
      const turned = side > 0 ? minute.l <= turn : minute.h >= turn
      if (!renewed && !turned) return state
      if (renewed && turned) state.unresolved++
      else {
        const hit = Number(renewed === (side === p.side))
        state.count++
        state.hits += hit
        state.probabilitySum += p.probability
        state.lossSum += (p.probability - hit) ** 2
      }
      delete state.pending
    } else {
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
  }
  if (!state.pending && Number.isFinite(row?.probability)) {
    if (row.step === 4) {
      state.pending = { t: minute.t, side: row.side, phase: d.phase, probability: row.probability }
    } else if (row.side === 0) {
      // 现价就是起点，必达，不与其余八行混算。
      state.count++
      state.hits++
      state.probabilitySum++
    } else {
      state.pending = {
        t: minute.t, expires: minute.t + 30 * 6 * span[d.layer], price: row.price, side: row.side,
        probability: row.probability, first: d.bounds[row.side > 0 ? 0 : 1],
        opposite: d.bounds[row.side > 0 ? 1 : 0], firstHit: false
      }
    }
  }
  return state
}

export function score(previous, decision, minute, includeRows = true) {
  if (!minute || !positive(minute.h) || !positive(minute.l) || minute.t <= previous?.t) return previous
  const active = decision?.ok ? decision : null
  if (!active && !previous) return
  const state = previous ? { ...previous } : {
    count: 0, wins: 0, last: [], unresolved: 0, winRate: null, proven: false,
    startPrice: active.price, lastPrice: active.price, invested: false, wealth: 1, trades: 0
  }
  state.t = minute.t
  // 先用归档的原始分钟高低判完旧目标。输入中断只会阻止新开，不会冻结旧目标。
  state.finished = finish(state.pending, minute)
  if (state.finished) {
    delete state.pending
    if (state.finished.side === 0) state.unresolved++
    else {
      state.count++
      state.wins += state.finished.hit
      const {probabilityUp,direction}=state.finished
      if (Number.isFinite(probabilityUp)) {
        state.probabilitySum=(state.probabilitySum??0)+(direction>0?probabilityUp:1-probabilityUp)
        state.probabilityCount=(state.probabilityCount??0)+1
      }
      state.winRate = state.wins / state.count
      state.last = [...state.last.slice(-29), state.finished.hit]
    }
  }
  state.proven = state.count >= 30 && state.winRate - .98 / Math.sqrt(state.count) > .5
  const rows = active?.rows ?? state.rows
  if (includeRows && rows) {
    state.rows = rows.map((_, i) => scoreRow(previous?.rows?.[i], active?.rows?.[i], active, minute))
  }
  if (!active) return state
  if (!active.direction || active.s === 0) return state
  if (!state.pending) state.pending = forecast(active, minute.t)
  if (state.invested) state.wealth *= active.price / state.lastPrice
  if (state.invested !== (active.direction > 0)) {
    state.invested = !state.invested
    state.wealth *= .999
    state.trades++
  }
  state.lastPrice = active.price
  state.returnRate = state.wealth - 1
  state.holdRate = active.price / state.startPrice - 1
  return state
}

function sameTargets(a, b) {
  return a && b && positive(a.price) && a.price === b.price && a.t === b.t && a.time === b.time && a.at === b.at &&
    a.symbol === b.symbol && a.layer === b.layer && a.up === b.up && a.down === b.down
}

// 两版必须在同一时刻、同一起价押同一对目标，故只判一次上下先后。
// 每对差值只累计样本数、均值和离均差平方和。
function pairScores(state, a, b, minute) {
  const p = state.waiting
  if (p && !sameTargets(p.a, p.b)) delete state.waiting
  if (state.waiting) {
    const result = finish(p.a, minute)
    if (!result) return
    delete state.waiting
    if (result.side) {
      const diff = (p.b.probabilityUp - Number(result.side === 1)) ** 2 - result.loss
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
  }
  if (a?.direction && b?.direction && a.s !== 0 && b.s !== 0) {
    const first = forecast(a, minute.t), second = forecast(b, minute.t)
    if (sameTargets(first, second)) state.waiting = { a: first, b: second }
  }
}

// minute 必须是原始分钟线，不能使用剔除插针后的价格。缺多空人数时 decisionA 为 null。
export function settle(previous, decisionA, decisionB, minute) {
  if (!minute || !positive(minute.h) || !positive(minute.l) || minute.t <= previous?.selected?.t) return previous
  const a = decisionA?.ok && decisionA.version === 'A' && Number.isFinite(decisionA.r) &&
    decisionA.r >= 0 && decisionA.r <= 1 ? decisionA : null
  const b = decisionB?.ok ? decisionB : null
  if (!previous && !b) return
  const layer = b?.layer ?? previous.layer
  const state = previous ? { ...previous } : { layer, pairs: 0, mean: 0, sumSquares: 0, t: null, version: layer === '4h' ? 'A' : 'B' }
  if (layer === '4h') {
    if (a || previous?.a) state.a = score(previous?.a, a, minute, false)
    state.b = score(previous?.b, b, minute, false)
    pairScores(state, a, b, minute)
  }
  const selected = a && state.version === 'A' ? a : b
  state.selected = score(previous?.selected, selected, minute)
  if (layer !== '4h') state.b = state.selected
  return state
}

// 盘口由近及远，美元数累计。端点超出实测范围或落在同一聚合档时不给出推力判断。
function between(depth,side,a,b) {
  if (!depth || (a-depth.mid)*side<0 || b>depth.high || b<depth.low || (b-a)*side<depth.tick) return null
  const rows=side>0?depth.asks:depth.bids
  // 起价向内、终价向外取盘口边界，避免漏计尚未穿过的半档。
  const before=rows.findLast(row=>side*(row[0]-a)<=0)?.[1]??0
  const cost=rows.find(row=>side*(row[0]-b)>=0)?.[1]-before
  return positive(cost)?cost:null
}

// 同一格按场所、类型分别考虑。到下一堆之前能触发的金额须过 10 万美元。
// 每个价格只允许花掉此前已触发的金额，不能以更远处的仓位支付眼前的挂单。
export const pileMinimum=100000
export const venues={estimate:'币安永续',gate:'Gate 永续',okx:'OKX 永续',whale:'Hyperliquid 永续'}
export function cascades(price,points,sources,books){
  const depths=Object.fromEntries(Object.entries(venues).flatMap(([kind,source])=>{
    const d=books?.[kind]??books
    return d?.source===source?[[kind,d]]:[]
  }))
  function route(side){
    const grid=Array.from({length:15},(_,i)=>({distance:side*(i+1),end:price*(1+side*(i+1)/100),
      ...Object.fromEntries(kinds.map(k=>[k,null]))}))
    const order=(a,b)=>side*(a.price-b.price)
    for(const {price:p,kind,usd,side:d} of points){
      const delta=side*(p/price-1)
      if(d!==side||!kinds.includes(kind)||!sources[kind]||!positive(usd)||!positive(p)||!positive(delta))continue
      const i=Math.max(0,Math.ceil(delta*100-1e-10)-1)
      if(i>=15)continue
      const bin=grid[i][kind]??={kind,side,usd:0,time:sources[kind],rows:[]}
      bin.rows.push({price:p,usd})
      bin.usd+=usd
    }
    const all=grid.flatMap(b=>kinds.map(k=>b[k]).filter(Boolean))
    for(const item of all){
      item.rows.sort(order)
      item.price=item.rows[0].price
    }
    all.sort(order)
    const piles=all.map(item=>{
      const depth=depths[item.kind]
      const next=all.find(p=>p.kind===item.kind&&order(p,item)>1e-8&&p.usd>=pileMinimum)
      const cost=next?between(depth,side,item.price,next.price):null
      let amount=0,usd=0,reachable=0,blocked=false
      for(const row of item.rows){
        if(next&&order(row,next)>=0)break
        const step=order(row,item)
        if(step===0)amount+=row.usd
        const required=step>0?between(depth,side,item.price,row.price):0
        if(required!=null&&required>reachable)blocked=true
        // 同一盘口档内不推断成交先后。只能确认最先触发的价。
        if(!blocked&&required!=null)reachable+=row.usd
        usd+=row.usd
      }
      const enough=cost===null?null:reachable>=cost
      return {kind:item.kind,side,price:item.price,time:item.time,change:item.price/price-1,
        amount,usd,reachable,depthAt:depth?.time??null,next:next?.price??null,cost,enough,qualified:enough&&reachable>=pileMinimum}
    })
    for(const item of all)delete item.rows
    const first=piles.find(p=>p.qualified)??null
    return {grid,piles:piles.slice(0,3),first}
  }
  return {down:route(-1),up:route(1)}
}

export function phaseFacts(phase,price,seen={}){
  const {side,extreme,origin,turn}=phase
  const low=Math.min(price,seen.l??price),high=Math.max(price,seen.h??price)
  const pivot=side>0?low:high
  const edge=side>0?Math.max(extreme,high):Math.min(extreme,low)
  return {side,origin,turn,extreme:edge,change:price/edge-1,broken:side*(pivot-origin)<0,turned:side*(pivot-turn)<=0}
}
// t 是分钟开盘；提醒时间使用收盘。前 6 小时必须连续，当前分钟不参与边界计算。
export function breakoutSignals(books,from,end) {
  const indexed=['BTC','ETH'].map(s=>({
    futures:new Map((books[s]?.futures??[]).map(row=>[row.t,row])),
    spot:new Map((books[s]?.spot??[]).map(row=>[row.t,row]))
  }))
  const events=[]
  for(let time=from;time<=end;time+=M){
    const t=time-M
    let side
    for(const {futures,spot} of indexed){
      const row=futures.get(t),sign=row?.flow
      if(!(sign===1||sign===-1)||spot.get(t)?.flow!==sign||(side&&sign!==side)){side=0;break}
      side=sign
      for(let j=1;j<=360;j++){
        const b=futures.get(t-j*M)
        if(!b||!(b.l>0&&b.h>=b.l)||!(sign>0?row.h>b.h:row.l<b.l)){side=0;break}
      }
      if(!side)break
    }
    if(side)events.push({id:'break-'+time,kind:'break',time,side,title:'两币同破 6 小时'+(side>0?'新高':'新低')+'，现货与合约主动'+(side>0?'买入':'卖出')+'同向'})
  }
  return events
}

// 仅为提醒。一个小时内油价相对变动至少 2%，或同一预测合约的“是”价格变动至少 5 个百分点。
export function riskJumps(oil,odds,now){
  const result=[]
  for(const item of [oil,...odds]){
    if(!item||!Number.isFinite(item.change)||!(item.time<=now&&now-item.time<item.ttl))continue
    const isOil=item.kind==='oil'
    if(Math.abs(item.change)+1e-12<(isOil ? .02 : .05))continue
    const move=(item.change>0?'+':'')+(item.change*100).toFixed(1)+(isOil?'%':'个百分点')
    const title=item.label+(isOil?'':'赔率')+' 1小时 '+move
    result.push({kind:item.kind,id:item.kind+'-'+Math.floor(item.time/HOUR),time:item.time,title})
  }
  return result
}

// 同一币种同一小时只锁一次。中层 σ 是六根四小时线的波动，按题目时长缩放。
// 只把距离取整一次，上下同样多的最小跳动。中性题轮流选边，不冒充有效信号。
export function prepareQuestion(d, price, start, hours, algorithmVersion) {
  if (!d?.ok || d.layer !== '4h' || !positive(price) || !positive(d.sigma) ||
      ![4,24].includes(hours) || !Number.isSafeInteger(start)) return null
  const symbol = d.symbol, precision = symbol === 'BTC' ? 10 : 100
  const base = Math.round(price * precision)
  const offset = Math.max(1, Math.round(base * d.sigma * Math.sqrt(hours / 24)))
  if (offset >= base) return null
  const hour = Math.floor(start / HOUR)
  const neutral = d.direction === 0
  const direction = neutral ? ((hour + Number(symbol === 'ETH')) % 2 ? -1 : 1) : d.direction
  const probability = neutral ? .5 : d.probability
  if (Math.abs(direction) !== 1 || !(probability >= .5 && probability <= 1)) return null
  return {id:symbol+'-'+hour+'-'+hours+'h', symbol, algorithmVersion, hours, start,
    expires:start+hours*HOUR, price:base/precision, up:(base+offset)/precision, down:(base-offset)/precision,
    direction, probability, neutral, version:d.version, at:d.at, sigma:d.sigma}
}

// 只读已经公布的连续分钟。发题当分钟的高低可能发生在发题前，只认之后的成交与收盘。
// 极值同分钟双穿时除非开盘已越界，否则顺序未知。未到期不计作漏判。
export function checkQuestion(q, bars, quote, now, observed) {
  const end = Math.min(now, q.expires ?? now)
  let archived = true
  const side = p => p >= q.up ? 1 : p <= q.down ? -1 : 0
  const result = (s,t,source) => ({side:s,end:t,source,archived,
    outcome:s === 0 ? 'ambiguous' : s === q.direction ? 'right' : 'wrong'})
  if (end <= q.start) return null
  // 真实分钟还没回来时，仅允许期限内亲见的成交暂记，等连续归档复核。
  const live = () => {
    if (observed || !quote || quote.stale || !positive(quote.price) ||
        !(quote.time>q.start && quote.time<=end) || !side(quote.price)) return null
    archived=false
    return {...result(side(quote.price),quote.time,quote.source),trade:true}
  }
  for (let t=Math.floor(q.start/M)*M; t+M<=end; t+=M) {
    const b=bars.get(t)
    if (!b || !positive(b.l) || !positive(b.h) || b.l>b.h) return live()
    if (b.source!=='币安归档') archived=false
    if (t<q.start) {
      if (observed && observed.end>=t && observed.end<t+M &&
          (observed.side===1 ? b.h>=q.up : b.l<=q.down))
        return result(observed.side,observed.end,b.source)
      if (!positive(b.c)) return null
      if (side(b.c)) return result(side(b.c),t+M,b.source)
      continue
    }
    const up=b.h>=q.up, down=b.l<=q.down
    if (!up && !down) continue
    const open=positive(b.o) && b.o>=b.l && b.o<=b.h ? side(b.o) : 0
    return result(up && down ? open : up ? 1 : -1,t,b.source)
  }
  const tail=Math.floor(end/M)*M
  if (observed && observed.end>=tail && observed.end<=end) {
    const b=bars.get(tail)
    if (!b || tail+M>now || b.source!=='币安归档') return null
    if (observed.side===1 ? b.h>=q.up : b.l<=q.down)
      return result(observed.side,observed.end,b.source)
  }
  const trade=quote?.time>=tail && live()
  if (trade) return trade
  if (q.expires && now>=q.expires) return {side:null,end:q.expires,source:'分钟线',archived,outcome:'miss'}
  return null
}

// 提醒以云端首次发布时的价格作起点，到期只取该时刻以前最后一根完整分钟收盘。
export function reactionAt(alert, hours, bars, now) {
  const end=Math.floor((alert.start+hours*HOUR)/M)*M
  if (now<alert.start+hours*HOUR) return null
  const b=bars.get(end-M)
  if (!positive(b?.c) || !positive(alert.price)) return null
  return {hours,end,price:b.c,change:b.c/alert.price-1,source:b.source,archived:b.source==='币安归档'}
}
