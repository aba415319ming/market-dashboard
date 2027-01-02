import {D,H,M} from '../site/config.js'
import {articleURL,hyperliquid,firstLive,json,permitted,request} from '../site/venues.js'
import {readBreakouts} from '../site/risk.js'
import {riskJumps} from '../site/rules.js'
import {eastern} from './markets.mjs'

const timeout=()=>({signal:AbortSignal.timeout(6500)})
const safe=task=>task.catch(()=>null)
const fresh=(t,now,ttl)=>t>0&&t<=now&&now-t<ttl
const binary=v=>v!==null&&v!==''&&Number.isFinite(+v)&&+v>=0&&+v<=1
const clean=x=>typeof x==='string'&&x.length>3&&x.length<=240&&!/[<>@\u0000-\u001f\u202a-\u202e]|0x[a-f0-9]{40}|https?:\/\//i.test(x)
const brief=(s)=>s.replace(/\s+/g,' ').trim()

// https://www.bbc.com/news/10628494
// https://www.cnbc.com/rss-feeds/
const feeds=[['BBC','https://feeds.bbci.co.uk/news/world/rss.xml'],['CNBC','https://www.cnbc.com/id/100003114/device/rss/rss.html']]
function topic(s){
  if(/cease[- ]?fire|peace talks|truce/i.test(s)){
    if(/\b(?:reject|collaps|deny|deni|fail|break|broke)\w*|拒绝|破裂|否认|失败/i.test(s))return '谈判受阻'
    return '停火消息'
  }
  if(/\b(war|invasion|missiles?|airstrikes?|air strikes?|bombing|troops|blockade|military|strikes?|attacks?|nuclear|drone[s]?)\b/i.test(s)&&!/strikes? (a )?deal|workers? strike|labor strike/i.test(s)){
    const area=/\bIran(ian)?\b/i.test(s)?'伊朗':/\bCuba(n)?\b/i.test(s)?'古巴':/Ukraine|Russia/i.test(s)?'俄乌':''
    return area+'军事消息'
  }
  if(/\b(Fed|ECB|BOJ|Bank of Japan|interest rates?|central bank|CPI|inflation|payrolls?)\b/i.test(s))return '利率与经济消息'
  if(/\b(OPEC|oil prices?|crude|Brent|Hormuz|tariffs?|sanctions?)\b/i.test(s))return '能源与贸易消息'
  if(/\b(Bitcoin|Ethereum|stablecoins?|crypto|hacks?|liquidations?)\b/i.test(s))return '加密市场消息'
}
function rssText(s){
  return brief(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/&(?:amp|apos|quot|lt|gt|#\d+|#x[a-f\d]+);/gi,e=>{
    const key=e.slice(1,-1)
    if(key.startsWith('#')){
      const n=Number(key.slice(1).replace(/^x/i,'0x'))
      return n>0&&n<=0x10ffff?String.fromCodePoint(n):''
    }
    return {amp:'&',apos:"'",quot:'"',lt:'<',gt:'>'}[key]??''
  }))
}
async function newsFeed([source,url],now){
  const raw=await (await request(url,timeout())).text()
  const items=[...raw.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)]
  if(!items.length)throw Error('新闻源不可读')
  const headlines=[]
  for(const [,body] of items){
    const time=Date.parse(body.match(/<pubDate>([^<]+)<\/pubDate>/i)?.[1])
    if(!fresh(time,now,D))continue
    const title=rssText(body.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]??'')
    const label=topic(title)
    const link=rssText(body.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1]??'')
    if(label&&clean(title))headlines.push({time,title,topic:label,source,link:articleURL(link,source)})
  }
  return {source,news:headlines.sort((a,b)=>b.time-a.time).slice(0,3)}
}

// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint
async function crude(now){
  const coin='xyz:BRENTOIL',endTime=Math.floor(now/M)*M-1,startTime=endTime+1-80*M
  permitted(startTime,endTime+1)
  const bars=await json(hyperliquid().info,{...timeout(),method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({type:'candleSnapshot',req:{coin,interval:'1m',startTime,endTime}})})
  const valid=bars.filter(b=>b.s===coin&&b.i==='1m'&&b.t>=startTime&&b.t+M<=now&&+b.n>0&&+b.v>0&&+b.c>0&&Number.isFinite(+b.c)).sort((a,b)=>b.t-a.t)
  const current=valid[0],prior=valid.find(b=>b.t===current.t-H)
  if(!current)return null
  return {kind:'oil',label:'原油',source:'Hyperliquid xyz',value:+current.c,time:current.t+M,ttl:90*M,change:prior?current.c/prior.c-1:null}
}

const region=/\b(?:Iran(?:ian)?|Israel(?:i)?|Hormuz)\b|伊朗|以色列|霍尔木兹/i
const topics=[
  {kind:'war',label:'战争',q:'war',region,match:/\b(declares? (?:a )?(?:state of )?war|declaration of war|military action|invade|invades|go to war|enter (?:a )?war)\b/i},
  {kind:'peace',label:'停火',q:'ceasefire',region,match:/\bcease[- ]?fire\b/i},
  {kind:'rate',label:'利率',q:'Fed decision',match:/\bFed\b.*\b(interest rates?|rate cut|rate hike|no change)\b.*\bmeeting\b/i}
]

// https://docs.polymarket.com/market-data/discover-markets
function choices(data){
  try{
    const list=Array.isArray(data)?data:JSON.parse(data)
    return Array.isArray(list)?list:[]
  }catch{return []}
}
async function discover({kind,q,match,region},now){
  const args=new URLSearchParams({q,events_status:'active',limit_per_type:'16',sort:'volume_24hr',ascending:'false',
    keep_closed_markets:'0',search_profiles:'false',search_tags:'false'})
  const searches=region?['Iran','Israel','Hormuz'].map(area=>q+' '+area):[q]
  const pages=await Promise.all(searches.map(query=>{
    const params=new URLSearchParams(args)
    params.set('q',query)
    return safe(json('https://gamma-api.polymarket.com/public-search?'+params,timeout()))
  }))
  if(pages.every(p=>!p))return null
  const list=[]
  for(const page of pages)for(const e of page?.events??[])for(const m of e.markets??[]){
    const end=Date.parse(m.endDate)
    if(!m.active||m.closed||!m.acceptingOrders||!(end>now)||!clean(m.question)||!match.test(m.question))continue
    if(region&&!region.test(m.question))continue
    const yes=choices(m.outcomes).indexOf('Yes')
    if(yes<0||!(m.volume24hr>0))continue
    const token=choices(m.clobTokenIds)[yes],value=choices(m.outcomePrices)[yes]
    if(!binary(value)||!/^\d+$/.test(token))continue
    list.push({token,question:brief(m.question),value:+value,volume:+m.volume24hr,time:Date.parse(m.updatedAt),
      change:Number.isFinite(m.oneHourPriceChange)?m.oneHourPriceChange:null,end})
  }
  // 利率只取最近一次会议。其他题目按最近一天成交量定，比较变化始终使用同一个“是”合约。
  return list.sort((a,b)=>(kind==='rate'?a.end-b.end:0)||b.volume-a.volume)[0]??(pages.some(p=>!p)?null:undefined)
}

