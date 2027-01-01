// node tests/outcomes.mjs [--end=YYYY-MM-DD]。结束日为 UTC 右开端，只生成聚合结果。
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { archivedRange, mapLimit } from '../jobs/markets.mjs'
import { gate, json, permitted, firstLive } from '../site/venues.js'
import { D, H, jst } from '../site/config.js'
import { estimateLiquidations } from '../site/rules.js'
import { costCommit, replayCost } from './replay.mjs'
import { periods } from './history.mjs'

const sum = values => values.reduce((a, b) => a + b, 0)
const mean = values => sum(values) / values.length
function sample(values) {
  const sorted = [...values].sort((a,b) => a - b)
  return p => {
    const index = (sorted.length - 1) * p, i = Math.floor(index)
    return sorted[i] + (sorted[Math.ceil(index)] - sorted[i]) * (index - i)
  }
}
const median = values => sample(values)(.5)
const week = r => Math.floor((r.t + 9*H + 3*D) / (7*D))
function sampler(blocks) {
  let seed = 20270101
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return blocks[Math.floor(seed / 2**32 * blocks.length)]
  }
}

// 按开判月份成组重抽两币，连环保留同一周的事件，以免假定每笔相互独立。
// 组数不足时不显示误差区间。分位区间描述样本分布，与估计值的误差区间分开。
function bootstrap(rows, measurements, byMonth = false) {
  const blocks = Object.values(Object.groupBy(rows, byMonth ? r => jst(r.t).slice(0,7) : week))
  const result = {}
  for (const [key, stat] of Object.entries(measurements)) {
    const series = rows.map(x => x[key])
    assert.ok(series.length && series.every(Number.isFinite))
    result[key] = { value: stat(series) }
    if (stat === median) {
      const q = sample(series)
      result[key].quartiles = [q(.25), q(.75)]
    }
  }
  if (blocks.length >= 5) {
    const pick = sampler(blocks)
    const draws = Object.fromEntries(Object.keys(result).map(k => [k, []]))
    for (let i=0; i<2000; i++) {
      const copy = Array.from({length: blocks.length}, pick).flat()
      for (const [key, stat] of Object.entries(measurements)) {
        draws[key].push(stat(copy.map(r => r[key])))
      }
    }
    for (const [key, series] of Object.entries(draws)) {
      const q = sample(series)
      result[key].ci = [q(.025), q(.975)]
    }
  }
  return { n: rows.length, blocks: blocks.length, ...result }
}

export function summarizeCosts(trades) {
  return Object.fromEntries(['1h','4h','1d'].map(layer => {
    const rows = trades.filter(t => t.layer === layer && t.hit != null)
    // 目标在对数距离上对称，只看远近是 50%，对应的 Brier 损失恒为 0.25。
    const stats = bootstrap(rows, { hit: mean, net: mean, probability: mean, lift: mean }, true)
    const [from, to] = periods[1]
    const earlier = rows.filter(r => r.t>=from && r.t<to)
    const window = bootstrap(earlier, { net:mean }, true)
    return [layer, { ...stats, wins: sum(rows.map(r => r.hit)), window }]
  }))
}

// https://www.gate.com/docs/developers/apiv4/en/futures/  contract_stats 和 candlesticks
// 强平、持仓、K 线分组对齐。Gate 原始数据只在内存使用，不落盘、不发布。
async function gateSeries(symbol, start, end) {
  const api = gate(symbol)
  const rows = await mapLimit(Array.from({length:Math.ceil((end-start)/(680*H))}, (_,i) => start + i*680*H), 2, async from => {
    const to = Math.min(from + 680 * H, end)
    permitted(from, to)
    const stats = new URL(api.accounts)
    stats.searchParams.set('from', from / 1000)
    stats.searchParams.set('limit', (to-from)/H)
    const candles = new URL(api.candles)
    candles.searchParams.set('from', from / 1000)
    candles.searchParams.set('to', to / 1000 - 1)
    const [records, prices] = await Promise.all([json(stats.href), json(candles.href)])
    const bars = new Map(prices.map(b => [b.t*1000,b]))
    const positive = x => x != null && x !== '' && Number.isFinite(+x) && +x > 0
    const valid = x => x != null && x !== '' && Number.isFinite(+x) && +x >= 0
    return records.filter(r => r.time*1000 >= from && r.time*1000 < to).map(r => {
      const t = r.time*1000, b = bars.get(t)
      assert.ok(b && [b.o,b.c,b.h,b.l,r.open_interest_usd,r.mark_price].every(positive), '持仓或价格缺失')
      assert.ok([r.short_liq_usd_new, r.long_liq_usd_new].every(valid), '单侧强平缺失')
      return { t, oi: +r.open_interest_usd / +r.mark_price, up: +r.short_liq_usd_new, down: +r.long_liq_usd_new,
        o: +b.o, c: +b.c, h: +b.h, l: +b.l }
    })
  })
  const data = rows.flat().sort((a,b) => a.t - b.t)
  assert.ok(data.length === (end-start)/H && data.every((r,i) => r.t === start+i*H), '强平小时有缺口')
  return data
}

