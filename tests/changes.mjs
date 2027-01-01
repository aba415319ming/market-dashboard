// node tests/changes.mjs 对比基线和当前工作区。可用 --before 或 --after 单独复核一版。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { archivedRange, aggregate } from '../jobs/markets.mjs'
import { estimateLiquidations, table } from '../site/rules.js'
import { M, H, D, jst, layers } from '../site/config.js'
import { forecast, movementText } from '../site/view.js'

const revision='e6d5a5b'
const start=Date.UTC(2026,11,1), end=Date.UTC(2026,11,31)
const warm=start-31*D, dailyStart=Date.UTC(2026,2,1)
const names=['BTC','ETH'], keys=Object.keys(layers)
const steps=[1,2,3,5,6,7], first=[3,5]
const short=t=>jst(t).slice(5)
const percent=p=>(100*p).toFixed(3)+'%'

// 只读 git 中固定版本的三个模块，避免维护第二份算法。
async function baseline(){
  const dir=await mkdtemp(join(tmpdir(),'market-compare-'))
  try{
    for(const file of ['config.js','rules.js','engine.js']){
      await writeFile(join(dir,file),execFileSync('git',['show',revision+':site/'+file]))
    }
    return await import(pathToFileURL(join(dir,'engine.js')))
  }finally{await rm(dir,{recursive:true,force:true})}
}

async function market(symbol){
  const minutes=await archivedRange(symbol,'1m',warm,end)
  const daily=await archivedRange(symbol,'1d',dailyStart,start)
  const samples=(await archivedRange(symbol,'metrics',warm,end)).filter(x=>x.t%H===0)
  for(const [data,t0,to,step] of [[minutes,warm,end,M],[daily,dailyStart,start,D],[samples,warm,end,H]]){
    assert.equal(data.length,(to-t0)/step)
    assert.ok(data.every((r,i)=>r.t===t0+i*step))
  }
  assert.ok(samples.every(x=>x.oi>0))
  const oi=samples.map(x=>({t:x.t-H,oi:x.oi}))
  const hours=aggregate(minutes.slice(0,(start-warm)/M),H,M)
  const bars={'1h':hours,'4h':aggregate(hours,4*H),'1d':daily}
  return {symbol,bars,minutes:minutes.slice((start-warm)/M),oi}
}

// 两版共用同一份逐分钟输入。收盘后才形成较长周期的 K 线，持仓按快照时刻截断。
function close(market,i,time){
  if(time%H)return
  const {bars,minutes,oi}=market
  if(i>=0){
    bars['1h'].push(aggregate(minutes.slice(i-59,i+1),H,M)[0])
    if(time%(4*H)===0)bars['4h'].push(aggregate(bars['1h'].slice(-4),4*H)[0])
    if(time%D===0)bars['1d'].push(aggregate(bars['1h'].slice(-24),D)[0])
  }
  market.points=estimateLiquidations(bars['1h'].slice(-720),oi.filter(x=>x.t+H<=time&&x.t>=time-721*H))
}

function counts(){
  return {pairs:0,comparable:0,small:0,jumps:0,swaps:0,explained:0,priceOnly:0,priceEnough:0}
}
function version(label,engine){
  const after=label==='改后'
  const tracks=names.flatMap(symbol=>keys.map(layer=>({
    symbol,layer,name:symbol+' '+layers[layer]+'层', minute:counts(),hour:counts(),notes:[],held:{}
  })))
  return {label,engine,after,tracks,states:{},changes:0,held:0,errors:0,details:[]}
}

