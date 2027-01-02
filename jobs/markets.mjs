import { loadInterest, loadDepth, pairedInterest, venueEstimate } from './interest.mjs'
import { coins, H, M as MIN, D as DAY, span as duration } from '../site/config.js'
import { percentile as ratioRank } from '../site/rules.js'
import {
  binance, okx, gate, hyperliquid, coinMetrics, cftc, fed, bls, nyFed, census, deribit, alternative,
  firstLive, permitted, request, json, bar, binanceBars, binancePrice, comparePrice, usdt
} from '../site/venues.js'
export {request}
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync, inflateSync, crc32 } from 'node:zlib'
import { setTimeout as pause } from 'node:timers/promises'

const BIN = '币安归档', REST = '币安合约', OKX = 'OKX 换算'
const startDay = t => Math.floor(t / DAY) * DAY
const dayText = t => new Date(t).toISOString().slice(0, 10)
const cache = join(tmpdir(), 'market-dashboard-archives')

export async function mapLimit(list, limit, fn) {
  const output = []
  let next = 0
  await Promise.all(Array.from({length: Math.min(limit, list.length)}, async () => {
    while (next < list.length) {
      const i = next++
      output[i] = await fn(list[i], i)
    }
  }))
  return output
}

const unique = list => [...new Map(list.map(x => [x.t, x])).values()].sort((a,b) => a.t - b.t)
const sequence = (start, end, step) => Array.from({length: Math.max(0, Math.ceil((end - start) / step))}, (_,i) => start + i * step)

// 归档仅含一个 CSV。只在内存解压，检查长度和 CRC，绝不使用远端文件名写路径。
export function unzip(buf, maxOutputLength = 32_000_000) {
  buf = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  const end = buf.lastIndexOf(Buffer.from([80,75,5,6]))
  if (end < 0 || buf.readUInt32LE() !== 0x04034b50 || buf.readUInt16LE(end+10) !== 1) throw Error('归档格式异常')
  const dir = buf.readUInt32LE(end+16)
  const start = 30 + buf.readUInt16LE(26) + buf.readUInt16LE(28)
  if (buf.readUInt32LE(dir+24) > maxOutputLength) throw Error('归档过大')
  const raw = buf.subarray(start, start + buf.readUInt32LE(dir+20))
  const csv = buf.readUInt16LE(8) === 0 ? raw : inflateRawSync(raw, {maxOutputLength})
  if (crc32(csv) !== buf.readUInt32LE(dir+16) || csv.length !== buf.readUInt32LE(dir+24)) throw Error('归档校验失败')
  return csv.toString('utf8')
}

// 按币种和日/月读取，metrics 与 K 线始终独立。仅缓存已经发布且校验通过的币安文件。
async function archive(symbol, stamp, interval) {
  const monthly = stamp.length === 7
  const start = Date.parse(stamp)
  const end = monthly ? Date.UTC(new Date(start).getUTCFullYear(), new Date(start).getUTCMonth()+1, 1) : start + DAY
  permitted(start, end)
  if (!/^[A-Z0-9]{2,15}$/.test(symbol) || dayText(start).slice(0,monthly?7:10) !== stamp ||
      !(interval in duration || interval === 'metrics')) throw Error('不支持的归档参数')
  const url=binance(symbol).archive(stamp,interval)
  const path=join(cache,url.split('/').at(-1))
  let csv
  try { csv = unzip(await readFile(path)) } catch {
    const bytes = Buffer.from(await (await request(url)).arrayBuffer())
    csv = unzip(bytes)
    await mkdir(cache, {recursive:true, mode:0o700})
    await writeFile(path, bytes, {mode:0o600})
  }
  const rows = csv.trim().split(/\r?\n/).map(line => {
    if (!/^\d/.test(line)) return
    const cols = line.split(',')
    if (interval !== 'metrics') return bar(cols, BIN)
    const t = Date.parse(cols[0].replace(' ', 'T')+'Z')
    const oi = Number(cols[2]), ratio = Number(cols[6])
    return {t, oi: oi > 0 ? oi : null, ratio: ratio > 0 ? ratio : null}
  }).filter(x => x && x.t >= start && x.t < end)
  if (!rows.length) throw Error('无有效归档行')
  return unique(rows)
}

export function archiveDay(symbol, day, interval = '1m') {
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) throw Error('请选择 UTC 日期')
  return archive(symbol, day, interval)
}

export function aggregate(bars, step, base = H) {
  const groups = new Map()
  for (const b of bars) {
    const t = Math.floor(b.t/step) * step
    if (!groups.has(t)) groups.set(t, [])
    groups.get(t).push(b)
  }
  const out = []
  for (const [t, g] of groups) {
    if (g.length !== step / base || g.some((b,i)=>b.t !== t + i * base)) continue
    const sources = g.map(b => b.source)
    out.push({t, o:g[0].o, h:Math.max(...g.map(b=>b.h)), l:Math.min(...g.map(b=>b.l)), c:g.at(-1).c,
      v:g.reduce((sum,b)=>sum + b.v, 0), source:sources.includes(OKX)?OKX:sources.includes(REST)?REST:BIN})
  }
  return out
}

