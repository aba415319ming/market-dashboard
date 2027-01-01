import test from 'node:test'
import assert from 'node:assert/strict'
import { episodes, summarizeCosts } from './outcomes.mjs'
import { costCommit } from './replay.mjs'
import { history } from '../site/history.js'
import { aftershock, backtestText } from '../site/outlook.js'
import { H, number, pct } from '../site/config.js'
import { permitted } from '../site/venues.js'

const series = n => ({
  forced: Array.from({length:n},(_,i) => ({ t:i*H, up:1, down:1 })),
  prices: Array.from({length:n},() => ({o:100,h:101,l:99,c:100}))
})
const closeTo = (value, expected) => assert.ok(Math.abs(value-expected)<1e-10)

test('相邻同向爆仓合为一轮，停点看极值，三日七日从最后一小时收盘量', () => {
  const { forced, prices } = series(900)
  forced[720].down=20
  forced[721].down=5
  prices[720].l=70
  prices[721]={o:80,l:75,h:90,c:80}
  prices[721+72].c=88
  prices[721+168].c=76
  const {down,up}=episodes(forced,prices)
  assert.equal(down.length,1)
  assert.equal(up.length,0)
  const [r]=down
  assert.equal(r.t,720*H)
  assert.equal(r.hours,2)
  closeTo(r.stop,-.3)
  closeTo(r.day3,.1)
  closeTo(r.day7,-.05)
})

test('上行按另一侧计算，反向大额立即另起，七天未满的尾段不计', () => {
  const {forced,prices}=series(900)
  forced[720].up=80
  forced[721].down=90
  forced[721].up=40
  prices[720]={o:100,h:120,l:99,c:110}
  prices[720+72].c=99
  prices[720+168].c=121
  forced[731].up=200
  forced[732].up=150
  const {up,down}=episodes(forced,prices)
  assert.equal(down.length,1)
  assert.equal(up.length,1)
  assert.equal(up[0].hours,1)
  closeTo(up[0].stop,.2)
  closeTo(up[0].day3,-.1)
  closeTo(up[0].day7,.1)
})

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

test('网页只读生成的统计，样本期避开保留期，误差和次数可核对，缺堆不编造停点', () => {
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
  for (const symbol of ['BTC','ETH']) for (const side of [-1,1]) {
    const r=history.cascades[symbol][side>0?'up':'down']
    const {brief,detail}=aftershock(symbol,side,2000)
    assert.ok(side*r.stop.value>=0 && r.n>0)
    assert.ok(brief.includes(number(2000*(1+r.stop.value))))
    assert.ok(brief.includes(pct(r.day3.value,1,true)) && brief.includes(pct(r.day7.value,1,true)))
    assert.ok(detail.includes(r.n+' 次')&&detail.includes('收盘价')&&detail.includes('中间一半'))
    assert.ok(aftershock(symbol,side,null).brief.includes('没算'))
  }
})
