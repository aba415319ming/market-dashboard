import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {promisify} from 'node:util'
import {mkdtemp,rm,readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {advance,baseline,firstTouchNote,reasons,replayMinutes,selected} from '../site/engine.js'
import {forecast,quote} from '../site/view.js'
import {M,span,layers} from '../site/config.js'

test('历史状态一次 404 就中止，不能留下待写入或发布的新文件',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dashboard-read-'))
  let count=0
  const server=createServer((req,res)=>{
    if(req.url.startsWith('/state.json')&&++count===1)res.statusCode=404
    res.end('{}')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{server.close();await rm(dir,{recursive:true,force:true})})
  const env={...process.env,OUTPUT:dir,BASE_URL:'http://127.0.0.1:'+server.address().port}
  await assert.rejects(promisify(execFile)(process.execPath,['jobs/update.mjs'],{env}),/state.json 旧快照读取失败.*404/)
  assert.equal(count,1)
  assert.deepEqual(await readdir(dir),[])
})

const start=Date.UTC(2031,0,1,3)
function base(){
  const bars={}
  for(const k of Object.keys(layers)){
    const step=span[k],end=Math.floor(start/step)*step
    bars[k]=Array.from({length:210},(_,i)=>{
      const c=50000+(i%2?0:500)
      return {t:end+(i-210)*step,o:c,c,l:c,h:c,source:'币安归档'}
    })
  }
  const m={symbol:'BTC',time:start,price:50000,bars,book:{},points:[],source:'币安永续',r:.2,ratioTime:start}
  advance(m,m)
  return m
}
test('顺序、晚到和重复的三根线，各只触发一次中层作废。晚到的快照不能把它恢复',()=>{
  const old=base(),d=selected(old.book['4h'])
  const lines=[0,1,2].map(i=>({t:start+i*M,c:50000,h:50000,l:50000,source:'币安合约'}))
  lines[1][d.direction>0?'l':'h']=d.invalid
  const variants=[lines,[lines[2],lines[0],lines[1]],[...lines,...lines]]
  const results=variants.map(minutes=>{
    const invalid=[]
    const view=replayMinutes({base:old,start,end:start+3*M,bars:old.bars,minutes,web:true,record:(m,k)=>{
      if(k==='4h'&&selected(m.book[k]).event==='invalid')invalid.push(m.time)
    }})
    assert.deepEqual(invalid,[start+2*M])
    const merged=baseline(view,old)
    assert.deepEqual(merged.book,view.book)
    assert.equal(merged.time,view.time)
    return merged.book
  })
  assert.deepEqual(results[0],results[1])
  assert.deepEqual(results[0],results[2])
})
test('单层坏线仍有三个切换按钮。无成绩与无当前成交分开提示',()=>{
  const m=base()
  m.bars['4h']=[]
  const bad=forecast(m,'4h',null,start)
  assert.equal((bad.match(/data-layer=/g)||[]).length,3)
  assert.match(bad,/数据不够/)
  const ok=forecast(m,'1h',null,start)
  assert.equal((ok.match(/class="grid level/g)||[]).length,6)
  assert.match(ok,/只看远近/)
  assert.match(ok,/不判方向/)
  assert.doesNotMatch(ok,/已确认/)
  const prev=structuredClone(m.book)
  m.stale=true
  advance(m,m,{high:99999,low:1})
  assert.deepEqual(m.book,prev)
  assert.match(quote(m,start+M),/上次.*币安/)
  assert.match(forecast(m,'1h',null,start+5*M),/数据不够，不下结论/)
})
test('相反一档先到的提示双向可用。只有参与计算的因素才能成为理由',()=>{
  const m=base(),d=selected(m.book['4h'])
  for(const direction of [1,-1]){
    d.direction=direction
    const row=d.rows[direction>0?5:3]
    row.probability=.51
    const label=direction>0?'下面':'上面'
    assert.equal(firstTouchNote(d),label+'更近，先碰'+label+'的可能大')
    assert.ok(forecast(m,'4h',null,start).includes(firstTouchNote(d)))
    row.probability=.5
    assert.equal(firstTouchNote(d),'')
  }
  const a=reasons({...d,m:1,r:.9}),b=reasons({...d,version:'B',m:1,r:.9})
  assert.equal(a.good.length+a.bad.length,2)
  assert.equal(b.good.length+b.bad.length,1)
  assert.match(JSON.stringify(b),/涨跌势头/)
})
