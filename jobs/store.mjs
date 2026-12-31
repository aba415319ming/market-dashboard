// Use separate temporary indexes, so a scheduled update cannot stage data on main.
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync,writeFileSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
const dir=mkdtempSync(join(tmpdir(),'market-index-'))
const root=process.env.OUTPUT
const env={...process.env,GIT_AUTHOR_NAME:'market-dashboard',GIT_COMMITTER_NAME:'market-dashboard',
  GIT_AUTHOR_EMAIL:'41898282+github-actions[bot]@users.noreply.github.com',GIT_COMMITTER_EMAIL:'41898282+github-actions[bot]@users.noreply.github.com'}
function git(args,input,raw=false){
  const out=execFileSync('git',args,{env,input,encoding:'utf8',maxBuffer:24*1024*1024})
  return raw?out:out.trim()
}
function parent(name){
  const sha=git(['ls-remote','origin','refs/heads/'+name]).split(/\s/)[0]
  if(sha)git(['fetch','--no-tags','--depth=1','origin','refs/heads/'+name])
  return sha
}
function commit(name,files,previous){
  env.GIT_INDEX_FILE=join(dir,name)
  git(['read-tree',previous||'--empty'])
  for(const [file,text] of Object.entries(files)){
    const id=git(['hash-object','-w','--stdin'],text)
    git(['update-index','--add','--cacheinfo','100644,'+id+','+file])
  }
  const tree=git(['write-tree'])
  return git(['commit-tree',tree,...(previous?['-p',previous]:[]),'-m',name+' '+new Date().toISOString()])
}
try{
  const log=parent('log')
  const existing=log?git(['ls-tree','--name-only',log]).split('\n').filter(x=>/^\d{4}-\d\d-\d\d\.jsonl$/.test(x)):[]
  const read=f=>git(['show',log+':'+f],null,true)
  assert.ok(log && existing.length,'历史日志不可用，禁止重新初始化')
  const data=parent('data')
  const md=readFileSync(root+'/site/latest.md','utf8')
  const lines=readFileSync(root+'/rows','utf8').trim().split('\n').filter(Boolean)
  const files={},seen=new Map()
  const key=r=>JSON.stringify([r.symbol,r.layer,r.t,r.event??r.missing??r.reason,r.status])
  let added=0
  for(const line of lines){
    const row=JSON.parse(line)
    assert.ok(Number.isSafeInteger(row.t))
    const f=new Date(row.t).toISOString().slice(0,10)+'.jsonl'
    if(!(f in files))files[f]=existing.includes(f)?read(f):''
    assert.ok(!files[f]||files[f].endsWith('\n'))
    if(!seen.has(f))seen.set(f,new Set(files[f].split('\n').filter(Boolean).map(s=>key(JSON.parse(s)))))
    if(seen.get(f).has(key(row)))continue
    seen.get(f).add(key(row))
    files[f]+=line+'\n'
    added++
  }
  for(const [f,text] of Object.entries(files)){
    if(existing.includes(f))assert.ok(text.startsWith(read(f)))
  }
  const a=added?commit('log',files,log):log,b=commit('data',{'latest.md':md})
  git(['push','--atomic','--force-with-lease=refs/heads/data:'+data,'origin',a+':refs/heads/log',b+':refs/heads/data'])
  const folder=root+'/log'
  mkdirSync(folder,{recursive:true})
  for(const f of new Set([...existing.slice(0,1),...existing.slice(-3),...Object.keys(files)]))
    writeFileSync(join(folder,f),files[f]??read(f))
  console.log('已追加 '+added+' 行，旧前缀逐字一致。log '+a+'，data 单次提交 '+b)
}finally{rmSync(dir,{recursive:true,force:true})}