// https://docs.polymarket.com/market-data/prices-order-books
async function historyOf(token,now){
  const start=Math.floor((now-80*M)/1000),end=Math.floor(now/1000)
  permitted(start*1000,end*1000+1)
  const page=await json('https://data-api.polymarket.com/v2/prices-history?token_id='+token+'&start='+start+'&end='+end+'&bucket_seconds=60',timeout())
  const rows=page.data.filter(p=>p.timestamp>=start&&p.timestamp<=end&&binary(p.price)).sort((a,b)=>b.timestamp-a.timestamp)
  const latest=rows[0]
  if(!latest)return
  const before=rows.find(p=>p.timestamp<=latest.timestamp-3600&&p.timestamp>=latest.timestamp-3780)
  return {value:+latest.price,time:latest.timestamp*1000,change:before?latest.price-before.price:null}
}
async function quote(topic,now){
  const {kind,label}=topic,base={kind,label,source:'Polymarket',ttl:90*M}
  const m=await safe(discover(topic,now))
  if(m===null)return base
  if(!m)return {...base,missing:topic.region?'无对应盘口':'没取到'}
  const series=await safe(historyOf(m.token,now))
  const x=series??m
  if(!Number.isSafeInteger(x.time)||x.time>now)return base
  return {...base,ttl:Math.min(base.ttl,m.end-x.time),value:x.value,time:x.time,question:m.question,change:x.change}
}

// https://www.nyse.com/trade/hours-calendars
// https://www.ice.com/products/219/Brent-Crude-Futures/
// https://www.ice.com/publicdocs/Trading_Schedule.pdf
const london=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',hour:'2-digit',hourCycle:'h23'})
function sessionClosed(day,oil){
  const dt=new Date(day),y=dt.getUTCFullYear(),m=dt.getUTCMonth(),n=dt.getUTCDate(),w=dt.getUTCDay()
  if(!w||w===6)return true
  const goodFriday=['2026-04-03','2027-03-26','2028-04-14','2029-03-30'].includes(dt.toISOString().slice(0,10))
  if(goodFriday||m===0&&n===1||m===11&&n===25)return true
  if(oil)return false
  const observed=d=>n===d||w===5&&n===d-1||w===1&&n===d+1
  if(m===0&&n===2&&w===1||m===5&&observed(19)||m===6&&observed(4)||m===11&&observed(25))return true
  return w===1&&((m===0||m===1)&&n>=15&&n<=21||m===4&&n>=25||m===8&&n<=7)||w===4&&m===10&&n>=22&&n<=28
}
export function openings(now){
  return [false,true].map(oil=>{
    const label=oil?'布伦特期货':'美股常规盘',source=oil?'ICE 伦敦常规时段':'NYSE'
    for(let i=0;i<10;i++){
      const day=Math.floor(now/D)*D+i*D,dt=new Date(day)
      if(sessionClosed(day,oil))continue
      const time=oil?day+(dt.getUTCDay()===1?-1:1)*H-Number(london.format(day))*H:
        eastern(dt.getUTCFullYear(),dt.getUTCMonth(),dt.getUTCDate(),9,30)
      if(time>now)return {label,time,source}
    }
    return {label,time:null,source}
  })
}

export async function collectRisk(now=Date.now(),previous={}){
  if(now<firstLive+12*H)throw RangeError('风险监测仅从允许日期起')
  const end=Math.floor(now/M)*M
  const start=Math.max(end-2*D+M,Math.min(end-6*H+M,(previous?.breakAt??end)+M))
  const scan=readBreakouts(start,end,'gate').catch(()=>null)
  const [result,oil,odds,sources]=await Promise.all([scan,safe(crude(now)),Promise.all(topics.map(t=>quote(t,now))),
    Promise.all(feeds.map(f=>safe(newsFeed(f,now))))])
  const news=sources.flatMap(s=>s?.news??[]).sort((a,b)=>b.time-a.time)
  const alerts=[...result?.alerts??[],...riskJumps(oil,odds,now),
    ...news.map(n=>({kind:'news',id:'news-'+n.source+'-'+n.time,time:n.time,title:n.title,source:n.source}))]
  return {at:now,breakAt:result?.breakAt??null,breakSource:result?.breakSource??null,alerts,news,
    newsSources:sources.flatMap(s=>s?[s.source]:[]),oil,odds,opens:openings(now)}
}
