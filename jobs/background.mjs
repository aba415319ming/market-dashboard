// 背景只用于展示。日值的 date 是来源所标的交易日，time 是核对时刻，不能当成发布时间。
import {H,D,jst,number} from '../site/config.js'
import {firstLive,permitted,request,json} from '../site/venues.js'

const day=t=>new Date(t).toISOString().slice(0,10)
const start=now=>Math.max(firstLive, Math.floor(now/D)*D-14*D)
const timeout=()=>({signal:AbortSignal.timeout(6000)})
const safe=p=>p.catch(()=>null)
const positive=n=>Number.isFinite(n)&&n>0
function dateInRange(date,now) {
  const t=Date.parse(date)
  return t>=start(now)&&t<=now&&day(t)===date
}
function daily(value,date,source,now,days=5) {
  if(!dateInRange(date,now))return null
  return {value,date,source,time:now,ttl:Math.max(0,Date.parse(date)+(days+1)*D-now)}
}

// https://home.treasury.gov/treasury-daily-interest-rate-xml-feed
async function treasury(now) {
  // 美东月初或休市日，最新一条可能还在上个月的文件中。
  const months=new Set([day(now),day(start(now))].map(s=>s.slice(0,7)))
  for(const month of months){
    const t=Date.parse(month+'-01')
    permitted(t,Date.UTC(new Date(t).getUTCFullYear(),new Date(t).getUTCMonth()+1,1))
    const url='https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value_month='+month.replace('-','')
    const xml=await safe(request(url,timeout()).then(r=>r.text()))
    if(!xml)continue
    let latest
    for(const [row] of xml.matchAll(/<entry\b[^>]*>[\s\S]*?<\/entry>/g)){
      const date=row.match(/<d:NEW_DATE\b[^>]*>(\d{4}-\d\d-\d\d)/)?.[1]
      const rate=Number(row.match(/<d:BC_10YEAR\b[^>]*>(-?[\d.]+)<\//)?.[1])
      if(dateInRange(date,now)&&Number.isFinite(rate)&&(!latest||date>latest.date))
        latest=daily(number(rate,2)+'%',date,'美国财政部',now)
    }
    if(latest)return latest
  }
}

// https://fred.stlouisfed.org/help/data/downloading/using-the-download-data-link/
async function brent(now) {
  const url='https://fred.stlouisfed.org/graph/fredgraph.csv?id=DCOILBRENTEU&cosd='+day(start(now))+'&coed='+day(now)
  const rows=(await (await request(url,timeout())).text()).trim().split(/\r?\n/)
  if(!rows.shift()?.endsWith(',DCOILBRENTEU'))return null
  for(const line of rows.reverse()){
    const [date,price]=line.split(',')
    if(dateInRange(date,now)&&positive(+price))return daily(number(+price,2)+' 美元/桶',date,'EIA · 圣路易斯联储',now,8)
  }
}

// https://data.ecb.europa.eu/help/api/data
async function yen(now) {
  const url='https://data-api.ecb.europa.eu/service/data/EXR/D.JPY+USD.EUR.SP00.A?startPeriod='+day(start(now))+'&endPeriod='+day(now)+'&format=csvdata'
  const rows=(await (await request(url,timeout())).text()).trim().split(/\r?\n/)
  const rates=new Map()
  for(const row of rows){
    const [,,currency,base,,,date,price]=row.split(',')
    if(!dateInRange(date,now)||!positive(+price)||base!=='EUR'||!['USD','JPY'].includes(currency))continue
    if(!rates.has(date))rates.set(date,{})
    rates.get(date)[currency]=+price
  }
  // 只有同一交易日的两腿都已公布才能换算。
  for(const date of [...rates.keys()].sort().reverse()){
    const {JPY,USD}=rates.get(date)
    if(JPY&&USD)return daily(number(JPY/USD,2)+' 日元',date,'欧洲央行交叉汇率',now)
  }
}

// https://www.boj.or.jp/about/calendar/
async function meeting(now) {
  const html=await (await request('https://www.boj.or.jp/about/calendar/',timeout())).text()
  const m=html.replace(/<[^>]*>/g,'').match(/次回政策委員会・金融政策決定会合の日程\s*(\d{4})年(\d+)月(\d+)日（.）、(?:(\d+)月)?(\d+)日/)
  if(!m)return null
  const [,year,month,from,month2,to]=m.map(Number)
  const first=Date.UTC(year,month-1,from)-9*H
  const end=Date.UTC(year,(month2||month)-1,to)-9*H+D
  if(!(first<=end-D&&end-first<=3*D&&end>now&&first<now+120*D))return null
  return {value:jst(first).slice(0,10)+' 至 '+jst(end-D).slice(5,10)+(first>now+7*D?'（七天外）':''),
    time:now,ttl:Math.min(D,end-now),source:'日本央行',eventAt:first}
}

// https://docs.coingecko.com/demo/reference/coins-categories
async function stablecoins(now) {
  const all=await safe(json('https://api.coingecko.com/api/v3/coins/categories',timeout()))
  const entry=Array.isArray(all)&&all.find(row=>row.id==='stablecoins')
  const time=Date.parse(entry?.updated_at)
  if(positive(entry?.market_cap)&&time>firstLive&&time<=now+60000)
    return {value:number(entry.market_cap/1e8,2)+' 亿美元',time,source:'CoinGecko',ttl:4*H}
  return chainTotal(now)
}

// https://defillama.com/stablecoins/chains
async function chainTotal(now) {
  const chains=await json('https://stablecoins.llama.fi/stablecoinchains',timeout())
  if(chains.some(c=>!c.totalCirculatingUSD))return null
  const amounts=chains.flatMap(x=>Object.values(x.totalCirculatingUSD))
  if(!amounts.length||!amounts.every(x=>Number.isFinite(x)&&x>=0))return null
  const usd=amounts.reduce((a,b)=>a+b,0)
  if(usd>0)return {value:number(usd/1e8,2)+' 亿美元',time:now,source:'DefiLlama 各链汇总',ttl:4*H}
}

// https://docs.cryptoetf.today/guide/mcp-server-for-ai-agents/
// 官方免密接口只返回最近 30 天。取逐基金表，以区分未报告和实际零流入。
async function etf(symbol,now) {
  if(now<firstLive+31*D)return null
  const r=await request('https://mcp.cryptoetf.today/mcp',{
    ...timeout(),method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_fund_flows',arguments:{asset:symbol.toLowerCase()}}})
  })
  const body=(await r.text()).trim()
  const envelope=JSON.parse(body.startsWith('{')?body:body.match(/^data: *(.*)$/m)?.[1])
  if(envelope.result?.isError)return null
  const data=JSON.parse(envelope.result.content[0].text)
  if(data.symbol!==symbol||data.windowDays!==30)return null
  let pending=false
  for(const row of data.days.slice().reverse()){
    if(!dateInRange(row.date,now))continue
    const n=row.totalUsdM
    const values=(row.funds??[]).map(x=>x.netFlowUsdM).filter(Number.isFinite)
    if(!Number.isFinite(n)||!values.length||n===0&&values.length!==row.funds.length){
      pending=true
      continue
    }
    const amount=Math.abs(n)>=100?number(n/100,3)+' 亿美元':number(n*100)+' 万美元'
    const value=(n>0?'+':'')+amount+(pending?'（最新日未报齐）':'（暂计）')
    return daily(value,row.date,'CryptoETF · 美国现货',now)
  }
}

// https://insights.deribit.com/education/maximum-pain-for-option-buyers-going-into-expiration/
function lowestPayout(contracts) {
  if(contracts.some(c=>!Number.isFinite(c.oi)||c.oi<0)||!contracts.some(c=>c.oi>0))return null
  const strikes=[...new Set(contracts.map(c=>c.price))].sort((a,b)=>a-b)
  let best=Infinity,first,last
  for(const strike of strikes){
    const cost=contracts.reduce((sum,c)=>sum+c.oi*Math.max(c.side*(strike-c.price),0),0)
    if(cost<best-1e-7){best=cost;first=last=strike}
    else if(Math.abs(cost-best)<=1e-7)last=strike
  }
  if(!first)return null
  return number(first)+(first===last?'':'–'+number(last))+' 美元'
}

// https://docs.deribit.com/api-reference/market-data/public-get_book_summary_by_currency
async function options(symbol,now) {
  const url='https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency='+symbol+'&kind=option'
  const {result}=await json(url,timeout())
  const groups=new Map(),seen=new Set()
  for(const row of result){
    const m=row.instrument_name?.match(/^(BTC|ETH)-(\d{1,2})([A-Z]{3})(\d\d)-(\d+(?:d\d+)?)-([CP])$/)
    if(!m||m[1]!==symbol)continue
    const month=['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'].indexOf(m[3])
    const expiry=Date.UTC(2000+Number(m[4]),month,+m[2],8)
    if(month<0||expiry<=now||new Date(expiry).getUTCDay()!==5)continue
    if(seen.has(row.instrument_name))continue
    seen.add(row.instrument_name)
    if(!groups.has(expiry))groups.set(expiry,[])
    groups.get(expiry).push({price:Number(m[5].replace('d','.')),side:m[6]==='C'?1:-1,oi:row.open_interest,time:row.creation_timestamp})
  }
  return [...groups.keys()].sort((a,b)=>a-b).slice(0,2).map(eventAt=>{
    const contracts=groups.get(eventAt)
    const time=Math.min(...contracts.map(c=>c.time))
    if(!(time>firstLive&&time<=now+60000)||contracts.some(c=>!positive(c.price)))return null
    return {time,eventAt,ttl:Math.min(2*H,eventAt-time),source:'Deribit',value:lowestPayout(contracts)}
  })
}

export async function collectBackground(now=Date.now()) {
  permitted(start(now),now+1)
  if(now<firstLive)throw Error('只取允许时段的背景数据')
  const names=['BTC','ETH']
  const [rate,oil,usd,boj,stables,...results]=await Promise.all([
    treasury(now),brent(now),yen(now),meeting(now),stablecoins(now),
    ...names.map(symbol=>etf(symbol,now)),...names.map(symbol=>options(symbol,now))
  ].map(safe))
  const field=(label,item,source)=>({label,...(item??{source,value:null,time:null,ttl:0})})
  const misc=[field('10 年期美债收益率',rate,'美国财政部'),field('布伦特原油现货',oil,'EIA · 圣路易斯联储'),
    field('1 美元兑日元',usd,'欧洲央行'),field('稳定币流通总市值',stables,'CoinGecko、DefiLlama'),
    ...names.map((s,i)=>field(s+' ETF 每日净流入',results[i],'CryptoETF · 美国现货'))]
  return Object.fromEntries(names.map((s,i)=>{
    const pain=results[i+names.length]
    const events=[field('日本央行下次会议',boj,'日本央行'),...[0,1].map(k=>{
      const row=pain?.[k]
      const label=row?jst(row.eventAt).slice(5)+(row.eventAt>now+7*D?'（七天外）':''):'第 '+(k+1)+' 个周五'
      return field(s+' '+label+' 到期最大痛点',row,'Deribit')
    })]
    return [s,{events,misc}]
  }))
}