// 六格全部核对。换价立即写新说明，在本层下次收盘前保留，再换价则更新。
function verify(v,r,d){
  const prev=r.prev
  const moves=[]
  let html
  for(const i of steps){
    const before=prev.rows[i], row=d.rows[i], changed=before.price!==row.price
    if(d.lastBar.t!==prev.lastBar.t)delete r.held[i]
    if(changed){
      v.changes++
      r.held[i]={time:d.time,from:before.price,to:row.price}
    }else if(r.held[i])v.held++
    const expected=r.held[i], actual=row.switched
    let valid=expected?actual?.time===expected.time&&actual.from===expected.from&&actual.to===expected.to:!actual
    if(v.after&&changed&&valid){
      const label=jst(d.time).slice(-5)+' 从 '+before.price.toLocaleString('en-US')+' 换成 '+row.price.toLocaleString('en-US')
      html??=forecast(v.states[r.symbol],r.layer,null,d.time)
      valid=html.split('data-open="row'+i+'"')[1]?.split('</button>')[0].includes(label)
    }
    if(v.after&&!valid&&++v.errors<=5)
      console.log('说明不符',short(d.time),r.name,i,expected,actual)
    if(changed&&first.includes(i)){
      const text=short(d.time)+(i===3?' 上':' 下')+' '+before.price+'→'+row.price
      moves.push({text,valid})
    }
  }
  return moves
}

// 两个价位都没换时，固定前一分钟的两侧目标、波动和方向，只改现价再算一次。
// 按此顺序分解概率差，可查出有多少不换档也能相差十个百分点。
function attribution(stats,a,b){
  const counter=table({price:b.price,sigma:a.sigma,s:a.s,up:a.up,down:a.down,direction:a.direction})
  const p=counter.rows[3].probability
  assert.ok(Number.isFinite(p))
  const price=p-a.rows[3].probability, other=b.rows[3].probability-p
  if(Math.abs(other)<1e-12)stats.priceOnly++
  if(Math.abs(price)>=.10)stats.priceEnough++
  const pp=x=>(100*x).toFixed(3)+' 个百分点'
  return '未换档，上 '+a.rows[3].price+' 下 '+a.rows[5].price+'，只改现价 '+pp(price)+
    (Math.abs(other)<1e-12?'':'，再更新波动和方向 '+pp(other))
}

// 价格按美分交叉相乘，恰好 0.3% 不入选。概率用未取整值，上下第一步互补，只计一对。
function compare(v,r,period,a,b,moves){
  const stats=r[period]
  stats.pairs++
  if(!first.every(i=>Number.isFinite(a.rows[i].probability)&&Number.isFinite(b.rows[i].probability)))return
  stats.comparable++
  const pa=Math.round(a.price*100),pb=Math.round(b.price*100)
  if(Math.abs(pb-pa)*1000>=3*pa)return
  stats.small++
  if(!first.some(i=>Math.abs(a.rows[i].probability-b.rows[i].probability)>=.10))return
  stats.jumps++
  if(moves.length)stats.swaps++
  if(!v.after)return
  if(moves.length&&moves.every(x=>x.valid))stats.explained++
  let note=''
  if(period==='minute'&&!moves.length){
    const recalculated=a.sigma!==b.sigma||a.s!==b.s
    const text=movementText(b)
    const correct=b.movement?.time===b.time&&b.movement.repriced===recalculated&&
      text.includes(jst(b.time).slice(-5))&&text.includes('未换档')&&text.includes(recalculated?'重算':'现价')&&
      forecast(v.states[r.symbol],r.layer,null,b.time).includes(text)
    if(correct)stats.explained++
    note=correct?'已说明 ':'说明有误 '
  }
  v.details.push([period==='minute'?'分钟':'小时',r.name,short(a.time)+'→'+short(b.time),
    '现价 '+a.price+'→'+b.price,'向上第一步 '+percent(a.rows[3].probability)+'→'+percent(b.rows[3].probability),
    moves.length?moves.map(m=>(m.valid?'已说明 ':'说明有误 ')+m.text).join('，'):note+attribution(stats,a,b)].join('　'))
}