const lookback = 720
// 先看过去 30 天同侧强平的分布。跳过不足整整七日跟踪的尾段。
// 同一小时只归到强平较多的一侧，退出阈值锁在开始时刻，避免反复计入同一轮。
export function episodes(forced, prices) {
  const sides = { up: [], down: [] }
  const last = forced.length - 7*24 - 1
  for (let i = lookback; i <= last; i++) {
    const r = forced[i]
    if (r.up === r.down) continue
    const up = r.up > r.down, side = up ? 'up' : 'down'
    const q = sample(forced.slice(i-lookback, i).map(x => x[side]))
    if (r[side] <= q(.99)) continue
    const floor = q(.90)
    let finish = i
    const continues = x => x[side] > floor && x[side] > x[up?'down':'up']
    while (finish < last && continues(forced[finish+1])) finish++
    if (finish === last && continues(forced[finish+1])) break
    const path = prices.slice(i, finish+1)
    const extreme = up ? Math.max(...path.map(b => b.h)) : Math.min(...path.map(b => b.l))
    const close = prices[finish].c
    sides[side].push({
      t: r.t, hours: finish-i+1, stop: extreme / prices[i].o - 1,
      day3: prices[finish+72].c / close - 1, day7: prices[finish+168].c / close - 1
    })
    i = finish
  }
  return sides
}

// 正常波动定义为小时对数涨跌绝对值不超过此前 720 小时的均方根。
// 先用当时已公布的同所持仓与 K 线建图，再以这一小时的高低筛选扫过的估值。
function comparison(rows) {
  const records = []
  for (let i = lookback; i < rows.length; i++) {
    const r = rows[i], past = rows.slice(i-lookback, i)
    const typical = Math.sqrt(mean(past.map(x => Math.log(x.c/x.o) ** 2)))
    if (Math.abs(Math.log(r.c/r.o)) > typical) continue
    const crossed = estimateLiquidations(past).filter(p => p.side > 0 ? p.price <= r.h : p.price >= r.l)
    records.push({ t:r.t, ratio:[sum(crossed.map(p => p.usd)), r.up+r.down] })
  }
  const ratio = pairs => sum(pairs.map(p => p[0])) / sum(pairs.map(p => p[1]))
  assert.ok(records.length)
  const blocks = Object.values(Object.groupBy(records,week))
    .map(g => [sum(g.map(r=>r.ratio[0])), sum(g.map(r=>r.ratio[1]))])
  assert.ok(blocks.every(pair => pair[1] > 0))
  // 成组抽取每周的两项总量，保持分子分母的配对。
  const draw = sampler(blocks)
  const ci = sample(Array.from({length:2000}, () => ratio(Array.from({length:blocks.length}, draw))))
  return { n:records.length, ratio:ratio(records.map(r => r.ratio)), ci:[ci(.025),ci(.975)] }
}

async function cascades(symbol, start, end) {
  const [forced, bars] = await Promise.all([gateSeries(symbol,start,end), archivedRange(symbol,'1h',start,end)])
  assert.ok(bars.length === forced.length && bars.every((b,i) => b.t === forced[i].t), '币安与 Gate 小时未对齐')
  const events = episodes(forced,bars)
  const describe = rows => bootstrap(rows, { stop:median, hours:median, day3:median, day7:median })
  const result = { down:describe(events.down), up:describe(events.up), normal:comparison(forced) }
  console.log(symbol,JSON.stringify(result))
  return result
}

async function generate() {
  const arg=process.argv.find(s=>s.startsWith('--end='))
  const end=arg?Date.parse(arg.slice(6)):Math.floor(Date.now()/D)*D-D
  const start=end-170*D
  permitted(start,end)
  assert.ok(start>=firstLive && end<=Date.now() && end%D===0, '仅使用 2026-03-01 起的完整归档日')
  const history={ baseVersion:3, commit:costCommit, periods, start:start+lookback*H, end, cascades:{} }
  console.log('强平统计区间，日本时间',jst(history.start),'至',jst(end),'前，末尾保留 7 日跟踪')
  for (const symbol of ['BTC','ETH']) history.cascades[symbol]=await cascades(symbol,start,end)
  history.costs=summarizeCosts(await replayCost())
  const data = JSON.stringify(history, (k,v) => {
    if (typeof v !== 'number') return v
    assert.ok(Number.isFinite(v))
    return +v.toFixed(7)
  },2).replace(/\[\s*(-?[\d.]+),\s*(-?[\d.]+)\s*\]/g,'[$1, $2]')
  const header='// node tests/outcomes.mjs --end='+new Date(end).toISOString().slice(0,10)+' 生成。仅含汇总统计。\n'
  await writeFile(new URL('../site/history.js',import.meta.url),header+'export const history = '+data+'\n')
}
if (import.meta.main) await generate()
