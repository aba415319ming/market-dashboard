// node tests/phases.mjs。逐小时重放每个独立窗口，分钟线仅核对小时高低的先后。
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { aggregate, archiveDay, mapLimit } from '../jobs/markets.mjs'
import { ALGORITHM_VERSION, H, M, D, layers, span } from '../site/config.js'
import { momentum, nextPhase, phaseLevels } from '../site/rules.js'
import { permitted } from '../site/venues.js'
import { hourlyHistory, periods } from './history.mjs'

const day = t => new Date(t).toISOString().slice(0, 10)
const targets = [.75, .50, .25]
const axes = ['4h', '1h', '1d']
const daily = new Map(), resolved = new Set()

// 只请求确有歧义的 UTC 日包。保留每小时极值与顺序，避免整段分钟数据常驻。
async function orderOfDay(symbol, start) {
  permitted(start, start + D)
  const bars = await archiveDay(symbol, day(start))
  const orders = []
  for (let t = start; t < start + D; t += H) {
    const minutes = bars.filter(m => m.t >= t && m.t < t + H)
    const h = Math.max(...minutes.map(m => m.h)), l = Math.min(...minutes.map(m => m.l))
    const firstHigh = minutes.findIndex(m => m.h === h)
    const firstLow = minutes.findIndex(m => m.l === l)
    orders.push({ h, l, order: Math.sign(firstHigh - firstLow),
      complete: minutes.length === 60 && minutes.every((m, i) => m.t === t + i * M) })
  }
  return orders
}

async function resolve(symbol, bar) {
  const start = Math.floor(bar.t / D) * D, id = symbol + start
  if (!daily.has(id)) daily.set(id, orderOfDay(symbol, start))
  const check = (await daily.get(id))[(bar.t - start) / H]
  assert.ok(check.complete && check.h === bar.h && check.l === bar.l,
    symbol + ' 分钟与小时归档不一致 ' + new Date(bar.t).toISOString())
  resolved.add(symbol + bar.t)
  return check.order
}

// 只在第一次触及掉头价时锁定新段的三个价。越过掉头价的部分仍属于新段。
function walk(state, bar, sigma, highFirst) {
  let { phase, marks } = state
  const closed = []
  const { t, o, h, l, c } = bar
  for (const price of highFirst ? [o, h, l, c] : [o, l, h, c]) {
    const next = nextPhase(phase, price, t, sigma)
    if (phase && next.side !== phase.side) {
      if (marks) closed.push({ side: phase.side, extreme: phase.extreme, marks })
      const start = nextPhase(phase, phase.turn, t, sigma)
      assert.equal(start.origin, phase.turn)
      assert.equal(start.extreme, start.origin)
      assert.equal(next.origin, start.origin)
      assert.equal(next.d, 2 * sigma)
      const { chance, near, median, far } = phaseLevels(start, start.origin)
      assert.equal(chance, 1)
      marks = [near, median, far]
      // 用原生对数复核三档距离，独立于规则里的指数和对数实现。
      marks.forEach((mark, i) =>
        assert.ok(Math.abs(start.side * Math.log(mark / start.origin) + start.d * Math.log(targets[i])) < 1e-12))
    }
    phase = next
  }
  return { phase, marks, closed }
}

async function replay({ symbol, layer, hours }) {
  const step = span[layer], width = step / H
  const bars = step === H ? hours : aggregate(hours, step)
  assert.equal(bars.length * width, hours.length)
  const turns = [], ties = []
  let state = {}, sigma, checks = 0
  for (let i = 181 * width; i < hours.length; i++) {
    const bar = hours[i]
    if (i % width === 0) {
      const n = i / width
      const window = bars.slice(n - 181, n)
      assert.equal(window.at(-1).t + step, bar.t)
      sigma = momentum(window, null, step).sigma
    }
    const high = walk(state, bar, sigma, true)
    const low = walk(state, bar, sigma, false)
    if (isDeepStrictEqual(high, low)) state = high
    else {
      checks++
      const order = await resolve(symbol, bar)
      if (!order) {
        // 双极值在同一分钟，不能推断路径。舍弃受影响的段，从这小时收盘重新找首次掉头。
        ties.push(symbol + ' ' + layers[layer] + '层 ' + new Date(bar.t).toISOString())
        state = { phase: nextPhase(null, bar.c, bar.t + H, sigma) }
        continue
      }
      state = order < 0 ? high : low
    }
    turns.push(...state.closed)
  }
  return { symbol, layer, turns, ties, checks }
}

function describe(results, layer, side) {
  const samples = results.filter(r => r.layer === layer).flatMap(r => r.turns).filter(p => p.side === side)
  const n = samples.length
  assert.ok(n > 0)
  const hits = targets.map((_, i) => samples.filter(p => side * (p.extreme - p.marks[i]) > 0).length)
  assert.ok(hits[0] >= hits[1] && hits[1] >= hits[2])
  const deviation = Math.max(...hits.map((v, i) => Math.abs(v / n - targets[i])))
  const scores = hits.map(hit => hit + '/' + n + '（' + (100 * hit / n).toFixed(2) + '%）')
  const verdict = layer === '1d' ? '只列实测' : deviation <= .05 + 1e-12 ? '通过' : '未通过'
  if (verdict === '未通过') process.exitCode = 1
  console.log(layers[layer] + '层' + (side > 0 ? '涨段' : '跌段') + '  ' + scores.join('  ') +
    '  最大偏差 ' + (100 * deviation).toFixed(2) + ' 个百分点  ' + verdict)
}

console.log('规则版本 ' + ALGORITHM_VERSION + '，币安 USDT 永续小时线，UTC 日期含首尾。')
const runs = []
for (const [from, to] of periods) {
  const market = await hourlyHistory(from, to)
  console.log(day(from) + ' 至 ' + day(to - D) + '，BTC、ETH 各 ' + market.BTC.length + ' 根小时线。')
  for (const [symbol, hours] of Object.entries(market)) {
    for (const layer of axes) runs.push({ symbol, hours, layer })
  }
}
const results = await mapLimit(runs, 6, replay)
console.log('三段独立预热 181 根本层收盘，首次掉头前及末尾未完成的段不计。')
console.log('每小时只走开盘、两个极值和收盘。高低先后影响结果时，以两极值首次出现的分钟排序。')
console.log('核对 ' + resolved.size + ' 个币小时，使用 ' + daily.size + ' 个币日的分钟归档。')
for (const tie of results.flatMap(r => r.ties)) console.log('同分钟无法排序，从该小时收盘重新开始  ' + tie)
console.log('每次碰到掉头价即在该价锁三档，d 为当时已收盘的本层 2σ，整段不变。')
console.log('每个完整段只记一次。涨段看最高价严格越过上档，跌段看最低价严格越过下档。')
console.log('列顺序为 75%、50%、25%。中、小层每档允许偏差 5 个百分点。')
for (const layer of axes) {
  console.log(layers[layer] + '层有 ' + results.filter(r => r.layer === layer).reduce((n, r) => n + r.checks, 0) + ' 次需查分钟先后。')
  for (const side of [1, -1]) describe(results, layer, side)
}
