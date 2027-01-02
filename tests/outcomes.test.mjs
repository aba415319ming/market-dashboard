import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeCosts } from './outcomes.mjs'
import { costCommit } from './replay.mjs'
import { history } from '../site/history.js'
import { multiplierText, backtestText } from '../site/outlook.js'
import { H, number, pct } from '../site/config.js'
import { permitted } from '../site/venues.js'

test('历史统计脚本按同一轮计算远近对照，双穿剔除，月份成组重抽且可重复', () => {
  const rows=['1h','4h','1d'].flatMap(layer=>Array.from({length:16},(_,i)=>({
    t: Date.UTC(2023,i+1,1), layer, hit:i%2, net:i, probability:.5, lift:0
  })))
  const sample=summarizeCosts([...rows,{layer:'4h',hit:null}])
  assert.deepEqual(sample,summarizeCosts(rows))
  assert.equal(sample['4h'].n,16)
  assert.equal(sample['4h'].wins,8)
  assert.equal(sample['4h'].lift.value,0)
  assert.ok(sample['4h'].hit.ci[0]<.5 && sample['4h'].hit.ci[1]>.5)
})

test('网页只读生成的统计，样本期避开保留期，误差和次数可核对', () => {
  assert.equal(history.commit,costCommit)
  for (const pair of history.periods) permitted(...pair)
  permitted(history.start-720*H,history.end)
  const html=backtestText()
  for (const row of Object.values(history.costs)) {
    assert.ok(Math.abs(row.wins/row.n-row.hit.value)<1e-7)
    assert.ok(html.includes(number(row.n))&&html.includes(pct(row.hit.value,2)))
    assert.ok(html.includes(number(row.net.value,2)))
    assert.ok(html.includes(number(row.window.n)) && html.includes(number(row.window.net.value,2)))
    for (const metric of [row.hit,row.probability,row.net,row.lift]) {
      assert.ok(metric.ci.length === 2 && metric.ci.every(Number.isFinite) && metric.ci[0] <= metric.ci[1])
    }
  }
})

test('只给 Gate 常规小时估算和实际强平的倍数，各币样本独立',()=>{
  for(const symbol of ['BTC','ETH']){
    const r=history.multipliers[symbol]
    const html=multiplierText(symbol)
    assert.ok(r.n>0 && r.ratio>0 && r.ci[0]<=r.ratio && r.ci[1]>=r.ratio)
    assert.ok(html.includes('Gate')&&html.includes(number(r.n)))
    for(const value of [r.ratio,...r.ci])assert.ok(html.includes(number(value,1)))
  }
})
