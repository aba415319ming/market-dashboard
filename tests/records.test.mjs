import test from 'node:test'
import assert from 'node:assert/strict'
import { ALGORITHM_VERSION, M } from '../site/config.js'
import { historyText } from '../site/records.js'
import { score } from '../site/rules.js'

test('偏下锁定原来报的六成，双穿和无方向都不增加校准样本', () => {
  const d = {ok:true,symbol:'BTC',layer:'4h',price:100,sigma:.02,direction:-1,s:-.4,probability:.6}
  const minute = (i,h,l) => ({t:Date.UTC(2027,0,1)+i*M,h,l})
  const start = score(null,d,minute(0,100,100))
  const changed = score(start,{...d,direction:1,s:.1,probability:.53},minute(1,100,90))
  const done = score(changed,{...d,direction:0,s:0,probability:null},minute(2,110,90))
  assert.equal(done.probabilityCount,1)
  assert.equal(done.probabilitySum,.6)
  assert.equal(done.pending,undefined)
  const text = historyText({score:{selected:done}}, {}, '4h')
  assert.match(text,/1 次，对 1 次.*平均报 60\.0%，偏差 \+40\.0 个百分点.*同一分钟两边都到 1 次/)
})

test('只统计归档选中的结果，概率误差按原报概率算，旧版按层分开', () => {
  const selected = {count:100, wins:60, probabilitySum:54, probabilityCount:100, unresolved:2}
  const versions = {
    3:{'4h':{count:3,wins:2},'1h':{count:99,wins:99}},
    2:{'4h':{count:0,wins:0}}
  }
  const text = historyText({score:{selected,a:{count:111,wins:111}}}, {versions}, '4h')
  assert.ok(text.includes('第 ' + ALGORITHM_VERSION + ' 版（当前）'))
  assert.match(text,/100 次，对 60 次，命中率 60\.0%（50\.2% 至 69\.1%）/)
  assert.match(text,/平均报 54\.0%，偏差 \+6\.0 个百分点（-3\.8 至 \+15\.1）/)
  assert.match(text,/同一分钟两边都到 2 次，已排除/)
  assert.match(text,/第 3 版.*3 次，对 2 次.*原报概率不全.*第 2 版.*还没有判完的.*第 1 版.*没有判完的/)
  assert.doesNotMatch(text,/99 次|111 次|瞎猜|NaN|Infinity/)
})

test('只看远近时保留各行统计，跳过必中的现价，全中全错也有抽样误差', () => {
  const rows = [{count:1,hits:1,probabilitySum:.5},null,null,{count:1,hits:0,probabilitySum:.4},
    {count:12345,hits:12345,probabilitySum:12345}]
  for (const layer of ['1d','1h']) {
    const text = historyText({score:{selected:{count:0,wins:0,rows}}}, {}, layer)
    assert.match(text,/只看远近，不判方向/)
    assert.match(text,/阶段顶　1 次，对 1 次，命中率 100\.0%（20\.7% 至 100\.0%）/)
    assert.match(text,/向上第一步　1 次，对 0 次，命中率 0\.0%（0\.0% 至 79\.3%）/)
    assert.doesNotMatch(text,/12,345|现价|瞎猜|NaN|Infinity/)
    assert.match(text,/未满 1,000 次/)
  }
})

test('不把没取到的历史或只存部分概率的结果写成零', () => {
  const text = historyText(undefined, {}, '4h')
  assert.match(text,/还没有判完的/)
  assert.match(text,/第 3 版.*未取到该版战绩/)
  assert.doesNotMatch(text,/0 次，对|0\.0%|NaN|Infinity/)
  const selected = {count:2,wins:1,probabilityCount:1,probabilitySum:.5}
  const partial = historyText({score:{selected}}, {}, '4h')
  assert.match(partial,/命中率 50\.0%.*原报概率不全，偏差没算/)
  assert.doesNotMatch(partial,/平均报 25/)
})
