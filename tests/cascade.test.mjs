import test from 'node:test'
import assert from 'node:assert/strict'
import {H,M,routeNames} from '../site/config.js'
import {cascades,nextTouch,table} from '../site/rules.js'
import {advance,sourceTimes,refreshInterest,baseline} from '../site/engine.js'
import {mapFor,freshness,pushText,cascadeHTML,backgroundRows} from '../site/cascade.js'
const now=Date.UTC(2027,0,1,6),sources={estimate:now,whale:now,loan:now}
const point=(price,usd,kind='estimate')=>({price,side:price>100?1:-1,kind,usd})
const depth={time:now,mid:100,tick:1,low:96,high:104,bids:[[99,10],[98,120],[97,140],[96,160]],
  asks:[[101,10],[102,40],[103,250],[104,400]]}

test('每侧 15 格，边界不重复，三类和两边均不相加，按实际起点排序',()=>{
  const points=[point(100,50),point(100.5,4),point(101,6),point(101,9,'loan'),point(100.8,2,'whale'),
    point(85,50,'loan'),point(84.99,99),point(115,66),point(115.1,99),point(99,77)]
  const {up,down}=cascades(100,points,sources,depth)
  assert.equal(up.grid.length,15)
  assert.equal(down.grid.length,15)
  assert.deepEqual(up.piles.map(p=>[p.price,p.usd]),[[100.5,10],[100.8,2],[101,9]])
  assert.equal(up.grid.at(-1).estimate.usd,66)
  assert.equal(down.grid.at(-1).loan.usd,50)
  assert.equal(down.grid[0].estimate.usd,77)
  assert.deepEqual(cascades(100,points.toReversed(),sources,depth),{up,down})
})
test('只比两端之间单边挂单，最后一个实测档外、无成交、过期时不推断',()=>{
  const points=[point(101,35),point(102,40),point(103,50),point(105,200),point(99,109),point(98,2)]
  const m={time:now,price:100,points,oiReady:true,oiTime:now,depth}
  const {up,down}=mapFor(m,now)
  assert.deepEqual(up.piles.map(p=>[p.cost,p.enough]),[[30,true],[210,false],[null,null]])
  assert.match(pushText(up.piles[1]),/要有人接着买/)
  assert.match(pushText(down.piles[0]),/要有人接着卖/)
  assert.equal(mapFor(m,now+3*M).up.piles[0].enough,null)
  assert.equal(mapFor(m,now+5*M).down.piles.length,0)
})
test('旧了只停该项，背景与借贷无数据均不能用零代替',()=>{
  const m={time:now,price:100,points:[point(101,5),point(102,29,'loan'),point(103,2,'whale')],oiTime:now-H,
    snapshotAt:now-H-10*M,loans:{at:now-4*H,up:null},whales:{at:now-H},extras:{background:{events:[{label:'日银',source:'日银',time:null,value:null}]}}}
  assert.deepEqual(sourceTimes(m,now),{estimate:null,loan:null,whale:now-H})
  const map=mapFor(m,now),html=cascadeHTML(m,map,now)
  assert.equal(map.up.piles.length,1)
  assert.equal(map.up.piles[0].kind,'whale')
  assert.match(html,/上方 没算/)
  assert.doesNotMatch(html,/循环借贷|上方 0 美元/)
  assert.match(freshness(m,now,map),/数据停在 .*持仓、借贷旧了/)
  assert.match(backgroundRows(m,'events',now)[0],/没取到/)
})
test('手机补整点先扫过已经清算的仓位。旧快照晚到不会丢掉补好的样本',()=>{
  const m={time:now+M,price:100,book:{'4h':{}},points:[point(101,1),point(108,3,'loan')]}
  const input={oiTime:now,oiReady:true,oi:[{t:now-2*H,oi:10},{t:now-H,oi:20,c:100,l:100,h:100}]}
  const incomplete=structuredClone(m)
  refreshInterest(incomplete,input,[],now+M)
  assert.equal(incomplete.oiReady,false)
  assert.equal(incomplete.points.length,1)
  refreshInterest(m,input,[{t:now,l:99,h:103}],now+M)
  assert.equal(m.oiReady,true)
  assert.ok(m.points.some(p=>p.kind==='estimate'))
  assert.ok(m.points.every(p=>p.price<99||p.price>103))
  const merged=baseline(m,{...incomplete,time:now,points:[],oiTime:now-H})
  assert.equal(merged.oiTime,now)
  assert.deepEqual(merged.points,m.points)
})
test('已触价顺延。向下延续对应第四条路，四条之和为一',()=>{
  const d=table({price:100,up:[101,102,103],down:[{price:99,touched:true},98,97],sigma:.04,s:0})
  assert.deepEqual(nextTouch(d).map(r=>r.price),[101,98])
  assert.equal(routeNames[3],'先到下面再往下')
  assert.ok(Math.abs(d.routes[3]-d.rows[7].probability)<1e-10)
  assert.ok(Math.abs(d.routes.reduce((a,b)=>a+b)-1)<1e-10)
})

test('借贷数据比报价晚 10 秒，不能参与旧判断，也不能被较早的极值扫掉',()=>{
  const m={price:100,time:now,bars:{},points:[point(98,550,'loan')],loans:{at:now+10000}}
  advance(m,m,{low:90})
  assert.equal(m.points.length,1)
  assert.equal(mapFor(m,now).down.piles.length,0)
  m.time=now+10000
  advance(m,m)
  assert.equal(mapFor(m,m.time).down.piles[0].usd,550)
})
test('整点后第一分钟也需要高低。可以用已经实收的推送补齐',()=>{
  const m={time:now+10000,price:100,points:[]}
  const input={oiTime:now,oiReady:true,oi:[{t:now-2*H,oi:10},{t:now-H,oi:20,c:100,l:100,h:100}]}
  refreshInterest(m,input,[],m.time)
  assert.equal(m.oiReady,false)
  m.partial={t:now,l:97,h:102}
  refreshInterest(m,input,[],m.time)
  assert.equal(m.oiReady,true)
  assert.ok(m.points.every(p=>p.price<97||p.price>102))
})
test('相同的代币报价可以对应不同批借贷估值，迟到的快照只更新仓位',()=>{
  const m={price:100,time:now+M,book:{'4h':{}},points:[point(98,20,'loan')],loans:{at:now-H,valuedAt:now-M}}
  const incoming={...m,time:now,points:[point(97,200,'loan')],loans:{at:now-H,valuedAt:now}}
  const merged=baseline(m,incoming)
  assert.equal(merged.time,now+M)
  assert.deepEqual(merged.points,incoming.points)
  assert.equal(sourceTimes(incoming,now-1).loan,null)
})
