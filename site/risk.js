import {M,H,D,jst,time,pct,number} from './config.js'
import {binance,gate,firstLive,json,permitted} from './venues.js'
import {breakoutSignals} from './rules.js'

const read=url=>json(url,{signal:AbortSignal.timeout(5500)})
const nonnegative=x=>x!=null&&x!==''&&Number.isFinite(+x)&&+x>=0
const startMinute=now=>Math.floor(now/M)*M
const flow=(a,b)=>nonnegative(a)&&nonnegative(b)?Math.sign(a-b):undefined

// https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints
// https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data
async function binanceMinute(symbol,spot,start,end){
  const url=binance(symbol).klines('1m',start,end)
  const page=await read(spot?url.replace('fapi.binance.com/fapi/v1','data-api.binance.vision/api/v3'):url)
  return page.map(r=>({t:r[0],h:+r[2],l:+r[3],c:+r[4],flow:nonnegative(r[9])?flow(2*r[9],r[5]):undefined}))
}

// https://www.gate.com/docs/developers/apiv4/en/futures/
// 合约统计用区间结束秒，K 线用区间开始秒。只保留主动成交的符号，原始记录不进快照。
async function gateMinute(symbol,start,end){
  const api=gate(symbol)
  const range='&from='+start/1000+'&to='
  const [bars,stats]=await Promise.all([
    read(api.candles.replace('interval=1h','interval=1m')+range+(end/1000-1)),
    read(api.accounts.replace(/interval=.*/,'interval=1m&limit='+((end-start)/M+1))+range+end/1000)
  ])
  const signs=new Map(stats.map(r=>[r.time*1000-M,flow(r.long_taker_size,r.short_taker_size)]))
  return bars.map(r=>({t:r.t*1000,h:+r.h,l:+r.l,flow:signs.get(r.t*1000)}))
}

async function series(symbol,venue,start,end,prior){
  const indexed=new Map((prior??[]).filter(b=>b.t>=start&&b.t<end&&b.flow!=null).map(b=>[b.t,b]))
  let t=start
  while(t<end&&indexed.has(t))t+=M
  while(t<end){
    const until=Math.min(t+720*M,end)
    const page=venue==='gate'?await gateMinute(symbol,t,until):await binanceMinute(symbol,venue==='spot',t,until)
    for(const b of page)if(b.t>=t&&b.t<until&&b.t%M===0&&b.h>=b.l&&b.l>0)indexed.set(b.t,b)
    t=until
  }
  return Array.from(indexed.values()).sort((a,b)=>a.t-b.t)
}

// from 和 end 都是包含在检查内的收盘时刻；缺任一币、任一市场或中间分钟时，不推测未破位。
export async function readBreakouts(from,end,venue='binance',cache={}){
  const start=from-361*M
  if(start<firstLive||from%M||end%M||from>end||end-from>2*D)throw Error('破位检查日期无效')
  permitted(start,end)
  const books={}
  await Promise.all(['BTC','ETH'].map(async s=>{
    const [spot,futures]=await Promise.all([
      series(s,'spot',from-M,end,cache[s]?.spot),
      series(s,venue,start,end,cache[s]?.futures)
    ])
    books[s]={spot,futures}
  }))
  Object.assign(cache,books)
  const breakSource=venue==='gate'?'币安现货、Gate 永续':'币安现货、币安永续'
  const alerts=breakoutSignals(books,from,end).map(a=>({...a,source:breakSource}))
  const available=Object.values(books).map(({spot,futures})=>{
    const seen=new Set(spot.filter(b=>b.flow!=null).map(b=>b.t))
    let length=0,prev
    const complete=new Set()
    for(const b of futures){
      length=prev+M===b.t?length+1:1
      prev=b.t
      if(length>=361&&seen.has(b.t)&&b.flow!=null)complete.add(b.t+M)
    }
    return complete
  })
  const breakAt=[...available[0]].filter(t=>available[1].has(t)).at(-1)??null
  return {alerts,breakSource,breakAt}
}

const live={}
export async function mobileBreakouts(now,previousRisk={}){
  const end=startMinute(now)
  const from=end-6*H+M
  try{
    const result=await readBreakouts(from,end,'gate',live)
    if(!result.breakAt)return previousRisk
    const retained=(previousRisk?.alerts??[]).filter(a=>a.kind!=='break'||a.time>now-6*H)
    const byId=new Map([...retained,...result.alerts].map(a=>[a.id,a]))
    return {...previousRisk,...result,alerts:Array.from(byId.values())}
  }catch{return previousRisk}
}