// 用已结束月份整包和日包拼出预热，避免下载回放日之后的价格。
export async function archivedRange(symbol, interval, start, end) {
  permitted(start, end)
  const stamps = []
  for (let t=startDay(start); t<end;) {
    const day = dayText(t)
    const nextMonth = Date.UTC(new Date(t).getUTCFullYear(),new Date(t).getUTCMonth()+1,1)
    if (interval !== 'metrics' && day.endsWith('-01') && nextMonth<=end) {
      stamps.push(day.slice(0,7))
      t=nextMonth
    } else {
      stamps.push(day)
      t+=DAY
    }
  }
  const rows = await mapLimit(stamps, 5, async d => {
    try { return await archive(symbol, d, interval) } catch {
      // 月初月包常晚于日包。只按需回补上个月的每日文件。
      if (d.length!==7) return []
      const date=new Date(d)
      const nextMonth=Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,1)
      const parts=await mapLimit(sequence(+date,nextMonth,DAY),2,t=>archive(symbol,dayText(t),interval).catch(()=>[]))
      return parts.flat()
    }
  })
  return unique(rows.flat().filter(x=>x.t>=start && x.t<end))
}

export async function replayInputs(symbol, day) {
  if (!['2020-03-12','2024-08-05'].includes(day)) throw Error('未指定的回放日')
  const start = Date.parse(day)
  const early = day === '2020-03-12'
  const month = Date.parse(day.slice(0,7)+'-01')
  const warm = early ? Date.parse('2020-01-01') : Date.parse('2024-06-01')
  const [minutes, hours, older, metrics, preArchive] = await Promise.all([
    archiveDay(symbol,day),
    archivedRange(symbol, '1h', warm, start),
    early ? [] : archivedRange(symbol,'1d', Date.parse('2024-01-01'), month),
    early ? [] : archivedRange(symbol,'metrics',start-31*DAY,start+DAY),
    // 公开归档始于 2020-01-01，之前按永续合约实际上市时点从 REST 补齐。
    early ? binanceBars(symbol,'1d',Date.parse('2019-08-01'),warm).catch(()=>[]) : []
  ])
  const daily = unique([...preArchive,...older,...aggregate(hours,DAY)])
  return {bars:{'1m':minutes,'1h':hours,'4h':aggregate(hours,4*H),'1d':daily},metrics}
}

async function ok(url) {
  const out = await json(url)
  if (out.code !== '0' || !Array.isArray(out.data)) throw Error('OKX 无数据')
  return out.data
}

const limitHour = now => Math.floor(now/H)*H
// 原始多空比仅在内存排序，带出最近 720 个整点的百分位及来源。
function percentile(rows, now, source) {
  const points = unique(rows.filter(x=>x.t<=now && x.t%H===0 && x.value>0 && Number.isFinite(x.value))).slice(-720)
  if (points.length !== 720 || points[719].t - points[0].t !== 719*H || now - points[719].t >= 8*H)
    throw Error('多空人数样本不足')
  return {r:ratioRank(points.map(p=>p.value)),
    ratioTime:points[719].t, ratioSource:source}
}

export async function ratioAt(symbol, now = Date.now(), sharedStats) {
  permitted(limitHour(now)-820*H, now+1)
  try {
    const points = []
    let end = limitHour(now)+1
    for (let page=0; page<8; page++) {
      if (page) await pause(415) // 每合约最多 5 次/2 秒
      const data=await ok(okx(symbol).accounts(end))
      if (!data.length) break
      for (const [t,v] of data) points.push({t:+t,value:+v})
      const prev = Math.min(...data.map(r=>+r[0]))
      if (!(prev<end)) break
      end=prev-1
    }
    return percentile(points,now,'OKX')
  } catch {
    try {
      return percentile((await (sharedStats??json(gate(symbol).accounts))).map(row=>({t:row.time*1000,value:+row.lsr_account})),now,'Gate')
    } catch {
      return {r:null, ratioTime:null, ratioSource:null}
    }
  }
}

function streamPrice(symbol) {
  return new Promise((resolve,reject) => {
    const socket = new WebSocket(binance(symbol).trade)
    const timer = setTimeout(()=>finish(null),4500)
    function finish(tick) {
      clearTimeout(timer)
      socket.onmessage = socket.onerror = socket.onclose = null
      socket.close()
      if (tick) resolve(tick)
      else reject(Error('币安推送未返回成交'))
    }
    socket.onmessage = event => {
      let x
      try { x = JSON.parse(event.data) } catch { return }
      if (x.e==='aggTrade' && x.s===symbol+'USDT' && +x.p>0 && x.T>0)
        finish({source:'币安推送',price:+x.p,time:+x.T})
    }
    socket.onerror = socket.onclose = () => finish(null)
  })
}