function observe(v,m,i,time){
  const state=v.states[m.symbol]??={symbol:m.symbol,bars:m.bars,book:{},price:m.bars['1h'].at(-1).c}
  state.time=time
  if(time%H===0){
    state.points=m.points
    state.oiTime=m.oi.findLast(x=>x.t+H<=time)?.t+H
  }
  const minute=i<0?null:v.engine.triggerBar(state,m.minutes[i])
  if(minute)state.price=minute.c
  v.engine.advance(state,v.states.BTC,{high:minute?.h,low:minute?.l,minuteEnd:time,minuteClose:state.price})
  for(const r of v.tracks){
    if(r.symbol!==m.symbol)continue
    const d=v.engine.selected(state.book[r.layer])
    assert.ok(d?.ok&&d.version==='B'&&d.time===time)
    const moves=r.prev?verify(v,r,d):[]
    if(v.after&&r.prev?.movement&&d.movement?.time!==time){
      const keep=d.lastBar.t===r.prev.lastBar.t&&!moves.length
      assert.deepEqual(d.movement,keep?r.prev.movement:undefined,r.name+' 现价变化说明未按时保留或清除')
    }
    if(i>0)compare(v,r,'minute',r.prev,d,moves)
    if(r.lastHour)r.notes.push(...moves)
    if(i>=0&&time%H===0){
      if(r.lastHour)compare(v,r,'hour',r.lastHour,d,r.notes)
      r.lastHour=d
      r.notes=[]
    }
    r.prev=d
  }
}

function report(v){
  console.log('\n'+v.label+'　六档换价 '+v.changes+' 次'+(v.after?'，保留说明 '+v.held+' 格次，换价、保留、到期不符 '+v.errors+' 格次':''))
  for(const period of ['minute','hour']){
    const sums=counts()
    console.log(period==='minute'?'相邻分钟收盘':'相邻整点收盘')
    console.log('币种层级 / 总对数 / 概率可比 / 现价变动<0.3% / 概率变动≥10个百分点 / 其中发生换档 / 未换档 / '+
      (period==='minute'?'已核实换档或未换档说明':'已核实区间换档说明'))
    function line(name,s){
      console.log([name,s.pairs,s.comparable,s.small,s.jumps,s.swaps,s.jumps-s.swaps,v.after?s.explained:'—'].join(' / '))
    }
    for(const r of v.tracks){
      const s=r[period]
      assert.equal(s.pairs,(end-start)/(period==='minute'?M:H)-1)
      line(r.name,s)
      for(const k of Object.keys(sums))sums[k]+=s[k]
    }
    line('合计',sums)
    if(v.after)console.log('未换档 '+(sums.jumps-sums.swaps)+' 次中，'+sums.priceOnly+' 次只改现价就能复现终值，'+
      sums.priceEnough+' 次只改现价即相差至少 10 个百分点。')
  }
  if(v.after&&v.details.length)console.log('\n改后逐次核对，时刻为日本时间\n'+v.details.join('\n'))
  assert.equal(v.errors,0,'换档说明缺失、内容不符或未按时清除')
  if(v.after)for(const r of v.tracks)assert.equal(r.minute.explained,r.minute.jumps,r.name+' 分钟跳动说明有误')
}

const versions=[]
if(!process.argv.includes('--after'))versions.push(version('改前',await baseline()))
if(!process.argv.includes('--before'))versions.push(version('改后',await import('../site/engine.js')))
assert.ok(versions.length)
console.log('基线 '+revision+'，币安 USDT 永续 2026-12-01 至 12-30 完整 UTC 日。每币 43,200 个收盘分钟。')
console.log('月初以前只预热。只用截至当分钟的归档价格与整点持仓，不补历史链上仓位或多空人数，中层用乙。')
console.log('同币同层两端第一步均有概率才比较。上下互补只计一次。小时对照核验区间内每次换档，含已到期的说明。')
const markets=await Promise.all(names.map(market))
for(let i=-1;i<(end-start)/M;i++){
  const time=start+(i+1)*M
  for(const m of markets){
    close(m,i,time)
    for(const v of versions)observe(v,m,i,time)
  }
}
for(const v of versions)report(v)
