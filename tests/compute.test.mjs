// 只调用纯计算，没有接口请求。模拟 UTC 0 点前后的分钟归档延迟与校正。
import assert from 'node:assert/strict'
import test from 'node:test'
import { compute } from '../jobs/compute.mjs'
import { selected } from '../site/engine.js'
import { H, M, layers, span } from '../site/config.js'
import { table } from '../site/rules.js'

const zero = Date.UTC(2031, 0, 1)
const first = zero - 2 * H + 7 * M + 26_000
const cursor = zero - 2 * H + 8 * M
const price = { BTC: 50000, ETH: 2000 }
const symbols = Object.keys(price)
const floor = (t, step) => Math.floor(t / step) * step
const persist = x => JSON.parse(JSON.stringify(x))
const fingerprint = '1234567890abcdef'

function market(symbol, time, { archiveUntil = 0, lows = {}, gap, rank = .5, latest = 1 } = {}) {
  const p = price[symbol]
  const bars = {}
  for (const layer of Object.keys(layers)) {
    const step = span[layer]
    const initial = floor(first, step)
    const start = initial - 200 * step
    const rows = []
    for (let t = start; t + step <= time; t += step) {
      const c = t < initial && (initial - t) / step % 2 === 0 ? p * 1.01 : p
      rows.push({ t, o: c, h: c, l: c, c, v: 5000, source: '币安归档' })
    }
    bars[layer] = rows
  }
  bars['1m'] = []
  for (let t = floor(first, M); t + M <= time; t += M) {
    if (t === gap) continue
    bars['1m'].push({ t, o: p, h: p, l: p * (lows[t] ?? 1), c: p, v: 20,
      source: t < archiveUntil ? '币安归档' : 'OKX 换算' })
  }
  return { symbol, time, price: p * latest, source: '币安推送', bars, oi: [], warnings: [],
    r: rank, ratioTime: floor(time, H), ratioSource: 'OKX', usdt: { price: 1 } }
}

function inputs(previous, time, options) {
  const markets = Object.fromEntries(symbols.map(s => [s, market(s, time, options)]))
  return { markets, chain: {}, previous: previous?.snapshot, state: previous?.next, generated: time + 500, fingerprint }
}
const run = (prior, time, options) => persist(compute(inputs(prior, time, options)))
const current = (run, symbol = 'BTC', layer = '1h') => selected(run.snapshot.coins[symbol].book[layer])
const fixed = (run, symbol = 'BTC') => run.next.checkpoints[symbol]
const scored = (run, symbol = 'BTC') => fixed(run, symbol).book['1h'].score?.selected
const init = run(null, first)

test('首次六条判断只暂记。半根分钟的旧低点不应作废，首根完整归档分钟可立即判完', () => {
  assert.equal(init.ledger.length, 6)
  assert.ok(init.ledger.every(x => x.event === 'initial' && x.status === '暂'))
  assert.ok(init.ledger.filter(x => x.layer === '4h').every(x => x.version === 'A' && x.alternate.version === 'B'))
  assert.equal(fixed(init).cursor, cursor)
  assert.equal(scored(init), undefined)
  const ignore = run(init, cursor + 2 * M, { archiveUntil: cursor + 2 * M, lows: { [cursor - M]: .945 } })
  assert.equal(scored(ignore).count, 0)
  assert.equal(current(ignore).at, first)
  assert.ok(ignore.ledger.every(x => x.event === 'tick' && x.status === '暂'))
  const hit = run(init, cursor + 2 * M, { archiveUntil: cursor + 2 * M, lows: { [cursor]: .945 } })
  assert.equal(scored(hit).count, 1)
  const row = hit.ledger.find(x => x.symbol === 'BTC' && x.layer === '1h' && x.result)
  assert.equal(row.t, cursor + M)
  assert.equal(row.event, 'invalid')
  assert.equal(row.result.end, cursor)
  assert.equal(row.result.side, -1)
  assert.equal(row.status, undefined)
})

test('跨年漏跑三小时，每根 K 线按 UTC 补齐。缺失快照不补造，临时行按时序追加', () => {
  const next = run(init, first + 3 * H)
  assert.deepEqual(next.ledger.map(x => x.t), next.ledger.map(x => x.t).sort((a, b) => a - b))
  for (const symbol of symbols) {
    const own = next.ledger.filter(x => x.symbol === symbol)
    assert.deepEqual(own.filter(x => x.missing).map(x => x.t), [zero - H, zero])
    assert.ok(own.filter(x => x.missing).every(x => /大户、借贷、公开地址余额/.test(x.missing)))
    for (const layer of Object.keys(layers)) {
      const closes = own.filter(x => x.layer === layer && x.event === 'close')
      assert.deepEqual(closes.map(x => x.t), layer === '1h' ? [zero - H, zero, zero + H] : [zero])
      assert.ok(closes.every(x => x.status === '暂' && x.bar + span[layer] === x.t))
      assert.ok(closes.every(x => x.t === zero + H ? !x.late : x.late === '迟到'))
      const d = current(next, symbol, layer)
      assert.deepEqual(table(d).rows, d.rows)
      assert.equal(d.lastBar.t + span[layer], floor(first + 3 * H, span[layer]))
    }
    assert.equal(fixed(next, symbol).cursor, cursor)
    assert.equal(scored(next, symbol), undefined)
  }
})

