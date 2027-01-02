import test from 'node:test'
import assert from 'node:assert/strict'
import {forecast,quote} from '../site/view.js'
import {advance} from '../site/engine.js'
import {H,M,span,layers} from '../site/config.js'
import {cascades} from '../site/rules.js'
const now=Date.UTC(2027,0,2,3,7)
function sample(){
  const m={symbol:'BTC',time:now,snapshotAt:now,price:47194.8,bars:{},book:{},points:[],source:'币安永续',
    oiTime:now-9*H,loans:{at:now},whales:{at:now},ratioTime:now,r:.45,issue:{id:'BTC-010212',time:now}}
  for(const k of Object.keys(layers)){
    const end=Math.floor(now/span[k])*span[k]
    m.bars[k]=Array.from({length:202},(_,i)=>{
      const c=47000+(i%2?510:0)
      return {t:end+(i-202)*span[k],c,h:c,l:c,o:c,source:'币安归档'}
    })
  }
  advance(m,m)
  return m
}
const clean=h=>h.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ')
const point=(price,usd,kind)=>({price,side:1,kind,usd})
const sources={estimate:now,loan:now,whale:now}
const depth={source:'币安永续',time:now,mid:100,low:98,high:103,tick:.1,asks:[[100.1,2],[100.4,5],[100.7,40],[100.9,51],[101,54],[102,98],[103,150]],bids:[]}
test('七美元的借贷即使比挂单大也不能上第一屏',()=>{
  const map=cascades(100,[point(100.1,7,'loan'),point(100.4,1200000,'whale'),point(102,3000000,'whale')],sources,{...depth,source:'Hyperliquid 永续'})
  assert.equal(map.up.first?.price,100.4)
})
test('不同所金额不能提前使用，刚好到下一堆也不计入',()=>{
  const map=cascades(100,[point(100.1,10,'estimate'),point(100.4,4,'estimate'),point(100.7,2000000,'loan'),
    point(100.9,4000000,'loan'),point(100.7,500000,'whale'),point(102,2000000,'estimate')],sources,depth)
  const pile=map.up.piles.find(p=>p.kind==='estimate')
  assert.equal(pile.usd,14)
  assert.equal(pile.enough,false)
})
test('跌破日线起点明确写明，方向在独立验证前不显示胜算',()=>{
  const m=sample()
  m.book['1d'].b.phase={side:1,origin:48208.86,extreme:51740,turn:45535.46,start:now-H}
  const html=clean(forecast(m,'1d',null,now))
  assert.match(html,/已破起点|起点.*已破/)
  assert.match(html,/48,209/)
  assert.match(html,/没有可靠优势/)
  assert.doesNotMatch(html,/反弹还没走完|先到上面|先到下面|估停|估计停在|偏[上下]/)
})
test('第一行同时标明过期持仓和停算，其他场所仍可用',()=>{
  const m=sample()
  m.interests={binance:{time:now-9*H,ready:false},okx:{time:now-7*M,ready:true},gate:{time:now-7*M,ready:true}}
  assert.match(clean(quote(m,now,false)),/币安.*停算|停算.*币安/)
})
test('起价在两档之间，计入还没吃完的一档，不借用后面才爆的仓位',()=>{
  const book={...depth,asks:[[100.1,10],[100.4,500010],[100.7,600010],[101,600010],[102,600010]]}
  const map=cascades(100,[point(100.2,110000,'estimate'),point(100.6,900000,'estimate'),point(101.1,300000,'estimate')],sources,book)
  assert.equal(map.up.piles[0].cost,600000)
  assert.equal(map.up.piles[0].reachable,110000)
  assert.equal(map.up.first,null)
})
