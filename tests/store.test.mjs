import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir,devNull} from 'node:os'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {H,D,layers,span,coins} from '../site/config.js'

const store=fileURLToPath(new URL('../jobs/store.mjs',import.meta.url))
const rollover=fileURLToPath(new URL('./rollover.mjs',import.meta.url))
const day='2026-12-31.jsonl',file='2026/'+day
const midnight=Date.UTC(2027,0,1)
const line=row=>JSON.stringify(row)+'\n'

// Tests can only contact a disposable file:// remote. Never inherit the checkout's
// index, remote credentials, hook settings, or local author identity.
function sandbox(t,files){
  const root=mkdtempSync(join(tmpdir(),'market-store-test-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const remote=join(root,'remote.git'),work=join(root,'work'),output=join(root,'out')
  const env={PATH:process.env.PATH,HOME:root,GIT_CONFIG_GLOBAL:devNull,GIT_CONFIG_NOSYSTEM:'1',
    GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0',OUTPUT:output}
  const run=(cwd,cmd,args,input)=>execFileSync(cmd,args,{cwd,env,input,stdio:'pipe'})
  const git=(cwd,...args)=>run(cwd,'git',args).toString().trim()
  git(root,'init','--bare',remote)
  git(root,'init','-b','log',work)
  git(work,'remote','add','origin',remote)
  for(const [file,contents] of Object.entries(files)){
    mkdirSync(dirname(join(work,file)),{recursive:true})
    writeFileSync(join(work,file),contents)
  }
  git(work,'add','.')
  git(work,'-c','user.name=test','-c','user.email=test@example.invalid','commit','-m','initial')
  git(work,'push','origin','log')
  mkdirSync(join(output,'site'),{recursive:true})
  writeFileSync(join(output,'site/latest.md'),'快照\n')
  return {
    output,
    remote:(...args)=>git(remote,...args),
    read:file=>run(remote,'git',['show','log:'+file]),
    publish:rows=>{
      writeFileSync(join(output,'rows'),rows.map(line).join(''))
      return run(work,process.execPath,[store]).toString()
    },
    example:(index=1)=>run(join(output,'log'),process.execPath,['--input-type=commonjs'],
      readFileSync(join(output,'README.md'),'utf8').split('```js\n')[index].split('```')[0]).toString(),
    coverage:()=>run(work,process.execPath,[rollover,join(output,'log')]).toString()
  }
}

test('单独迁移提交复用旧 blob，再分 UTC 年份追加。重跑按五项去重，暂与已确认各留一行',t=>{
  const old={symbol:'BTC',layer:'4h',t:midnight-H,event:'close'}
  const original=Buffer.from(JSON.stringify(old)+'\r\n')
  const db=sandbox(t,{[day]:original})
  const before=db.remote('rev-parse','log:'+day)
  const make=(n,hit)=>({...old,t:midnight+n*H,status:'已确认',algorithmVersion:3,result:{t:n*H,end:n*H+1,hit}})
  const first=make(1,1)
  const rows=[{...old,status:'已确认'}, {...old,status:'暂'}, first, {...first,price:999},
    make(2,null),make(3,0),make(4,1),{...first,layer:'1h'},{...first,symbol:'ETH'},{...first,event:'tick',result:null}]
  assert.match(db.publish(rows),/原样迁移 1 个日文件/)
  assert.equal(db.remote('rev-parse','log^:'+file),before)
  assert.equal(db.remote('ls-tree','--name-only','log^'),'2026')
  assert.equal(db.remote('rev-list','--count','log'),'3')
  assert.equal(db.remote('rev-list','--count','data'),'1')
  assert.equal(db.remote('ls-tree','--name-only','data'),'latest.md')
  assert.deepEqual(db.read(file),Buffer.concat([original,Buffer.from(line(rows[1]))]))
  const newDay='2027/2027-01-01.jsonl'
  assert.deepEqual(db.read(newDay),readFileSync(join(db.output,'log',newDay)))
  assert.equal(db.read(newDay).toString().trim().split('\n').length,7)
  assert.equal(db.read('README.md').toString(),readFileSync(new URL('../jobs/log.md',import.meta.url),'utf8'))
  const head=db.remote('rev-parse','log')
  assert.match(db.publish(rows),/已追加 0 行/)
  assert.equal(db.remote('rev-parse','log'),head)
  assert.equal(db.remote('rev-list','--count','data'),'1')
})

test('说明中的胜率示例可直接执行，跳过旧版、暂记与同分钟两边都到的记录',t=>{
  const first={symbol:'BTC',layer:'4h',t:midnight-H,event:'tick',result:{t:1,end:2,hit:1}}
  const db=sandbox(t,{[day]:line(first)})
  const rows=[1,null,0,1].map((hit,n)=>({...first,status:'已确认',algorithmVersion:4,t:midnight+n*H,
    result:{t:n,end:n+1,hit,direction:n===2?-1:1,probabilityUp:n===2?.4:.6}}))
  db.publish([...rows,{...rows[0],status:'暂',result:{t:5,end:6,hit:0}},
    {...rows[0],t:midnight+5*H},{...rows[0],algorithmVersion:3,t:midnight+6*H,result:{t:6,end:7,hit:0}}])
  writeFileSync(join(db.output,'README.md'),db.read('README.md'))
  const result=db.example(2)
  assert.equal(result.match(/66\.67%/g)?.length,2)
  assert.equal(result.match(/60\.00%/g)?.length,2)
  assert.equal(result.match(/6\.67 个百分点/g)?.length,2)
})

test('跨年读取末尾两天，双币三层连续 24 小时逐根核对',t=>{
  const start=midnight-12*H
  const rows=[]
  for(let at=start;at<=start+D;at+=H){
    for(const symbol of Object.keys(coins))for(const layer of Object.keys(layers)){
      if(at%span[layer]===0)rows.push({symbol,layer,t:at,bar:at-span[layer],event:'close'})
    }
  }
  const db=sandbox(t,{[file]:line(rows.shift())})
  db.publish(rows)
  assert.match(db.coverage(),/\*\*通过\*\*/)
  assert.equal(db.remote('rev-list','--count','log'),'2')
})

test('同一日期若有两份历史，拒绝覆盖任何一份',t=>{
  const db=sandbox(t,{[day]:'{}\n',[file]:'{"t":1}\n'})
  assert.throws(()=>db.publish([]),/路径冲突/)
  assert.equal(db.remote('rev-list','--count','log'),'1')
})

test('同次发布的两题、旧题复核和提醒涨跌按各自编号去重，写入时间变化不重复计',t=>{
  const old=Buffer.from(line({symbol:'BTC',layer:'4h',event:'close',t:midnight-H}))
  const db=sandbox(t,{[file]:old})
  const at={symbol:'BTC',layer:'4h',algorithmVersion:5,t:midnight+H}
  const rows=[4,24].flatMap(hours=>[
    {...at,id:'BTC-'+hours,event:'question',hours,status:'已发'},
    {...at,id:'BTC-'+hours,event:'answer',hours,status:'暂'},
    {...at,id:'BTC-'+hours,event:'answer',hours,status:'已确认'},
    {...at,id:'BTC-old-'+hours,event:'answer',hours,status:'已确认'},
    {...at,id:'oil',event:'reaction',hours,status:'暂'},
    {...at,id:'break',event:'reaction',hours,status:'暂'}
  ])
  assert.match(db.publish(rows),/已追加 12 行/)
  assert.match(db.publish(rows.map(r=>({...r,t:r.t+1}))),/已追加 0 行/)
  assert.match(db.publish(rows.map(r=>({...r,t:r.t+D}))),/已追加 0 行/)
  assert.deepEqual(db.read(file),old)
  assert.equal(db.read('2027/2027-01-01.jsonl').toString(),rows.map(line).join(''))
})

test('小时题文档示例逐编号先暂记再核实，待判、未到和顺序不明都不计胜负',t=>{
  const db=sandbox(t,{[file]:line({symbol:'BTC',layer:'4h',t:midnight-H})})
  const issue=(id,hours=4)=>({id,hours,symbol:'BTC',layer:'4h',event:'question',algorithmVersion:5,t:midnight,status:'已发'})
  const answer=(id,outcome,status='已确认')=>({...issue(id),event:'answer',status,outcome})
  db.publish([issue('a'),issue('b'),issue('c'),issue('d'),issue('e'),issue('f',24),answer('a','right','暂'),
    answer('a','wrong'),answer('b','right','暂'),answer('c','miss'),answer('d','ambiguous')])
  writeFileSync(join(db.output,'README.md'),db.read('README.md'))
  assert.equal(db.example(),'4 1 1 1 1 1 50.00%\n24 0 0 0 0 1 还没有判完的\n')
})