test('归档纠正换算低点，从正式游标重建临时判断，未归档的旧时段不重复写入', () => {
  const falseLow = cursor + 3 * M, later = cursor + 12 * M
  const temp = run(init, later, { lows: { [falseLow]: .945 } })
  assert.ok(temp.ledger.some(x => x.event === 'invalid' && x.status === '暂'))
  assert.equal(scored(temp), undefined)
  const cutoff = cursor + 5 * M
  const revised = run(temp, later + M, { archiveUntil: cutoff })
  const direct = run(init, later + M, { archiveUntil: cutoff })
  assert.equal(fixed(revised).cursor, cutoff)
  assert.equal(scored(revised).count, 0)
  assert.deepEqual(current(revised), current(direct))
  assert.equal(current(revised).at, first)
  assert.ok(revised.ledger.every(x => x.t > later))
  // 临时尾段原有的冲破必须按分钟重放，但不可重复记入 log。
  const realLow = cutoff + M
  const interim = run(init, later, { lows: { [falseLow]: .945, [realLow]: .945 } })
  const replay = run(interim, later + M, { archiveUntil: cutoff, lows: { [realLow]: .945 } })
  assert.equal(current(replay).at, realLow + M)
  assert.equal(scored(replay).count, 0)
  assert.ok(replay.ledger.every(x => x.t > later))
  const final = run(replay, later + 2 * M, { archiveUntil: later + 2 * M, lows: { [realLow]: .945 } })
  assert.equal(scored(final).count, 1)
  assert.equal(final.ledger.filter(x => x.symbol === 'BTC' && x.layer === '1h' && x.result).length, 1)
  const retry = run(final, later + 2 * M, { archiveUntil: later + 2 * M, lows: { [realLow]: .945 } })
  assert.equal(retry.ledger.length, 0)
  assert.deepEqual(scored(retry), scored(final))
  assert.deepEqual(retry.next, final.next)
})

test('分钟缺口冻结正式进度，归档补齐后只追加新结果，重跑不改任何输入', () => {
  const gap = cursor + M, hit = cursor + 4 * M, until = cursor + 8 * M
  const sparse = run(init, until, { archiveUntil: until, gap, lows: { [hit]: .945 } })
  assert.equal(fixed(sparse).cursor, gap)
  assert.equal(scored(sparse).count, 0)
  assert.ok(sparse.snapshot.coins.BTC.warnings.some(x => x.includes('分钟线缺口')))
  const args = inputs(sparse, until, { archiveUntil: until, lows: { [hit]: .945 } })
  const before = JSON.stringify(args)
  const result = persist(compute(args))
  assert.ok(JSON.stringify(args) === before, '不得修改已经传入的快照、归档或临时状态')
  assert.equal(fixed(result).cursor, until)
  assert.equal(scored(result).count, 1)
  assert.ok(result.ledger.every(x => x.result && !x.status))
  assert.equal(result.ledger.length, 6)
  const same = persist(compute(args))
  assert.deepEqual(same, result)
})

test('没有新归档时沿用临时方向，跨分钟重跑保留原快照，同一刻不复写 tick 或快照', () => {
  const interim = run(init, cursor + 6 * M + 15000, { lows: { [cursor + M]: .945 } })
  const next = run(interim, cursor + 10 * M)
  assert.equal(current(next).at, cursor + 2 * M)
  const args = inputs(next, cursor + 10 * M)
  const before = JSON.stringify(args)
  const again = persist(compute(args))
  assert.ok(JSON.stringify(args) === before)
  assert.equal(again.ledger.length, 0)
  assert.deepEqual(again.next.saved, next.next.saved)
  const revised = run(next, cursor + 10 * M + 20000, { latest: 1.001 })
  assert.equal(revised.ledger.length, 6)
  assert.ok(revised.ledger.every(x => x.event === 'tick' && x.status === '暂'))
  assert.equal(current(next).price, price.BTC)
})

test('归档重放使用当时保存的人数分位，不把本轮较晚的分位倒填给过去', () => {
  const sample = run(init, first + H, { rank: .75 })
  const archive = run(sample, first + 3 * H, { rank: .05, archiveUntil: zero + H })
  const midnight = archive.ledger.filter(x => x.layer === '4h' && x.t === zero && x.event === 'close')
  assert.equal(midnight.length, 2)
  assert.ok(midnight.every(x => x.r === .75 && x.version === 'A' && x.alternate.version === 'B' && !x.status))
  assert.ok(archive.next.saved.BTC.every(item => item.t > fixed(archive).cursor))
  assert.equal(archive.next.since, first + 500)
})
