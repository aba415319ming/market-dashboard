import test from 'node:test'
import assert from 'node:assert/strict'
import { ALGORITHM_VERSION, M } from '../site/config.js'
import { recordLines,recordSummary } from '../site/records.js'
import { score } from '../site/rules.js'

test('旧中层偏下锁定原报六成，双穿和无方向不增加校准样本', () => {
  const d = {ok:true,symbol:'BTC',layer:'4h',price:100,sigma:.02,direction:-1,s:-.4,probability:.6}
  const minute = (i,h,l) => ({t:Date.UTC(2027,0,1)+i*M,h,l})
  const start = score(null,d,minute(0,100,100))
  const changed = score(start,{...d,direction:1,s:.1,probability:.53},minute(1,100,90))
  const done = score(changed,{...d,direction:0,s:0,probability:null},minute(2,110,90))
  assert.equal(done.probabilityCount,1)
  assert.equal(done.probabilitySum,.6)
  assert.equal(done.pending,undefined)
  assert.equal(done.unresolved,1)
  const text=recordLines({versions:{4:{'4h':done}}}).join(' ')
  assert.match(text,/第 4 版 · 旧中层两倍波动.*1 次，对 1 次.*平均报 60\.0%，偏差 \+40\.0 个百分点/)
})

test('小时题分版本和期限显示对错，未到和双穿不算胜负，前台不公布本轮方向概率',()=>{
  const row={right:2,wrong:1,miss:5,pending:3,ambiguous:2,provisional:1,probabilitySum:1.6}
  const questions={current:[{id:'BTC-123-4h',start:Date.UTC(2027,0,1),hours:4,price:50000,up:51000,down:49000,
    probability:.754,direction:-1}],versions:{5:{4:row,24:row},6:{4:row}},
    reactions:[{kind:'break',side:-1,start:Date.UTC(2027,0,1),hours:4,change:-.02,archived:true}]}
  const text=recordLines({symbol:'BTC',questions}).join(' ')
  assert.match(text,/第 6 版.*第 5 版 · 4 小时.*第 5 版 · 24 小时/)
  assert.match(text,/对 2 · 错 1 · 未到 5 · 待判 3 · 顺序不明 2（含暂记 1）/)
  assert.match(text,/命中率 66\.7%/)
  assert.match(text,/BTC-123-4h.*51,000.*49,000/)
  assert.match(text,/09:00 下破 · 4 小时后 -2\.00%/)
  assert.doesNotMatch(text,/75\.4|偏下|NaN|Infinity/)
})

test('旧版只列有效方向记录，校准偏差与样本区间按原报概率算，不混入新题',()=>{
  const versions={3:{'4h':{count:3,wins:2},'1h':{count:99,wins:99}},
    4:{'4h':{count:2,wins:1,probabilityCount:1,probabilitySum:.5}},
    5:{'4h':{count:111,wins:111}}}
  const row={right:60,wrong:40,miss:5,pending:1,probabilitySum:54}
  const m={versions,questions:{versions:{[ALGORITHM_VERSION]:{24:row}}}}
  assert.equal(recordSummary(m),'24 小时　对 60 · 错 40 · 未到 5 · 待判 1')
  const text=recordLines(m).join(' ')
  assert.match(text,/100 次，对 60 次，命中率 60\.0%（50\.2% 至 69\.1%）/)
  assert.match(text,/平均报 54\.0%，偏差 \+6\.0 个百分点（-3\.8 至 \+15\.1）/)
  assert.match(text,/第 3 版.*3 次，对 2 次.*原报概率不全.*第 4 版.*命中率 50\.0%.*原报概率不全/)
  assert.doesNotMatch(text,/99 次|111 次|平均报 25|瞎猜|NaN|Infinity/)
})

test('没有发题时不显示假零值，全部命中也保留误差范围',()=>{
  assert.equal(recordSummary({}),'还没有发题')
  assert.doesNotMatch(recordLines({}).join(' '),/0 次，对|0\.0%|NaN|Infinity/)
  const row={right:1,wrong:0,miss:0,pending:0,neutral:1,probabilitySum:.5}
  const text=recordLines({questions:{versions:{5:{4:row}}}}).join(' ')
  assert.match(text,/其中无信号 1 题.*命中率 100\.0%（20\.7% 至 100\.0%）/)
})
