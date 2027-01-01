// 只调用纯计算，没有接口请求。模拟 UTC 0 点前后的分钟归档延迟与校正。
import assert from 'node:assert/strict'
import test from 'node:test'
import { compute } from '../jobs/compute.mjs'
import { selected } from '../site/engine.js'
import { ALGORITHM_VERSION, H, M, layers, span } from '../site/config.js'
import { table } from '../site/rules.js'

const zero = Date.UTC(2031, 0, 1)
const first = zero - 2 * H + 7 * M + 26_000
const cursor = zero - 2 * H + 8 * M
const price = { BTC: 50000, ETH: 2000 }
const symbols = Object.keys(price)
const floor = (t, step) => Math.floor(t / step) * step
const persist = x => JSON.parse(JSON.stringify(x))
const fingerprint = '1234567890abcdef'

function market(symbol, time, { archiveUntil = 0, lows = {}, highs = {}, closes = {}, gap, rank = .5, latest = 1 } = {}) {
  const p = price[symbol]
  const bars = {}
  for (const layer of Object.keys(layers)) {
    const step = span[layer]
    const initial = floor(first, step)
    const start = initial - 200 * step
    const rows = []
    for (let t = start; t + step <= time; t += step) {
      const c = t < initial ? p * (((initial - t) / step % 2 === 0 ? 1.01 : 1) - (initial-t)/step*.00001) : p
      rows.push({ t, o: c, h: c, l: c, c, v: 5000, source: '币安归档' })
    }
    bars[layer] = rows
  }
  bars['1m'] = []
  for (let t = floor(first, M); t + M <= time; t += M) {
    if (t === gap) continue
    bars['1m'].push({ t, o: p, h: p * (highs[t] ?? 1), l: p * (lows[t] ?? 1), c: p * (closes[t] ?? 1), v: 20,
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
const current = (run, symbol = 'BTC', layer = '4h') => selected(run.snapshot.coins[symbol].book[layer])
const fixed = (run, symbol = 'BTC') => run.next.checkpoints[symbol]
const scored = (run, symbol = 'BTC') => fixed(run, symbol).book['4h'].score?.selected
const init = run(null, first)

test('首次六条判断只暂记。半根分钟的旧低点不应作废，首根完整归档分钟可立即判完', () => {
  assert.equal(init.ledger.length, 6)
  assert.ok(init.ledger.every(x => x.event === 'initial' && x.status === '暂'))
  assert.ok(init.ledger.filter(x => x.layer === '4h').every(x => x.version === 'A' && x.alternate.version === 'B'))
  assert.equal(fixed(init).cursor, cursor)
  assert.equal(scored(init), undefined)
  const before = run(init, cursor + 2 * M, { lows: { [cursor - M]: .945 } })
  assert.equal(current(before).at, first)
  assert.ok(before.ledger.every(row => row.event === 'tick' && row.status === '暂'))
  const ignore = run(init, cursor + 2 * M, { archiveUntil: cursor + 2 * M, lows: { [cursor - M]: .945 } })
  assert.equal(scored(ignore).count, 0)
  assert.equal(current(ignore).at, first)
  assert.ok(ignore.ledger.every(x => x.event === 'tick' && x.status === '暂'))
  const hit = run(init, cursor + 2 * M, { archiveUntil: cursor + 2 * M, lows: { [cursor]: .945 } })
  assert.equal(scored(hit).count, 1)
  const row = hit.ledger.find(x => x.symbol === 'BTC' && x.layer === '4h' && x.result)
  assert.equal(row.t, cursor + M)
  assert.equal(row.event, 'invalid')
  assert.equal(row.result.end, cursor)
  assert.equal(row.result.side, -1)
  assert.equal(row.status, '已确认')
})

test('跨年漏跑两次，补足两根旧小时线和本次小时线，三层均无缺口', () => {
  // 与定时采集一致，漏跑后拉取范围从正式进度开始，不包含第一个报价前的半根。
  const args = inputs(init, first + 3 * H)
  for (const m of Object.values(args.markets)) m.bars['1m'] = m.bars['1m'].filter(row => row.t >= cursor)
  const next = persist(compute(args))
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
    assert.equal(next.snapshot.coins[symbol].gap, false)
    assert.equal(next.snapshot.coins[symbol].cursor, floor(first + 3 * H, M))
    assert.deepEqual(next.snapshot.coins[symbol].warnings, [])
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
  assert.equal(final.ledger.filter(x => x.symbol === 'BTC' && x.layer === '4h' && x.result).length, 1)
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
  assert.ok(result.ledger.every(x => (x.layer!=='4h'||x.result) && x.status === '已确认'))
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
  assert.ok(midnight.every(x => x.r === .75 && x.version === 'A' && x.alternate.version === 'B' && x.status === '已确认'))
  assert.ok(archive.next.saved.BTC.every(item => item.t > fixed(archive).cursor))
  assert.equal(archive.next.since, first + 500)
})

test('单分钟尖峰不触发重定。归档仍按原始最高、最低判方向及每一格，双穿不计次', () => {
  const end = cursor + M
  const lows = { [cursor]: .9 }, highs = { [cursor]: 1.1 }
  const wick = run(init, end, { archiveUntil: end, lows })
  const both = run(init, end, { archiveUntil: end, lows, highs })
  for (const symbol of symbols) for (const layer of Object.keys(layers)) {
    const d = fixed(wick, symbol).book[layer]
    assert.equal(selected(d).at, first)
    assert.equal(selected(d).event, 'tick')
    assert.equal(selected(d).invalid, current(init, symbol, layer).invalid)
    assert.equal(d.score.selected.finished?.side, layer==='4h'?-1:undefined)
    assert.equal(d.score.selected.rows[5].hits, 1)
    assert.equal(d.score.selected.rows[3].hits, 0)
    assert.equal(d.score.selected.rows[3].count, 1)
    const tie = fixed(both, symbol).book[layer].score.selected
    assert.equal(tie.unresolved, layer==='4h'?1:0)
    assert.equal(tie.count, 0)
    assert.equal(tie.rows[3].unresolved, 1)
    assert.equal(tie.rows[5].unresolved, 1)
  }
  assert.equal(wick.ledger.filter(x => x.result?.side === -1 && x.event === 'tick').length, 2)
  assert.equal(both.ledger.filter(x => x.result?.side === 0).length, 2)
})

test('只用已经发生的分钟。后续收回、持续或反向尖峰均不能改写先前事件和成绩', () => {
  const cut = cursor + 2 * M, end = cut + 2 * M
  const lows = { [cursor]: .9, [cursor + M]: .9 }
  const brief = run(init, cut, { archiveUntil: cut, lows, closes: lows })
  const official = (batch, t) => batch.ledger.filter(row => row.status === '已确认' && row.t <= t)
  const prefix = official(brief, cut)
  assert.equal(prefix.length, 4)
  assert.ok(prefix.every(row => row.result?.side === -1 && row.event === 'tick'))
  assert.equal(scored(brief).count, 2)
  assert.equal(fixed(brief).spike.t, cursor)
  for (const tail of [1, .9, 1.1]) {
    const options = {
      archiveUntil: end,
      lows: { ...lows, [cut]: Math.min(tail, 1) },
      highs: { [cut]: Math.max(tail, 1) },
      closes: { ...lows, [cut]: tail }
    }
    const whole = run(init, end, options)
    const resumed = run(brief, end, options)
    assert.deepEqual(official(whole, cut), prefix)
    assert.deepEqual(official(resumed, end), official(whole, end).filter(row => row.t > cut))
    assert.deepEqual(resumed.next.checkpoints, whole.next.checkpoints)
    if (tail === .9) assert.ok(whole.ledger.some(row => row.t === cut + M && row.event === 'invalid'))
    if (tail === 1) assert.ok(whole.ledger.every(row => row.event === 'tick'))
  }
})

// 每一批给出不同的持仓、人数和借贷。上方第二步窗口落在 1.05 倍现价附近，
// 能直接从记录的小格金额核对当时到底使用了哪批快照。
function withSources(prior, time, rank, loanUSD, oiDelta, archiveUntil = 0) {
  const args = inputs(prior, time, { rank, archiveUntil })
  for (const symbol of symbols) {
    const m = args.markets[symbol], p = price[symbol]
    m.oiTime = floor(time, H)
    m.oi = [0, 1].map(i => ({
      t: m.oiTime - (2 - i) * H, h: p * 1.016, l: p * 1.016, c: p * 1.016, oi: 1000 + i * oiDelta
    }))
    args.chain[symbol] = {
      loans: { at: time, source: '合成借贷' },
      points: [{ kind: 'loan', side: 1, price: p * 1.05, usd: loanUSD }]
    }
  }
  return persist(compute(args))
}

test('旧收盘只用当时已公布的持仓、人数和借贷。改变后来输入不会影响早先记录', () => {
  const seed = withSources(null, first, .4, 1111, 10)
  const sample = withSources(seed, first + H, .75, 2222, 20)
  const until = first + 3 * H
  const one = withSources(sample, until, .05, 3333, 30, until)
  const two = withSources(sample, until, .95, 9999, 90, until)
  const closes = batch => batch.ledger.filter(row => row.event === 'close' && row.status === '已确认')
  assert.deepEqual(closes(one), closes(two))
  for (const symbol of symbols) {
    const hourly = closes(one).filter(r => r.symbol === symbol && r.layer === '1h')
    assert.deepEqual(hourly.map(x => x.t), [zero - H, zero, zero + H])
    for (const row of hourly) {
      const early = row.t === zero - H
      const observed = early ? first : first + H
      assert.equal(row.oiTime, floor(observed, H))
      assert.equal(row.sources.openInterest[1], row.oiTime)
      assert.equal(row.sources.ratio[1], floor(observed, H))
      assert.equal(row.sources.loans[1], observed)
      assert.ok(row.oiTime <= row.t && row.sources.loans[1] <= row.t)
      const cells = row.cells.flatMap(p => p[3])
      assert.ok(cells.every(cell=>cell[2]!==3333&&cell[2]!==9999))
      assert.ok(row.cells.every(c=>c[5]<=row.t))
      // 刚收盘的整点持仓还没有公布，原样保留旧格，不能以旧持仓选新格。
      assert.ok(row.cells.filter(c=>c[5]===row.t).every(c=>c[6].estimate===null&&c[3].every(v=>!v[0])))
      if(early){
        const short25x = 10 * .30 * price[symbol] * 1.016 * 1.036
        assert.ok(seed.snapshot.coins[symbol].points.some(p=>p.kind==='estimate'&&Math.abs(p.usd-short25x)<.01))
      }
    }
    const middle = closes(one).find(row => row.layer === '4h' && row.symbol === symbol)
    assert.equal(middle.r, .75)
    assert.equal(middle.sources.loans[1], first + H)
    assert.equal(middle.oiTime, zero - H)
    assert.equal(one.snapshot.coins[symbol].oiTime, zero + H)
    assert.equal(one.snapshot.coins[symbol].r, .05)
  }
})

test('多空人数中断，正式重放仍给甲及原配对结算，但不能新开甲', () => {
  const at = first + H
  const noRank = run(init, at, { rank: null })
  const hit = floor(at, M) + M
  const until = hit + 2 * M
  const archive = run(noRank, until, { rank: null, lows: { [hit]: .945 }, archiveUntil: until })
  for (const symbol of symbols) {
    const middle = fixed(archive, symbol).book['4h']
    assert.equal(selected(middle).version, 'B')
    assert.equal(middle.score.a.count, 1)
    assert.equal(middle.score.b.count, 1)
    assert.equal(middle.score.pairs, 1)
    assert.equal(middle.score.a.pending, undefined)
    assert.equal(middle.score.waiting, undefined)
    assert.ok(middle.score.b.pending)
  }
})

test('升级时旧成绩按版保存、配对隔离。同版本只改代码指纹，保留新成绩和起算时间', () => {
  const until = cursor + 2 * M
  const prior = run(init, until, { archiveUntil: until, lows: { [cursor]: .945 } })
  assert.equal(scored(prior).count, 1)
  assert.equal(fixed(prior).book['4h'].score.pairs, 1)
  for (const version of [undefined, 1]) {
    const legacy = structuredClone(prior)
    legacy.snapshot.algorithmVersion = version
    legacy.next.algorithmVersion = version
    const start = until + 2 * M
    const fresh = run(legacy, start, { archiveUntil: start })
    assert.equal(fresh.snapshot.coins.BTC.versions[version??1]['4h'].count,1)
    assert.equal(fresh.snapshot.algorithmVersion, ALGORITHM_VERSION)
    assert.equal(fresh.next.algorithmVersion, ALGORITHM_VERSION)
    assert.equal(fresh.next.since, start + 500)
    assert.equal(scored(fresh)?.count ?? 0, 0)
    assert.equal(fixed(fresh).book['4h'].score?.pairs ?? 0, 0)
    assert.ok(fresh.ledger.every(row => !row.result))
    const next = start + 2 * M
    const v2 = run(fresh, next, { archiveUntil: next, lows: { [start + M]: .945 } })
    assert.equal(scored(v2).count, 1)
    const args = inputs(v2, next + M, { archiveUntil: next + M })
    args.fingerprint = 'new-ui-only'
    const kept = persist(compute(args))
    assert.equal(kept.next.since, fresh.next.since)
    assert.equal(scored(kept).count, 1)
    assert.equal(fixed(kept).book['4h'].score.pairs, 1)
    assert.deepEqual(scored(kept).pending, scored(v2).pending)
  }
})

test('首判、重定、暂记、正式、缺快照与停用的每条日志都带算法版本', () => {
  const interim = run(init, first + 3 * H)
  const archived = run(init, cursor + 2 * M, { archiveUntil: cursor + 2 * M, lows: { [cursor]: .945 } })
  const gap = run(init, cursor + 3 * M, { gap: cursor + M })
  const entries = [init, interim, archived, gap].flatMap(batch => batch.ledger)
  assert.ok(entries.some(x => x.status === '暂' && x.event === 'tick'))
  assert.ok(entries.some(x => x.missing))
  assert.ok(entries.some(x => x.result))
  assert.ok(entries.some(x => x.reason))
  assert.ok(entries.some(x => x.alternate))
  for (const row of entries) {
    assert.equal(row.algorithmVersion, ALGORITHM_VERSION)
    if (row.alternate) assert.equal(row.alternate.algorithmVersion, ALGORITHM_VERSION)
  }
})

test('临时分钟缺口下次补齐，不能用恢复时刻覆盖缺口内的收盘或漏记第一次作废', () => {
  const gap = cursor + M, hit = gap + 2 * M
  const missing = run(init, first + 2 * H, { gap })
  assert.ok(missing.snapshot.coins.BTC.gap)
  assert.equal(missing.snapshot.coins.BTC.cursor, gap)
  const repaired = run(missing, first + 3 * H, { lows: { [hit]: .945 } })
  for (const symbol of symbols) {
    assert.equal(repaired.snapshot.coins[symbol].gap, false)
    const records = repaired.ledger.filter(x => x.symbol === symbol && x.layer === '1h')
    const closes = records.filter(row => row.event === 'close')
    assert.deepEqual(closes.map(row => row.t), [zero - H, zero, zero + H])
    assert.ok(closes.every(row => row.bar + H === row.t && row.status === '暂'))
    assert.deepEqual(repaired.ledger.filter(row => row.symbol===symbol&&row.layer==='4h'&&row.event === 'invalid').map(row => row.t), [hit + M])
    assert.equal(scored(repaired, symbol), undefined)
  }
})