async function checkedPrice(symbol) {
  const recent=row=>row?.price>0 && Number.isFinite(row.price) && row.time>Date.now()-MIN && row.time<=Date.now()+30000
  let tick=await streamPrice(symbol).catch(()=>null)
  if (!recent(tick)) tick=await binancePrice(symbol).catch(()=>null)
  if (!recent(tick)) return {tick:null,spread:null}
  const other=await comparePrice(symbol).catch(()=>null)
  const spread=recent(other)&&Math.abs(other.time-tick.time)<15000?Math.abs(tick.price-other.price)/tick.price:null
  return {tick,spread}
}

async function okxBars(symbol, interval, start, end, mark=false) {
  permitted(start,end)
  const size = duration[interval], out = []
  let after = end
  const name = {'1h':'1H','1m':'1m'}[interval]
  while (after > start) {
    const n = Math.min(mark?100:300,Math.ceil((after-start)/size))
    const rows=await ok(okx(symbol).candles(name,n,after,mark))
    if (!rows.length) break
    for (const row of rows) {
      if (+row[mark?5:8] !== 1) continue
      const b=mark?{t:+row[0],h:+row[2],l:+row[3]}:bar(row,OKX)
      if (b && b.t>=start && b.t+size<=end) out.push(b)
    }
    const cursor = Math.min(...rows.map(r=>+r[0]))
    if (!(cursor<after)) break
    after=cursor
    if (after>start) await pause(mark?430:220)
  }
  return unique(out)
}

// 触及清算线看同所标记价。只保留本轮内存中的已收盘极值，不用成交价填缺口。
async function markRanges(kind,symbol,interval,start,end){
  permitted(start,end)
  const step=duration[interval]
  let rows
  if(kind==='okx')rows=await okxBars(symbol,interval,start,end,true)
  if(kind==='gate'){
    const url=gate(symbol).marks(interval)+'&from='+start/1000+'&to='+(end/1000-1)
    rows=(await json(url)).map(r=>({t:r.t*1000,h:+r.h,l:+r.l}))
  }
  if(kind==='estimate'){
    const url=binance(symbol).klines(interval,start,end,true)
    rows=(await json(url)).map(r=>({t:+r[0],h:+r[2],l:+r[3]}))
  }
  return unique(rows.filter(b=>b.t>=start&&b.t+step<=end&&b.t%step===0&&b.l>0&&Number.isFinite(b.h)&&b.h>=b.l))
}

export async function venueRanges(symbol,end){
  const start=Math.max(firstLive,end-4*H)
  permitted(start,end)
  // Hyperliquid 的 candleSnapshot 是成交线。大户仓位等下一份清算价快照核对。
  return Object.fromEntries(await Promise.all(['estimate','gate','okx'].map(async kind=>
    [kind,await markRanges(kind,symbol,'1m',start,end).catch(()=>[])])))
}

// 最近共同小时的收盘价确定汇率，之前 7 天完整共同小时的成交额确定成交量换算。
export function conversion(binHours, okHours) {
  const oks = new Map(okHours.map(b=>[b.t,b]))
  const common = binHours.filter(b=>b.source!==OKX && oks.has(b.t)).slice(-168)
  if (common.length<168 || common.at(-1).t-common[0].t!==167*H) return null
  const last=common.at(-1)
  const volume=common.reduce((a,b)=>a+b.v,0)/common.reduce((a,b)=>a+oks.get(b.t).v,0)
  if (!(volume>0 && Number.isFinite(volume))) return null
  return {anchor:last.t, price:last.c/oks.get(last.t).c, volume}
}

function convertBars(input, factor) {
  const p = factor.price
  return input.map(b=>({t:b.t,o:b.o*p,h:b.h*p,l:b.l*p,c:b.c*p,v:b.v*factor.volume,source:OKX}))
}

async function fillRest(symbol, bars, interval, start, end) {
  const step = duration[interval]
  const have = new Set(bars.map(b=>b.t))
  const gaps=[]
  for (let t=start;t<end;t+=step) {
    if (have.has(t))continue
    if (gaps.at(-1)?.to===t)gaps.at(-1).to=t+step
    else gaps.push({from:t,to:t+step})
  }
  if (!gaps.length)return bars
  const extra=await mapLimit(gaps,2,gap=>binanceBars(symbol,interval,gap.from,gap.to).catch(()=>[]))
  return unique([...extra.flat(),...bars])
}

// https://www.okx.com/docs-v5/en/#trading-statistics-rest-api-get-contract-open-interest-history
async function okInterest(symbol,start,end){
  const rows=[]
  for(let cursor=end;cursor>start;){
    if(rows.length)await pause(420)
    const url=okx(symbol).interest(cursor,Math.min(100,(cursor-start)/H))
    const data=(await ok(url).catch(()=>[])).filter(row=>Array.isArray(row)&&Number.isSafeInteger(+row[0])&&+row[0]%H===0)
    if(!data.length)break
    const earlier=Math.min(...data.map(row=>+row[0]))
    if(!(earlier<cursor))break
    for(const [t,,amount] of data)if(+t>=start&&+t<cursor)rows.push({t:+t,oi:+amount})
    cursor=earlier
  }
  return rows
}

