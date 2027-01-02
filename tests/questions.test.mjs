import test from 'node:test'
import assert from 'node:assert/strict'
import {H,M,ALGORITHM_VERSION} from '../site/config.js'
import {selected} from '../site/engine.js'
import {recordSummary,recordLines} from '../site/records.js'
import {questionFrom,trackQuestions} from '../jobs/questions.mjs'

const t = Date.UTC(2027, 0, 2, 5, 7)
const restored = x => JSON.parse(JSON.stringify(x))
function run({prior,at=t,v=5,symbol='BTC',price=50000,dir=1,probability=.55,alerts=[],minutes=[],stale=false}={}) {
  const d={symbol,ok:true,time:at,at,price,layer:'4h',sigma:.02,direction:dir,s:.2*dir,probability,version:'B'}
  const book={'4h':{b:d}}
  const m={symbol,time:at,price,book,stale,source:'币安推送',
    bars:{'4h':[{t:Math.floor(at/(4*H))*4*H-4*H}]}}
  const snapshot={algorithmVersion:v,generated:at,coins:{[symbol]:m},risk:{alerts}}
  const markets={[symbol]:{...m,bars:{...m.bars,'1m':minutes}}}
  const previous=prior?.snapshot??{},state=prior?.next??{},next={},ledger=[]
  const before=JSON.stringify({state,previous})
  trackQuestions({snapshot,previous,state,markets,next,ledger})
  assert.equal(JSON.stringify({state,previous}),before,'不能回写旧快照')
  return restored({snapshot,next,ledger,q:m.questions})
}
function bars(n,changes={},archive=false,start=t) {
  return Array.from({length:n},(_,i)=>({t:start+i*M,h:50000,l:50000,c:50000,
    source:archive?'币安归档':'币安合约',...changes[i]}))
}

test('换版后原来的两道题继续判，实时暂记一次，归档逐题纠正不重计',()=>{
  const seed=run()
  const live=run({prior:seed,at:t+H,v:6,dir:-1,minutes:bars(60,{5:{h:52000}})})
  const old=live.q.versions[5]
  for(const h of [4,24]){
    assert.equal(old[h].right,1)
    assert.equal(old[h].pending,0)
    assert.equal(old[h].provisional,1)
    assert.equal(live.q.versions[6][h].pending,1)
  }
  const ids=seed.q.current.map(x=>x.id)
  assert.equal(live.ledger.filter(l=>l.event==='answer'&&ids.includes(l.id)&&l.status==='暂'&&l.algorithmVersion===5).length,2)
  const verified=run({prior:live,at:t+2*H,v:6,minutes:bars(120,{5:{l:48000}},true)})
  for(const h of [4,24]){
    const final=verified.q.versions[5][h]
    assert.equal(final.right,0)
    assert.equal(final.wrong,1)
    assert.equal(final.provisional,0)
  }
  const again=run({prior:verified,at:t+2*H+M,v:6,minutes:bars(121,{5:{h:52000}},true)})
  assert.deepEqual(again.q.versions[5],verified.q.versions[5])
  assert.equal(again.ledger.length,0)
})

test('每小时只发一对等距离题，重发不能改起价、目标、期限和中层原判断',()=>{
  const seed=run({dir:-1,probability:.5148})
  const same=run({prior:seed,at:t+M,dir:1,price:50005,minutes:bars(1)})
  assert.equal(seed.ledger.filter(r=>r.event==='question').length,2)
  assert.deepEqual(same.q.current,seed.q.current)
  assert.equal(same.ledger.length,0)
  const original=selected(seed.snapshot.coins.BTC.book['4h'])
  assert.deepEqual(seed.q.current.map(q=>q.hours),[4,24])
  for(const q of seed.q.current){
    assert.equal(q.direction,original.direction)
    assert.equal(q.probability,original.probability)
    assert.equal(q.expires-q.start,q.hours*H)
    assert.equal(q.up-q.price,q.price-q.down)
    assert.ok(q.up>q.down&&q.down>0)
  }
  const skipped=run({prior:same,at:t+4*H,minutes:bars(240)})
  assert.equal(skipped.ledger.filter(l=>l.event==='question').length,2)
  assert.equal(skipped.q.versions[5][4].miss,1)
  assert.equal(skipped.q.versions[5][24].pending,2)
  assert.equal(questionFrom(skipped.next,t+5*H),t)
})

test('中性时无方向信号，五成轮流选边；报价坏了不补造判断',()=>{
  const seed=run({dir:0,probability:null})
  const next=run({prior:seed,at:t+H,dir:0,probability:null,minutes:bars(60)})
  assert.equal(seed.q.current[0].probability,.5)
  assert.equal(seed.q.current[0].neutral,true)
  assert.equal(seed.q.current[0].direction,-next.q.current[0].direction)
  assert.equal(run({at:t+2*H,stale:true}).q.current.length,0)
})

