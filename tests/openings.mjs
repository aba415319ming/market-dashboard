// 使用允许区间的完整 BTC 分钟归档。只在本机临时服务器替换时钟和网络，网页走实际快照入口。
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {browser,serve} from './chrome.mjs'
import {compute} from '../jobs/compute.mjs'
import {archivedRange,aggregate} from '../jobs/markets.mjs'
import {history,selected} from '../site/engine.js'
import {H,M,D,jst,layers} from '../site/config.js'
const from=Date.UTC(2026,2,1),until=Date.UTC(2026,11,30)
const minutes=await archivedRange('BTC','1m',from,until)
assert.equal(minutes.length,(until-from)/M)
assert.ok(minutes.every((b,i)=>b.t===from+i*M))
const hours=aggregate(minutes,H,M)
const series={'1h':hours,'4h':aggregate(hours,4*H),'1d':aggregate(hours,D)}
let seed=20261231
function random(n){
  seed=(Math.imul(1664525,seed)+1013904223)>>>0
  return Math.floor(seed*n/2**32)
}
const indices=new Set()
while(indices.size<200)indices.add(8*1440+random(minutes.length-8*1440))
function sample(a,b,previous){
  const time=minutes[b].t+(previous?157:0),bars=history(series,time)
  for(const [k,v] of Object.entries(bars))bars[k]=v.slice(k==='1d'?-365:-200)
  bars['1m']=minutes.slice(a,b)
  const market={symbol:'BTC',price:minutes[b].o,time,bars,source:'币安永续',oi:[],warnings:[]}
  return compute({markets:{BTC:market},chain:{},generated:time+1,previous:previous?.snapshot,state:previous?.next,fingerprint:'historical'})
}
// 在实际 app.js 的模块作用域装入独立初始状态，成交在补线尚未结束时进入队列。
const app=(await readFile('site/app.js','utf8')).replace(/\nstart\(\)\s*$/,'\n')+`
window.runCase=async(input)=>{
  const {prior,bars,minutes,time,price}=input
  const test=async rows=>{
    const empty=()=>({generated:0,coins:{BTC:blank('BTC'),ETH:blank('ETH')}})
    snapshot=empty()
    Date.now=()=>time
    delete closed.BTC
    delete spikes.BTC
    // 当前分钟只提供第一笔，不得使用这一分钟未来的最高或最低。
    window.input={bars,minutes:[...rows,{t:time-time%M,o:price,h:price,l:price,c:price,source:'币安合约'}]}
    window.firstMarketData=Promise.resolve({ok:true,json:async()=>({...prior,coins:{...prior.coins,ETH:blank('ETH')}})})
    const pending=synchronize(true)
    receive({s:'BTC',time,price,source:'币安永续'})
    await pending
    const market=snapshot.coins.BTC
    return Object.fromEntries(Object.keys(layers).map(key=>{
      const d=selected(market.book[key])
      return [key,d?.ok?[d.direction,d.invalid,d.phase,d.rows.map(r=>[r.price,r.near,r.end,r.probability,r.neutral])]:null]
    }))
  }
  const normal=await test(minutes)
  const late=await test([...minutes].reverse())
  const twice=await test([...minutes,...minutes])
  return [normal,late,twice]
}`
const feed=`
export const candles=async(s,k)=>s==='BTC'?input.bars[k]:[]
export const minuteHistory=async()=>input.minutes
export function stream(){}
export function leverage(){}
export function usdt(){}`
const server=await serve('site',{'/app.js':app,'/feed.js':feed,'/interest.js':'export const loadInterest=async()=>null,loadDepth=async()=>null;','/latest.json':'{}'})
let pass=0,invalid=0,changed=0
const counts={'1d':0,'4h':0,'1h':0}
try{
  await browser(async({call,evaluate,until:ready,errors})=>{
    await call('Page.navigate',{url:server.url})
    await ready('typeof window.runCase==="function"')
    for(const b of [...indices].sort((a,b)=>a-b)){
      const a=b-1-random(90),base=sample(a-1,a,sample(a-1,a-1)),run=sample(a,b,base)
      const current=run.snapshot.coins.BTC
      const input={prior:base.snapshot,minutes:minutes.slice(a,b),bars:current.bars,price:current.price,time:current.time}
      const result=await evaluate('runCase('+JSON.stringify(input)+')')
      const expected={}
      for(const k of Object.keys(layers)){
        const d=selected(current.book[k])
        expected[k]=d?.ok?[d.direction,d.invalid,d.phase,d.rows.map(r=>[r.price,r.near??null,r.end??null,r.probability,r.neutral])]:null
        if(d?.ok)counts[k]++
      }
      assert.ok(expected['1h'])
      const label=jst(current.time)
      for(const r of result)assert.deepEqual(r,expected,label)
      const events=run.ledger.filter(r=>['invalid','close','break'].includes(r.event))
      invalid+=events.filter(r=>r.event==='invalid').length
      changed+=events.length
      console.log(++pass,label,'补',b-a,'分钟，顺序、晚到、重复均与任务一致')
    }
    assert.deepEqual(errors,[])
  })
}finally{server.stop()}
console.log('BTC 2026 年 3 至 12 月，固定种子 20261231，'+pass+'/200。方向、涨跌段、九行价位、两种概率和作废价逐值一致。各层可判次数',counts,'重定',changed,'其中作废',invalid)
