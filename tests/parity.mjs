// node tests/parity.mjs [2027 年 1 月 1 至 2 日的快照目录]。需能 git show 3f9593b。
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {H,ALGORITHM_VERSION} from '../site/config.js'
import {update} from '../site/engine.js'
import {prepareQuestion} from '../site/rules.js'

async function baseline(){
  const root=mkdtempSync(join(tmpdir(),'market-parity-'))
  try{
    for(const f of ['config.js','rules.js','engine.js']){
      writeFileSync(join(root,f),execFileSync('git',['show','3f9593b:site/'+f]))
    }
    return (await import(pathToFileURL(join(root,'engine.js')))).update
  }finally{rmSync(root,{recursive:true,force:true})}
}
const old=await baseline()
const stats=()=>({inputs:0,variants:0,up:0,down:0,neutral:0})
function run(fn,m,btc,book){
  const input=structuredClone({...m,book})
  const selected=fn(input,btc,'4h')
  const {a,b}=input.book['4h']
  return {a,b,selected}
}

function compare(stats,m,btc,book={}){
  const before=run(old,m,btc,book),after=run(update,m,btc,book)
  const label=m.symbol+' '+new Date(m.time).toISOString()
  const signal=d=>d&&[d.version,d.direction,d.probability,d.s,d.sigma]
  assert.ok(before.selected?.ok,label)
  assert.deepEqual(signal(after.selected),signal(before.selected),label+' 选中结果')
  for(const key of ['a','b']){
    assert.deepEqual(signal(after[key]),signal(before[key]),label+' '+key)
    if(before[key]?.ok)stats.variants++
  }
  stats.inputs++
  const d=before.selected
  stats[d.direction>0?'up':d.direction<0?'down':'neutral']++
  for(const h of [4,24]){
    const q=prepareQuestion(after.selected,m.price,m.time,h,ALGORITHM_VERSION)
    assert.ok(q,label)
    if(d.direction)assert.deepEqual([q.direction,q.probability],[d.direction,d.probability],label+' '+h+'小时')
    else assert.ok(q.neutral&&q.probability===.5,label)
  }
}

const dir=process.argv[2]
if(dir){
  const files=readdirSync(dir).filter(f=>/^2027-01-0[12]T\d{4}\.json$/.test(f)).sort()
  assert.ok(files.length,'没有指定日期的快照')
  const initial=stats(),continued=stats()
  let previous
  for(const file of files){
    const snapshot=JSON.parse(readFileSync(join(dir,file),'utf8'))
    for(const m of Object.values(snapshot.coins)){
      compare(initial,m,snapshot.coins.BTC)
      // 两边拿同一个已发布的旧判断作前态，不能用各自上一次迭代的不同定价。
      const book=previous?.coins[m.symbol].book
      if(book)compare(continued,m,snapshot.coins.BTC,book)
    }
    previous=snapshot
  }
  console.log(JSON.stringify({snapshots:files.length,initial,continued}))
}

const synthetic=stats(),time=Date.UTC(2027,0,2)
function market(symbol,slope,r){
  const bars=Array.from({length:181},(_,i)=>{
    const c=(symbol==='BTC'?50000:1600)*(1+slope*i+(i%2)*.006)
    return {t:time-(181-i)*4*H,o:c,h:c*1.001,l:c*.999,c,v:500000}
  })
  return {symbol,time,r,ratioTime:time-H,price:bars.at(-1).c,bars:{'4h':bars},points:[]}
}
for(const slope of [-.001,-.0001,0,.0001,.001]){
  for(const r of [null,0,.25,.5,.75,1]){
    const btc=market('BTC',slope,r)
    for(const m of [btc,market('ETH',slope,r)])compare(synthetic,m,btc)
  }
}
assert.ok(synthetic.up&&synthetic.down&&synthetic.neutral)
console.log(JSON.stringify({synthetic}))