// https://www.gate.com/docs/developers/apiv4/en/futures/
function externalHours(symbol,start,end) {
  permitted(start,end)
  if(start<firstLive||end-start>1000*H)throw Error('只读允许的最近持仓窗口')
  const g=gate(symbol)
  const safe=p=>p.catch(()=>[])
  const stats=safe(json(g.stats(start,end))).then(v=>Array.isArray(v)?v.filter(Boolean):[])
  const spec=safe(json(g.contract))
  const gateBars=safe(json(g.candles+'&from='+start/1000+'&to='+(end/1000-1)))
  const okHours=safe(okxBars(symbol,'1h',start,end))
  const at=Promise.all([okHours,okInterest(symbol,start,end),stats,spec,gateBars,
    safe(markRanges('okx',symbol,'1h',start,end)),safe(markRanges('gate',symbol,'1h',start,end))]
  ).then(([oh,oi,gs,gc,gb,om,gm])=>{
    const candles=Array.isArray(gb)?gb.filter(Boolean).map(r=>({t:r.t*1000,h:+r.h,l:+r.l,c:+r.c})):[]
    const unit=gc?.name===symbol+'_USDT'?+gc.quanto_multiplier:null
    const samples=unit>0?gs.map(r=>({t:r.time*1000,oi:+r.open_interest*unit})):[]
    return now=>({
      okx:pairedInterest('okx','OKX 永续',oh,oi,now,om),
      gate:pairedInterest('gate','Gate 永续',candles,samples,now,gm)
    })
  })
  return {stats,okHours,at}
}

export async function historicalInterest(symbol,from,through){
  const start=limitHour(from)-722*H, end=limitHour(through)
  if(through<from)throw Error('回放区间错误')
  const estimate=await externalHours(symbol,start,end).at
  return now=>{
    if(now<from||now>=end+H)throw Error('超出回放时段')
    return estimate(now)
  }
}

const factors=new WeakMap()
async function history(symbol, now, from, prior, external=externalHours(symbol,limitHour(now)-722*H,limitHour(now))) {
  const end = Math.floor(now/MIN)*MIN, hourEnd=limitHour(now), today=startDay(now)
  const start=Math.max(firstLive, Math.floor(from/MIN)*MIN)
  // 缺跑多日时，最早待回放的时刻也必须有足够的收盘和持仓预热。
  const dayStart=Math.max(firstLive,startDay(start)-365*DAY)
  const hourStart=Math.max(firstLive,startDay(start)-32*DAY)
  const [dailies, archiveHours, archiveMinutes, metrics] = await Promise.all([
    archivedRange(symbol,'1d',dayStart,today),
    archivedRange(symbol,'1h',hourStart,today),
    start<today?archivedRange(symbol,'1m',start,today):[],
    archivedRange(symbol,'metrics',hourStart,today)
  ])
  const trusted=(kind,since)=> (prior?.bars?.[kind]??[]).filter(b=>b.t>=since && [REST,BIN].includes(b.source))
  // 最新归档覆盖前一轮的临时 REST / 换算。先补币安合约，仍然缺才换算。
  let [days,hours,minutes]=await Promise.all([
    fillRest(symbol,unique([...trusted('1d',dayStart),...dailies]),'1d',dayStart,today),
    fillRest(symbol,unique([...trusted('1h',hourStart),...archiveHours]),'1h',hourStart,hourEnd),
    fillRest(symbol,unique([...trusted('1m',start),...archiveMinutes]),'1m',start,end)
  ])
  const warnings=[]
  let anchor=null, factor=null
  if (hours.length < (hourEnd-hourStart)/H || minutes.length < (end-start)/MIN) {
    try {
      const have = new Set(hours.map(b=>b.t))
      const firstGap=sequence(hourStart,hourEnd,H).find(t=>!have.has(t))??hourEnd
      const overlap=Math.max(firstLive,Math.min(firstGap,hours.at(-1)?.t??hourEnd)-168*H)
      let okHours=(await external.okHours).filter(r=>r.t>=overlap)
      if(!okHours.length||okHours[0].t>overlap)
        okHours=[...await okxBars(symbol,'1h',overlap,okHours[0]?.t??hourEnd),...okHours]
      factor=conversion(hours,okHours)
      if (!factor) throw Error('缺共同小时')
      anchor=factor.anchor
      hours=unique([...convertBars(okHours,factor).filter(b=>b.t>=hourStart),...hours])
      if (minutes.length<(end-start)/MIN) {
        const done=new Set(minutes.map(b=>b.t))
        const missing=sequence(start,end,MIN).filter(t=>!done.has(t))
        const okMinutes=await okxBars(symbol,'1m',missing[0],missing.at(-1)+MIN)
        minutes=unique([...convertBars(okMinutes,factor),...minutes])
      }
    } catch { warnings.push('OKX 换算没取到') }
  }
  hours=unique([...aggregate(minutes,H,MIN),...hours])
  days=unique([...aggregate(hours,DAY),...days]).filter(b=>b.t>=dayStart)
  const bars={'1m':minutes,'15m':aggregate(minutes,15*MIN,MIN),'1h':hours,'4h':aggregate(hours,4*H),'1d':days}
  if (factor) factors.set(bars,factor)
  const [oi,marks]=await Promise.all([loadInterest(symbol,hours.filter(b=>b.source!==OKX),now,prior?.oiSamples,metrics),
    markRanges('estimate',symbol,'1h',Math.max(firstLive,hourEnd-720*H),hourEnd).catch(()=>[])])
  if (minutes.length<(end-start)/MIN) warnings.push('分钟线有缺口')
  if (anchor) warnings.push('缺少的币安 K 线按 OKX 换算')
  const interests={binance:venueEstimate('estimate',oi.oiSource,oi,now,marks),...(await external.at)(now)}
  for(const x of Object.values(interests))if(!x.ready)warnings.push(x.source+(x.markGap?'小时标记价有缺口，停算':x.time?'持仓旧了或有缺口，停算':'持仓没取到，停算'))
  return {bars,warnings,anchor,...oi,interests}
}

// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals
export function hyperInfo(body,opts={}) {
  return json(hyperliquid().info,{...opts,method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
}

const numeric=v=>v==null||String(v).trim()===''?NaN:Number(v)
async function hyperFunding() {
  const [meta,stats] = await hyperInfo({type:'metaAndAssetCtxs'})
  return {time:Date.now(),rates:Object.fromEntries(meta.universe.map((p,i)=>[p.name,numeric(stats[i]?.funding)]))}
}

export async function fundingFor(symbol, hl) {
  const [r]=await ok(okx(symbol).funding).catch(()=>[])
  const hourRate=hl?.rates?.[symbol]
  const hours=(+r?.nextFundingTime- +r?.fundingTime)/H
  const okRate=hours>0 ? numeric(r.fundingRate)*8/hours : null
  const hlTime=Number.isFinite(hourRate)&&hl.time>0?hl.time:null
  const okxTime=Number.isFinite(okRate)&&+r.ts>0?+r.ts:null
  if(!hlTime&&!okxTime)return null
  // 只输出统一按八小时计的派生值和时间。OKX 单源可用时只给出方向。
  const rate=hlTime?(okxTime ? (okRate+8*hourRate)/2 : 8*hourRate):null
  return {time:Math.min(...[hlTime,okxTime].filter(Boolean)),okxTime,hlTime,rate,sign:Math.sign(rate??okRate),
    source:[okxTime?'OKX':'',hlTime?'Hyperliquid':''].filter(Boolean).join('、')}
}

async function gateLiquidations(symbol, end) {
  const api=gate(symbol)
  const multiplier=+(await json(api.contract)).quanto_multiplier
  if (!(multiplier>0)) throw Error('缺少合约面值')
  const hours=await mapLimit(sequence(end-DAY,end,H),2,async t=>{
    const out=[]
    for (let offset=0; ; offset+=1000) {
      const orders=await json(api.liquidations(t,offset))
      if (!Array.isArray(orders) || offset>=50_000) throw Error('缺少逐笔强平')
      for (const row of orders) {
        const price=+row.fill_price
        const size=Math.abs(+row.order_size)
        if (!(price>0 && size>0 && row.time>0) || !Number.isFinite(price*size*multiplier))throw Error('Gate 强平记录缺字段')
        if (row.time*1000<t || row.time*1000>=t+H) continue
        out.push({price,usd:price*size*multiplier,side:+row.order_size>0?1:-1})
      }
      if (orders.length<1000) return out
    }
  })
  return hours.flat()
}

async function okLiquidations(symbol, end) {
  const api=okx(symbol)
  const [spec]=await ok(api.contract)
  if (!(+spec?.ctVal>0) || spec.ctValCcy!==symbol) throw Error('未知面值')
  const out=[]
  let after=end
  for (let i=0; i<160; i++) {
    if (i) await pause(415)
    const page=await ok(api.liquidations(after))
    const rows=page.filter(x=>x.instId===api.id).flatMap(x=>x.details)
    if (!rows.length) return out
    for (const x of rows) {
      const t=+x.ts
      if (!(t>0 && +x.bkPx>0 && +x.sz>0) || !Number.isFinite(x.bkPx*x.sz*spec.ctVal))throw Error('OKX 强平记录缺字段')
      if (t<end-DAY || t>=end)continue
      if (x.side!=='sell'&&x.side!=='buy')throw Error('OKX 强平方向缺失')
      out.push({price:+x.bkPx,usd:+x.sz * +spec.ctVal * +x.bkPx,side:x.side==='sell'?-1:1})
    }
    const oldest=Math.min(...rows.map(x=>+x.ts))
    if (oldest<=end-DAY || rows.length<100) return out
    if (!(oldest<after)) break
    after=oldest
  }
  throw Error('未取满完整一天的强平记录')
}

// 两家按各自公布的价格分档，只用于回顾。任何一方缺失都不会被写成零。
function liquidationTotals(orders) {
  if (!orders) return null
  const bins=new Map()
  let long=0,short=0
  for (const p of orders) {
    if (p.side===-1) long+=p.usd
    else short+=p.usd
    const level=Math.floor(Math.log(p.price)*1000)
    const key=p.side+'/'+level
    const bin=bins.get(key)??{side:p.side,price:Math.exp((level+.5)/1000),usd:0}
    bin.usd+=p.usd
    bins.set(key,bin)
  }
  return {long,short,points:[...bins.values()].sort((a,b)=>a.price-b.price)}
}

async function liquidations(symbol, now) {
  const time=Math.floor(now/1000)*1000
  const [gate,okx]=await Promise.all([
    gateLiquidations(symbol,time).then(liquidationTotals).catch(()=>null),
    okLiquidations(symbol,time).then(liquidationTotals).catch(()=>null)
  ])
  if (!gate&&!okx) return null
  const source=[gate?'Gate 成交价':'Gate 没取到',okx?'OKX 破产价':'OKX 没取到','不含币安'].join('、')
  return {time,source,value:{gate,okx}}
}

// 跨币种共用同一个资产指标请求、同一份持仓报告。直接按官方字段选取最新一期。
function mvrv(symbol, response) {
  if (!Array.isArray(response?.data))return null
  const row=response.data.filter(x=>x?.asset===symbol.toLowerCase() && +x.CapMVRVCur>0)
    .sort((a,b)=>Date.parse(b.time)-Date.parse(a.time))[0]
  const time=Date.parse(row?.time)
  return time?{time,source:'Coin Metrics',value:+row.CapMVRVCur}:null
}

function cme(symbol, rows, codes) {
  if (!Array.isArray(rows))return null
  const row=rows.find(x=>x?.cftc_contract_market_code===codes[symbol])
  const reportDate=String(row?.report_date_as_yyyy_mm_dd??'').slice(0,10)
  if (!reportDate || !(+row.open_interest_all>0) || !Number.isFinite(Date.parse(reportDate))) return null
  const net=numeric(row.lev_money_positions_long)-numeric(row.lev_money_positions_short)
  const value='总持仓 '+(+row.open_interest_all).toLocaleString('en-US')+' 张'+
    (Number.isFinite(net)?'，杠杆基金净'+(net<0?'空':'多')+' '+Math.abs(net).toLocaleString('en-US')+' 张':'')
  return {reportDate,time:Date.parse(reportDate),source:'CFTC · CME 标准合约',value}
}

async function fear() {
  const [item]=(await json(alternative())).data
  if (item.timestamp>0 && numeric(item.value)>=0 && +item.value<=100)
    return {time:item.timestamp*1000,source:'Alternative.me',value:+item.value}
  return null
}

const months='jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')
const nyClock=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',
  year:'numeric',month:'numeric',day:'numeric',hour:'numeric',minute:'numeric',hourCycle:'h23'})
