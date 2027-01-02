import {mkdir,writeFile,cp} from 'node:fs/promises'
import {resolve} from 'node:path'
import {ruleFingerprint} from './fingerprint.mjs'
import {collectMarkets,refreshMarkets} from './markets.mjs'
import {collectBackground} from './background.mjs'
import {loadDepth} from './interest.mjs'
import {collectRisk} from './risk.mjs'
import {questionFrom,trackQuestions} from './questions.mjs'
import {collectChain} from './chain.mjs'
import {compute} from './compute.mjs'
import {timetable} from '../site/refresh.js'
import {markdown} from './report.mjs'
import {coins,H,M} from '../site/config.js'
import {selected,batchTime} from '../site/engine.js'
import {table,kinds} from '../site/rules.js'
import assert from 'node:assert/strict'

const output=resolve(process.env.OUTPUT||'../market-out')
const fingerprint=await ruleFingerprint()
const base=process.env.BASE_URL
async function existing(file){
  if(!base)throw Error('缺少发布地址，禁止重新初始化')
  for(let i=0;i<3;i++){
    try{
      const r=await fetch(new URL(file+'?t='+Date.now(),base),{signal:AbortSignal.timeout(20000),cache:'no-store'})
      if(!r.ok)throw Object.assign(Error('HTTP '+r.status),{status:r.status})
      return await r.json()
    }catch(e){if(e.status===404||i===2)throw Error(file+' 旧快照读取失败，保留现有版本。'+e.message)}
  }
}
const [previous,state]=await Promise.all([existing('latest.json'),existing('state.json')])
const now=Date.now()
assert.ok(previous.generated>0&&previous.generated===state.generated&&state.chain?.state?.index&&
  (state.algorithmVersion??1)===(previous.algorithmVersion??1)&&
  Object.keys(coins).every(s=>previous.coins?.[s]?.book&&state.checkpoints?.[s]?.cursor&&state.checkpoints[s].book&&Array.isArray(state.saved?.[s])),
  '旧快照或进度缺失，禁止重新初始化')
if(process.env.HOURLY==='true' && Math.floor(previous.generated/H)===Math.floor(now/H) &&
  Object.values(previous.coins).every(m=>m.bars['1h']?.at(-1)?.t+H>=Math.floor(now/H)*H)){
  console.log('本小时收盘已发布，跳过重复时钟。')
  process.exit(0)
}
function getChain(input){
  const prices=Object.fromEntries(Object.keys(coins).map(s=>[s,input[s]?.price]))
  return collectChain({now,prices,previous:state.chain})
}
const cursors=Object.values(state.checkpoints??{}).map(x=>x?.cursor).filter(Number.isFinite)
const from=Math.min(...cursors,now-2*H,questionFrom(state,now))
const [markets,background,risk]=await Promise.all([collectMarkets({now,previous:previous.coins,from}),collectBackground(now),collectRisk(now,previous.risk)])
for(const [s,m] of Object.entries(markets))m.extras.background=background[s]
const chain=await getChain(markets)
const needRefresh=Object.entries(markets).some(([s,m])=>!m.time||Date.now()-m.time>=M||
  Math.floor(Date.now()/H)!==Math.floor(m.time/H)||[chain[s]?.whales,chain[s]?.loans].some(r=>batchTime(r)>m.time))
if(needRefresh)await Promise.all([refreshMarkets(markets),...Object.values(markets).map(async m=>{
  m.depths={...m.depths,...await loadDepth(m.symbol)}
})])
const generated=Date.now()
const size=Number(process.env.SIZE_KIB)||null
const {snapshot,ledger,next}=compute({markets,chain,previous,state,generated,fingerprint,size,revision:process.env.GITHUB_SHA})
snapshot.risk=risk
trackQuestions({snapshot,previous,state,markets,next,ledger})
next.generated=generated
for(const [s,m] of Object.entries(snapshot.coins)){
  const report={source:m.source,priceAt:new Date(m.time),bars:Object.values(m.bars).map(x=>x.length),rank:m.ratioSource,
    interests:m.interests,estimates:m.points.length,whales:m.whales?.checked,loans:m.loans?.checked,flows:m.flows?.count,warnings:m.warnings}
  console.log(s,report)
  for(const r of Object.values(m.book)){
    const d=selected(r)
    if(!d?.ok)continue
    assert.deepEqual(table(d).rows,d.rows)
    for(const level of [...d.up,...d.down]){
      const row=d.rows.find(r=>r.step>0&&r.step<4&&r.price===level.price)
      assert.equal(row.pickedAt,level.pickedAt)
      assert.ok(row.pickedAt<=d.time)
      if(!level.kind)continue
      const cell=level.cells[level.chosen]
      for(const kind of kinds){
        assert.equal(row.amounts[kind],level.sources[kind]?cell[kind]:null)
        if(level.sources[kind])assert.ok(level.sources[kind]<=row.pickedAt)
      }
      const center=Math.exp(level.mark/cell[level.kind])
      assert.equal(Math.round(center/coins[s])*coins[s],row.price)
    }
    assert.ok(d.rows.every(r=>r.price>0&&Number.isFinite(r.price)))
  }
}
if(!Object.values(snapshot.coins).some(m=>m.time>generated-5*M))throw Error('两币均无新成交，保留旧快照')
for(const payload of [snapshot,next,ledger]){
  if(/0x[0-9a-f]{40}/i.test(JSON.stringify(payload)))throw Error('公开输出含未汇总标识，停止发布')
}
const md=markdown(snapshot)
await mkdir(output,{recursive:true})
await cp('site',output+'/site',{recursive:true})
for(const [name,value] of Object.entries({'sources.json':JSON.stringify(timetable(snapshot)),'latest.md':md,'latest.json':JSON.stringify(snapshot),'state.json':JSON.stringify(next)}))
  await writeFile(output+'/site/'+name,value)
await writeFile(output+'/rows',ledger.map(x=>JSON.stringify(x)).join('\n')+'\n')
console.log('快照核对通过，记录 '+ledger.length+' 行')