test('不看发题前的极值，有缺口不算未到，同分钟两边均碰到不猜，已知开盘顺序可判',()=>{
  const seed=run({at:t+30000})
  const live=run({prior:seed,at:t+H,minutes:bars(60,{0:{h:53000},2:{h:52000,l:48000}})})
  assert.equal(live.q.versions[5][4].ambiguous,1)
  assert.equal(live.q.versions[5][4].right,0)
  const done=run({prior:live,at:t+2*H,minutes:bars(120,{0:{h:53000},2:{o:48000,h:52000,l:48000}},true)})
  assert.equal(done.q.versions[5][4].wrong,1)
  const gap=run({prior:seed,at:t+5*H,minutes:bars(300,{},true).filter((_,i)=>i!==10)})
  assert.equal(gap.q.versions[5][4].miss,0)
  assert.equal(gap.q.versions[5][4].pending,2)
})

test('不把截止后的触价计到旧题，24 小时未到单列；题号分币种，历史不复用未来价格',()=>{
  const seed=run({v:ALGORITHM_VERSION})
  const eth=run({v:ALGORITHM_VERSION,symbol:'ETH',price:1601.05})
  assert.notEqual(seed.q.current[0].id,eth.q.current[0].id)
  const done=run({v:ALGORITHM_VERSION,prior:seed,at:t+25*H,minutes:bars(1500,{1440:{h:54000}},true)})
  assert.equal(done.q.versions[ALGORITHM_VERSION][24].miss,1)
  assert.equal(done.q.versions[ALGORITHM_VERSION][24].right,0)
  assert.match(recordSummary(done.snapshot.coins.BTC),/未到/)
  assert.match(recordLines(done.snapshot.coins.BTC).join(' '),new RegExp('第 '+ALGORITHM_VERSION+' 版'))
})

test('换算分钟不判题，亲见币安实时成交先暂记，旧版提醒跨版继续核准',()=>{
  const alert={id:'oil-12',kind:'oil',time:t}
  const first=run({alerts:[alert]})
  const converted=bars(60,{3:{l:48000}}).map(b=>({...b,source:'OKX 换算'}))
  const live=run({prior:first,at:t+H,v:6,minutes:converted,price:52000})
  assert.equal(live.q.versions[5][24].right,1)
  assert.equal(live.q.versions[5][24].provisional,1)
  assert.equal(live.ledger.filter(e=>e.event==='reaction').length,0)
  const final=run({prior:live,at:t+25*H,v:6,minutes:bars(1500,{0:{l:48000}},true)})
  assert.equal(final.q.versions[5][24].wrong,1)
  assert.equal(final.q.versions[5][24].right,0)
  assert.deepEqual(final.ledger.filter(e=>e.event==='reaction').map(e=>e.algorithmVersion),[5,5,5])
})

test('第 4 版未完成的旧题保留原价位与方向，无有效题目则不补造',()=>{
  const pending={t:t-M,price:50000,up:51500,down:48500,probabilityUp:.45,direction:-1}
  const old={book:{'4h':{score:{selected:{pending}}}}}
  const prior={snapshot:{algorithmVersion:4,coins:{BTC:old}},next:{checkpoints:{BTC:old}}}
  assert.equal(questionFrom(prior.next,t+H),t)
  const jump=run({prior,at:t+H,minutes:bars(60,{2:{l:48490}},true)})
  assert.equal(jump.q.versions[4][0].right,1)
  const answer=jump.ledger.find(e=>e.algorithmVersion===4)
  assert.equal(answer.up,pending.up)
  assert.equal(answer.down,pending.down)
  assert.equal(answer.direction,pending.direction)
  assert.equal(answer.probability,.55)
  assert.equal(answer.expires,null)
  assert.equal(jump.q.current.length,2)
  assert.equal(run({prior:{snapshot:{algorithmVersion:4}}}).q.versions[4],undefined)
  assert.throws(()=>run({prior:{snapshot:jump.snapshot}}),/进度缺失/)
})

test('实时成交先触及，稍后完整分钟归档核实。提醒发出后分时限记涨跌，重复提醒只记一组',()=>{
  const alert={kind:'breakout',id:'joint-down',time:t-30000,title:'同步向下破位'}
  const seed=run({alerts:[alert]})
  const live=run({prior:seed,at:t+5000,price:52000,alerts:[alert]})
  assert.equal(live.q.versions[5][24].right,1)
  const done=run({prior:live,at:t+25*H,minutes:bars(1500,{0:{h:52000},59:{h:51000,c:51000},239:{l:49000,c:49000}},true)})
  const events=[...seed.ledger,...live.ledger,...done.ledger]
  assert.equal(events.filter(e=>e.event==='alert').length,1)
  const changes=events.filter(e=>e.event==='reaction'&&e.status==='已确认')
  assert.deepEqual(changes.map(e=>e.hours),[1,4,24])
  assert.deepEqual(changes.map(e=>+e.change.toFixed(4)),[.02,-.02,0])
  assert.ok(changes.every(e=>e.start===t))
})