export function eastern(y,m,d,h,min=0) {
  // 先按纽约标准时估计，再比对当地完整年月日和时分，不能只减小时。
  const local=Date.UTC(y,m,d,h,min)
  let candidate=local+5*H
  for(let i=0;i<2;i++){
    const p=Object.fromEntries(nyClock.formatToParts(candidate).map(x=>[x.type,+x.value]))
    const delta=local-Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute)
    if(!delta)break
    candidate+=delta
  }
  return candidate
}

async function fedDates(now) {
  const html=await (await request(fed())).text()
  const events=[]
  for (const section of html.split(/(?=\d{4} FOMC Meetings)/)) {
    const year=+section.slice(0,4)
    if (!year || year<new Date(now).getUTCFullYear()) continue
    for (const [,m,d] of section.matchAll(/fomc-meeting__month[^>]*>\s*<strong>([^<]+)<\/strong>[\s\S]{0,220}?fomc-meeting__date[^>]*>\s*([\d-]+)/g)) {
      const month=months.indexOf(m.split('/').at(-1).slice(0,3).toLowerCase())
      const date=+d.split('-').at(-1)
      if (month>=0 && date) events.push({time:eastern(year,month,date,14,0),name:'美联储议息会议结束'})
    }
  }
  if (!events.length) throw Error('未读到会议日历')
  return events
}

