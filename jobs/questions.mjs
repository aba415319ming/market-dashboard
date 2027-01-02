import {H,M,D} from '../site/config.js'
import {selected,status} from '../site/engine.js'
import {prepareQuestion,checkQuestion,reactionAt} from '../site/rules.js'

const pending = m=>m?.book?.['4h']?.score?.selected?.pending

// 不依赖会随算法升级而重建的回放游标。临时判过的题也要等到归档。
export function questionFrom(state,now){
  let from=now
  for(const book of Object.values(state.questions??{})){
    for(const {issue} of book.waiting)from=Math.min(from,issue.start)
    for(const alert of book.alerts)from=Math.min(from,alert.start)
  }
  if(!state.questions)for(const m of Object.values(state.checkpoints??{})){
    if(pending(m))from=Math.min(from,pending(m).t+M)
  }
  return Math.max(Date.UTC(2026,2,1),Math.floor(from/M)*M)
}

function initialBook(previous,state,symbol){
  const prior=previous.coins?.[symbol]
  if(prior?.questions)throw Error(symbol+' 小时题进度缺失，禁止重新初始化')
  const book={current:[],waiting:[],final:{},seen:{},alerts:[],reactions:[]}
  // 旧版中层只锁一题，按原目标继续判，无时限。原分钟内的高低不计。
  const p=pending(state.checkpoints?.[symbol])??pending(prior)
  if(p&&previous.algorithmVersion<5){
    const {price,up,down,direction}=p
    book.waiting.push({issue:{id:'legacy-'+symbol+'-'+p.t,symbol,start:p.t+M,
      algorithmVersion:previous.algorithmVersion,hours:0,expires:null,price,up,down,direction,
      probability:direction>0?p.probabilityUp:1-p.probabilityUp}})
  }
  return book
}

function count(versions,q,review){
  const version=versions[q.algorithmVersion]??={}
  const row=version[q.hours]??={right:0,wrong:0,miss:0,pending:0,ambiguous:0,provisional:0,neutral:0,probabilitySum:0}
  row[review?.outcome??'pending']++
  if(q.neutral)row.neutral++
  if(review&&!review.archived)row.provisional++
  if(review?.outcome==='right'||review?.outcome==='wrong')row.probabilitySum+=q.probability
}
const verification=result=>result.archived?'已确认':'暂'

function answers(book,bars,m,now,write){
  book.waiting=book.waiting.filter(item=>{
    const {issue:q,review}=item
    const result=checkQuestion(q,bars,m,now,review?.trade?review:null)
    if(!result||review&&!result.archived)return true
    write({...q,...result,event:'answer',status:verification(result)})
    if(result.archived)count(book.final,q,result)
    else item.review=result
    return !result.archived
  })
}

function issue(book,m,now,algorithmVersion,write){
  if(Math.floor(book.current[0]?.start/H)===Math.floor(now/H))return
  book.current=[]
  if(m.stale||status(m,'4h',now).reason)return
  const d=selected(m.book['4h'])
  const pair=[4,24].map(h=>prepareQuestion(d,m.price,now,h,algorithmVersion))
  if(!pair.every(Boolean))return
  for(const q of pair){
    q.priceTime=m.time
    q.inputs=d.inputs??{price:m.time,bars:m.bars['4h'].at(-1).t+4*H,ratio:d.version==='A'?m.ratioTime:null}
    book.current.push(q)
    book.waiting.push({issue:q})
    write({...q,event:'question',status:'已发',source:m.source})
  }
}

function reactions(book,bars,m,snapshot,write){
  const {generated:now,algorithmVersion}=snapshot
  for(const id of Object.keys(book.seen))if(book.seen[id]<now-7*D)delete book.seen[id]
  if(!m.stale&&m.price>0&&now-m.time<5*M)for(const {id,kind,time,side} of snapshot.risk?.alerts??[]){
    if(!id||!(time<=now&&time>=now-7*D)||book.seen[id])continue
    const alert={id,kind,side,algorithmVersion,occurred:time,start:now,origin:m.price,priceTime:m.time}
    book.seen[id]=now
    book.alerts.push({...alert,review:{}})
    write({...alert,event:'alert',status:'已发',source:m.source})
  }
  book.alerts=book.alerts.filter(({review,...alert})=>{
    for(const hours of [1,4,24]){
      if(review[hours]==='已确认')continue
      const result=reactionAt({start:alert.start,price:alert.origin},hours,bars,now)
      if(!result||review[hours]&&!result.archived)continue
      const status=review[hours]=verification(result)
      const row={...alert,...result,status}
      write({...row,event:'reaction'})
      book.reactions=book.reactions.filter(r=>r.id!==alert.id||r.hours!==hours)
      book.reactions.push(row)
    }
    return [1,4,24].some(h=>review[h]!=='已确认')
  })
  book.reactions.sort((a,b)=>b.end-a.end)
  book.reactions.length=Math.min(12,book.reactions.length)
}

export function trackQuestions({snapshot,previous={},state={},markets,next,ledger}){
  const now=snapshot.generated
  next.questions={}
  for(const [symbol,m] of Object.entries(snapshot.coins)){
    const saved=state.questions?.[symbol]
    const book=next.questions[symbol]=saved?structuredClone(saved):initialBook(previous,state,symbol)
    const write=row=>ledger.push({symbol,layer:'4h',t:now,...row})
    const bars=new Map()
    for(const b of markets[symbol].bars['1m']){
      if(b.t+M<=now&&['币安归档','币安合约'].includes(b.source)&&bars.get(b.t)?.source!=='币安归档')bars.set(b.t,b)
    }
    answers(book,bars,m,now,write)
    issue(book,m,now,snapshot.algorithmVersion,write)
    reactions(book,bars,m,snapshot,write)
    const versions=structuredClone(book.final)
    for(const {issue:q,review} of book.waiting)count(versions,q,review)
    m.questions={current:book.current,versions,reactions:book.reactions}
  }
}
