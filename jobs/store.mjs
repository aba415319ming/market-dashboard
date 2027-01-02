// Build trees in temporary indexes. The checked-out branch and worktree stay untouched.
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync,writeFileSync,mkdirSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'

const dir=mkdtempSync(join(tmpdir(),'market-index-'))
const root=process.env.OUTPUT
const env={...process.env,GIT_AUTHOR_NAME:'market-dashboard',GIT_COMMITTER_NAME:'market-dashboard',
  GIT_AUTHOR_EMAIL:'41898282+github-actions[bot]@users.noreply.github.com',GIT_COMMITTER_EMAIL:'41898282+github-actions[bot]@users.noreply.github.com'}
function git(args,input,bytes=false){
  const out=execFileSync('git',args,{env,input,encoding:bytes?null:'utf8',maxBuffer:24*1024*1024})
  return bytes?out:out.trim()
}
const blob=bytes=>git(['hash-object','-w','--stdin'],bytes)
const read=id=>git(['cat-file','blob',id],null,true)
const dayPath=day=>day.slice(0,4)+'/'+day+'.jsonl'
const tracked=r=>['question','answer','alert','reaction'].includes(r.event)
const identity=r=>JSON.stringify(tracked(r)
  ?[r.symbol,r.event,r.id,r.hours,r.status]
  :[r.symbol,r.layer,r.t,r.event??r.missing??r.reason??r.type,r.status??'已确认'])

function commit(name,previous,changes,message) {
  env.GIT_INDEX_FILE=join(dir,name)
  git(['read-tree',previous||'--empty'])
  const entries=changes.map(([path,id])=>(id?'100644 '+id:'0 '+'0'.repeat(previous.length))+'\t'+path+'\0')
  git(['update-index','-z','--index-info'],entries.join(''))
  const tree=git(['write-tree'])
  return git(['commit-tree',tree,...(previous?['-p',previous]:[]),'-m',message])
}

function history() {
  git(['fetch','--no-tags','--depth=1','origin','refs/heads/log'])
  let head=git(['rev-parse','FETCH_HEAD'])
  const days=new Map(), moves=[]
  let readme
  for(const record of git(['ls-tree','-r','-z',head]).split('\0').filter(Boolean)){
    const [entry,path]=record.split('\t')
    const [mode,type,id]=entry.split(' ')
    if(path==='README.md'){readme=id;continue}
    const date=path.match(/^(?:\d{4}\/)?(\d{4}-\d\d-\d\d)\.jsonl$/)?.[1]
    if(!date)continue
    const target=dayPath(date)
    assert.ok(mode==='100644'&&type==='blob'&&!days.has(target),'日志路径冲突或格式异常 '+path)
    assert.ok(path===target||path===date+'.jsonl','日志年份和文件名不一致 '+path)
    days.set(target,id)
    if(path!==target)moves.push([path,null],[target,id])
  }
  assert.ok(days.size,'历史日志不可用，禁止重新初始化')
  if(moves.length){
    // Only rename tree entries. Existing blobs are never decoded or reserialized.
    head=commit('log',head,moves,'按 UTC 年份整理日志，沿用全部原文件对象')
    console.log('原样迁移 '+moves.length/2+' 个日文件，提交 '+head)
  }
  return {head,days,readme}
}

function append({head,days,readme}) {
  const updates=new Map(),changes=[],previousDays=new Map()
  let added=0
  for(const line of readFileSync(join(root,'rows'),'utf8').split('\n')){
    if(!line.trim())continue
    const row=JSON.parse(line)
    assert.ok(Number.isSafeInteger(row.t),'日志时间无效')
    const path=dayPath(new Date(row.t).toISOString().slice(0,10))
    if(!updates.has(path)){
      const prefix=days.has(path)?read(days.get(path)):Buffer.alloc(0)
      const seen=new Set(prefix.toString('utf8').split('\n').filter(Boolean).map(s=>identity(JSON.parse(s))))
      updates.set(path,{prefix,seen,lines:[]})
    }
    const update=updates.get(path),key=identity(row)
    if(update.seen.has(key))continue
    // 同一轮可能跨 UTC 零点重跑，复核和暂记分别留一条。
    if(tracked(row)){
      const day=dayPath(new Date(row.t-86400000).toISOString().slice(0,10))
      if(!previousDays.has(day)){
        const lines=days.has(day)?read(days.get(day)).toString('utf8').split('\n'):[]
        previousDays.set(day,new Set(lines.filter(Boolean).map(s=>JSON.parse(s)).filter(tracked).map(identity)))
      }
      if(previousDays.get(day).has(key)||updates.get(day)?.seen.has(key))continue
    }
    update.seen.add(key)
    update.lines.push(line+'\n')
    added++
  }
  for(const [path,{prefix,lines}] of updates){
    if(!lines.length)continue
    if(prefix.length&&prefix.at(-1)!==10)lines.unshift('\n')
    const id=blob(Buffer.concat([prefix,Buffer.from(lines.join(''))]))
    changes.push([path,id])
    days.set(path,id)
  }
  const doc=blob(readFileSync(new URL('./log.md',import.meta.url)))
  if(readme!==doc)changes.push(['README.md',doc])
  if(changes.length)head=commit('log',head,changes,'追加 '+added+' 行判断并同步字段说明')
  const files=[...days.keys()].sort()
  const folder=join(root,'log')
  for(const file of new Set([files[0],...files.slice(-3),...updates.keys()])){
    if(!days.has(file))continue
    const path=join(folder,file)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,read(days.get(file)))
  }
  return {head,added}
}

try{
  const {head,added}=append(history())
  const old=git(['ls-remote','origin','refs/heads/data']).split(/\s/)[0]
  const md=blob(readFileSync(join(root,'site/latest.md')))
  const data=commit('data',null,[['latest.md',md]],'更新快照 '+new Date().toISOString())
  git(['push','--atomic','--force-with-lease=refs/heads/data:'+old,'origin',head+':refs/heads/log',data+':refs/heads/data'])
  console.log('已追加 '+added+' 行，旧前缀逐字节保留。log '+head+'，data 单次提交 '+data)
}finally{rmSync(dir,{recursive:true,force:true})}