// 联邦发布日历是带表格标签的 PDF。只接受可验证的年份、列次序与两组完整的月份。
export function federalReleaseDates(bytes, year) {
  const pdf=Buffer.from(bytes).toString('latin1')
  if (!pdf.startsWith('%PDF-') || pdf.length>3_000_000) throw Error('联邦发布日历格式异常')
  for (const block of pdf.matchAll(/stream\r?\n([\s\S]*?)\r?\n?endstream/g)) {
    let parts
    try { parts=inflateSync(Buffer.from(block[1],'latin1'),{maxOutputLength:200_000}).toString('latin1') }
    catch { continue }
    if (!parts.includes('/TD ')) continue
    const cells=parts.split(/\/T[HD] /).map(cell=>
      Array.from(cell.matchAll(/\(((?:\\.|[^()])*)\)/g),m=>m[1]).join('').replace(/\s/g,''))
    if (!cells[0].includes('INDICATORSFOR'+year) || !cells.includes('BUREAUOFLABORSTATISTICS') ||
      !cells.join('').includes('JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC')) continue
    const events=[]
    for (const [key,name] of [['EmploymentSituation','美国非农'],['ConsumerPriceIndex','美国 CPI']]) {
      const index=cells.findIndex(x=>x.includes(key))
      if (index<0) continue
      for (let m=0;m<12;m++) {
        const d=+cells[index+1+m]
        if (Number.isInteger(d) && d>0 && new Date(Date.UTC(year,m,d)).getUTCMonth()===m)
          events.push({time:eastern(year,m,d,8,30),name})
      }
    }
    if (events.length===24) return events
  }
  throw Error('联邦发布日历未核实')
}

async function blsDates(now) {
  try {
    const ics=await (await request(bls())).text()
    const events=[]
    for (const block of ics.split('BEGIN:VEVENT').slice(1)) {
      const name=/SUMMARY:.*Employment Situation/i.test(block)?'美国非农':/SUMMARY:.*Consumer Price Index/i.test(block)?'美国 CPI':''
      const d=block.match(/DTSTART[^:]*:(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)\d\d(Z?)/)
      if (name&&d) events.push({time:(d[6]?Date.UTC:eastern)(+d[1],d[2]-1,+d[3],+d[4],+d[5]),name})
    }
    if (events.some(x=>x.time>=now)) return {events,source:'BLS'}
  } catch {}
  const calendar = [...new Set([dayText(now).slice(0,7),dayText(now+7*DAY).slice(0,7)])]
  const events=[], sources=new Set(), annuals=new Map()
  for (const stamp of calendar) {
    const date=new Date(stamp), m=date.getUTCMonth(), year=date.getUTCFullYear()
    const path=nyFed(stamp)
    const html=await request(path).then(r=>r.text()).catch(()=>'')
    const items=[]
    for (const cell of html.split('</td>')) {
      const d=cell.match(/<div>\s*(\d\d)\b/)?.[1]
      if (!d) continue
      for (const [,title,h,min] of cell.matchAll(/>(Employment Situation|Consumer Price Index)<\/a><br\s*\/>\((\d\d):(\d\d)\)/g)) {
        items.push({time:eastern(year,m,+d,+h,+min),name:title.startsWith('Employment')?'美国非农':'美国 CPI'})
      }
    }
    if (new Set(items.map(x=>x.name)).size===2) {
      events.push(...items)
      sources.add('纽约联储')
    } else {
      if(!annuals.has(year))annuals.set(year,federalReleaseDates(await (await request(census(year))).arrayBuffer(),year))
      const annual=annuals.get(year)
      events.push(...annual.filter(e=>new Date(e.time).getUTCMonth()===m))
      sources.add('美国人口普查局联邦发布日历')
    }
  }
  return {events,source:[...sources].join('、')}
}

async function expiries(symbol) {
  const data=await json(deribit(symbol))
  const dates=new Set()
  for (const label of data.result[symbol.toLowerCase()].option) {
    // Deribit 仅返回日期时表示 08:00 UTC 到期，其他时刻带小时和分钟。
    const m=label.match(/^(\d{1,2})([A-Z]{3})(\d\d)(?:[-_](\d\d):?(\d\d))?$/)
    if (!m) continue
    const month=months.indexOf(m[2].toLowerCase())
    if (month<0)continue
    const t=Date.UTC(2000+Number(m[3]),month,+m[1],+(m[4]??8),+(m[5]??0))
    if (new Date(t).getUTCDay()===5) dates.add(t)
  }
  if (!dates.size)throw Error('未取到期权到期日')
  return [...dates].map(time=>({time,name:symbol+' 期权到期'}))
}

function eventsFor(now, fed, bls, options) {
  if (!fed&&!bls&&!options) return null
  const source=[fed?'美联储':'联储会议没取到',bls?.source??'非农和 CPI 没取到',options?'Deribit':'期权到期没取到'].join('、')
  const value=[...(fed??[]),...(bls?.events??[]),...(options??[])].filter(e=>e.time>now&&e.time<=now+7*DAY).sort((a,b)=>a.time-b.time)
  return {source,time:now,value}
}