const recent=(time,now,ttl)=>time>0&&time<=now&&now-time<ttl
const dated=(at,now,ttl)=>at?jst(at)+(recent(at,now,ttl)?'':' 旧了'):'没取到'
const latestBreak=(r,now)=>(r?.alerts??[]).filter(a=>a.kind==='break'&&recent(a.time,now,6*H)).sort((a,b)=>b.time-a.time)[0]

export function breakHeadline(r,now) {
  const event=latestBreak(r,now)
  const status=!r?.breakAt?'没取到':recent(r.breakAt,now,3*M)?'':'停在 '+time(r.breakAt)
  if(event)return time(event.time)+' 两币同破 6 小时'+(event.side>0?'新高':'新低')+(status?' · '+status:'')
  return status?'破位检查'+status:'截至 '+time(r.breakAt)+' 未见两币同步破位'
}

export function riskHeadline(r,now) {
  const news=r?.news?.find(n=>recent(n.time,now,D))
  const jumps=(r?.alerts??[]).filter(a=>{
    const item=a.kind==='oil'?r.oil:r.odds?.find(q=>q.kind===a.kind)
    return a.kind!=='news'&&a.kind!=='break'&&recent(a.time,now,Math.min(item?.ttl??2*H,2*H))
  })
  const newsText=news?time(news.time)+' '+news.topic:''
  if(newsText&&jumps.length>1)return newsText+' · '+(jumps.some(a=>a.kind==='oil')?'油价和赔率':'多项赔率')+'异动'
  const head=jumps.slice(0,2).map(a=>a.title.replace(' 1小时 ','').replace('个百分点','点')).join(' · ')
  if(head)return [newsText,head].filter(Boolean).join(' · ')
  if(!recent(r?.at,now,2*H))return newsText?newsText+' · 监测已停':'消息和赔率监测'+(r?.at?'已停':'没取到')
  const missing=(r.odds??[]).filter(q=>!recent(q.time,now,q.ttl)).length
  const stale=r.oil&&!recent(r.oil.time,now,r.oil.ttl)?'油价旧了':r.oil===null?'油价没取到':missing?'赔率有缺项':''
  if(newsText)return newsText+' · '+(stale||'查看原文')
  if(stale)return (r.newsSources?.length?'未见重要消息':'新闻没取到')+' · '+stale
  return r.newsSources?.length?'未见重要消息 · '+time(r.at):'新闻没取到 · '+time(r.at)
}

export function riskLines(r,now){
  const last=latestBreak(r,now)
  const event=last?time(last.time)+' '+last.title+'。'+last.source:''
  const lines=[
    '按收盘分钟检查。两币永续同破各自此前 6 小时高点或低点，两个币的现货和永续主动成交量都同向才提醒。',
    '破位检查　'+dated(r?.breakAt,now,3*M)+(r?.breakSource?' · '+r.breakSource:''),event,
    '重要消息 · '+(r?.newsSources?.join('、')||'没取到')+'　'+dated(r?.at,now,2*H),
    ...(r?.news?.length?r.news.map(n=>n.title+'　'+n.source+' · '+dated(n.time,now,D)):['过去一天没有取到匹配的标题。']),
    '跟踪 Polymarket 二元问题的“是”报价，按近期成交量选题，非客观概率。'
  ]
  for(const item of r?.odds??[]){
    if(item.missing){lines.push(item.label+'　'+item.missing);continue}
    const value=Number.isFinite(item.value)?pct(item.value,1):'没取到'
    lines.push(item.label+'　'+(item.question??'')+'　'+value+' · '+dated(item.time,now,item.ttl)+
      (Number.isFinite(item.change)?'，1 小时 '+(item.change>0?'+':'')+number(item.change*100,1)+' 个百分点':'，1 小时变动没取到'))
  }
  const o=r?.oil
  lines.push('布伦特原油永续 · Hyperliquid xyz　'+(o?number(o.value,3)+' 美元/桶 · '+dated(o.time,now,o.ttl)+
    (Number.isFinite(o.change)?'，1 小时 '+pct(o.change,2,true):''):'没取到'),
    '周末原油永续仍可成交，与交易所期货不同。1 小时内油价涨跌达 2% 或赔率变动达 5 个百分点时提醒。提醒不参与方向。')
  for(const item of r?.opens??[])lines.push(item.label+'下次开盘　'+(item.time>now?jst(item.time):'待更新')+' · '+item.source)
  return lines.filter(Boolean)
}