export async function collectMarkets({now=Date.now(), previous={}, from=now-2*DAY}={}) {
  if (now<firstLive || from<firstLive || from>=now) throw new RangeError('采集仅支持 2026-03-01 以后的实时数据')
  const symbols=Object.keys(coins)
  const safe=p=>p.catch(()=>null)
  const hl=safe(hyperFunding()), fearIndex=safe(fear()), fed=safe(fedDates(now)), bls=safe(blsDates(now))
  const report=cftc(now)
  const weekly=safe(json(report.url)), multiples=safe(json(coinMetrics(now)))
  const results=await Promise.all(symbols.map(async symbol=>{
    const prior=previous?.[symbol]
    const external=externalHours(symbol,limitHour(now)-722*H,limitHour(now))
    const [data,rank,funding,forced,options,depths]=await Promise.all([
      history(symbol, now, from, prior,external),ratioAt(symbol,now,external.stats),hl.then(x=>safe(fundingFor(symbol,x))),
      safe(liquidations(symbol,now)),safe(expiries(symbol)),safe(loadDepth(symbol))
    ])
    if (rank.r===null && prior?.ratioTime>now-8*H && Number.isFinite(prior.r)) {
      Object.assign(rank,{r:prior.r,ratioTime:prior.ratioTime,ratioSource:prior.ratioSource})
      data.warnings.push('多空人数暂用上次快照')
    }
    if (rank.r===null) data.warnings.push('缺多空人数，中层用乙')
    const extras={mvrv:mvrv(symbol,await multiples),cme:cme(symbol,await weekly,report.codes),
      fear:await fearIndex,liquidations:forced,events:eventsFor(now,await fed,await bls,options)}
    return {symbol,...data,...rank,funding,extras,depths}
  }))
  const markets={}
  for (const m of results) {
    // 旧版快照可能用换算收盘价回退；升级后只继承可核实的币安成交价。
    const old=previous?.[m.symbol]
    const prior=['币安推送','币安合约','币安永续'].includes(old?.source)?old:null
    markets[m.symbol]={...m,price:prior?.price??null,time:prior?.time??null,source:prior?.source??null}
  }
  return refreshMarkets(markets)
}

// 交易所时间可能已越过抓取历史时的最后一分钟。先补齐已收盘分钟再允许推进回放。
async function closeGap(m, target) {
  const current=m.bars['1m']
  const start=current.at(-1)?.t+MIN
  if (!(target>start)) return
  const factor=factors.get(m.bars)
  if (limitHour(start)===limitHour(target)) {
    let tail=await fillRest(m.symbol,[],'1m',start,target)
    if (factor && tail.length<(target-start)/MIN) {
      const ok=await okxBars(m.symbol,'1m',start,target).catch(()=>[])
      tail=unique([...convertBars(ok,factor),...tail])
    }
    if (tail.length===(target-start)/MIN) {
      current.push(...tail)
      m.bars['15m']=aggregate(current,15*MIN,MIN)
      return
    }
  }
  // 跨整点同时更新对应的收盘线、持仓和多空人数。可复用本轮已校验的归档。
  const [fresh,rank]=await Promise.all([
    history(m.symbol,target,current[0].t,m),
    limitHour(start)!==limitHour(target)?ratioAt(m.symbol,target):null
  ])
  if (fresh.bars['1m'].length>=current.length) {
    const {warnings,...rest}=fresh
    Object.assign(m,rest)
    m.warnings.push(...warnings)
    if (rank?.ratioTime) Object.assign(m,rank)
  }
  if (!(m.bars['1m'].at(-1)?.t+MIN>=target)) m.warnings.push('分钟线有缺口')
}

const quoteWarnings=['USDT 美元价没取到','USDT 偏离美元超过 1%','几家对不上','合约价差没取到','现价没取到']
export async function refreshMarkets(markets) {
  const live=Date.now()
  const dollar=usdt().catch(()=>null)
  await Promise.all(Object.keys(coins).map(async symbol=>{
    const m=markets[symbol]
    const {tick,spread}=await checkedPrice(symbol)
    const end=Math.floor((tick?.time??live)/MIN)*MIN
    const [,ranges]=await Promise.all([closeGap(m,end),venueRanges(symbol,end)])
    m.venueRanges=ranges
    m.stale=!tick || tick.time<=(m.time??0)
    if (!m.stale)Object.assign(m,tick)
    m.spread=spread
    m.usdt=await dollar
    const warnings=new Set(m.warnings.filter(x=>!quoteWarnings.includes(x)))
    if (!m.usdt) warnings.add(quoteWarnings[0])
    if (m.usdt && Math.abs(m.usdt.price-1)>.01) warnings.add(quoteWarnings[1])
    if (m.spread>.005) warnings.add(quoteWarnings[2])
    if (m.spread===null) warnings.add(quoteWarnings[3])
    if (m.stale) warnings.add(quoteWarnings[4])
    m.warnings=[...warnings]
  }))
  return markets
}
