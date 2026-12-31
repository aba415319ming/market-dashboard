import { coins, H, M as MIN, D as DAY, span as duration } from '../site/config.js'
import { percentile as ratioRank } from '../site/rules.js'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync, inflateSync, crc32 } from 'node:zlib'
import { setTimeout as pause } from 'node:timers/promises'

const FAPI = 'https://fapi.binance.com/fapi'
const BIN = '币安归档', REST = '币安合约', OKX = 'OKX 换算'
const startDay = t => Math.floor(t / DAY) * DAY
const dayText = t => new Date(t).toISOString().slice(0, 10)
const firstLive = Date.parse('2026-03-01')
const cache = join(tmpdir(), 'market-dashboard-archives')
const blocked = [['2022-08-25','2023-01-06'], ['2025-06-28','2026-03-01']].map(xs => xs.map(Date.parse))

function permitted(a, b) {
  if (!(b > a) || blocked.some(([lo, hi]) => a < hi && b > lo)) throw new RangeError('拒绝请求受限日期')
}

async function request(url, opts = {}) {
  const response = await fetch(url, {signal: AbortSignal.timeout(12500), ...opts})
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('HTTP ' + response.status)
  }
  return response
}

async function json(url, options) {
  return (await request(url, options)).json()
}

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
export function unzip(buf, maxOutputLength = 16_000_000) {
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

function bar(row, source) {
  const [t,o,h,l,c] = row.slice(0,5).map(Number)
  const v = Number(row[7])
  if (Number.isSafeInteger(t) && l > 0 && h >= Math.max(o,c) && l <= Math.min(o,c) && v >= 0 && Number.isFinite(v+h))
    return {t,o,h,l,c,v,source}
}

// 按币种和日/月读取，metrics 与 K 线始终独立。仅缓存已经发布且校验通过的币安文件。
async function archive(symbol, stamp, interval) {
  const monthly = stamp.length === 7
  const start = Date.parse(stamp)
  const end = monthly ? Date.UTC(new Date(start).getUTCFullYear(), new Date(start).getUTCMonth()+1, 1) : start + DAY
  permitted(start, end)
  if (!/^[A-Z0-9]{2,15}$/.test(symbol) || dayText(start).slice(0,monthly?7:10) !== stamp ||
      !(interval in duration || interval === 'metrics')) throw Error('不支持的归档参数')
  const pair = symbol + 'USDT'
  const file = pair + '-' + interval + '-' + stamp + '.zip'
  const url = 'https://data.binance.vision/data/futures/um/' + (monthly?'monthly/':'daily/') +
    (interval === 'metrics' ? 'metrics/' : 'klines/') + pair + '/' + (interval === 'metrics'?'': interval+'/') + file
  const path = join(cache, file)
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

async function fapiBars(symbol, interval, start, end) {
  permitted(start, end)
  const out = []
  const step = duration[interval]
  for (const a of sequence(start, end, 1000*step)) {
    const b = Math.min(end, a+1000*step)
    const rows = await json(FAPI+'/v1/klines?symbol='+symbol+'USDT&interval='+interval+'&limit=1000&startTime='+a+'&endTime='+(b-1))
    out.push(...rows.map(r=>bar(r,REST)).filter(x=>x && x.t>=a && x.t+step<=b))
  }
  return out
}

// 用已结束月份整包和日包拼出预热，避免下载回放日之后的价格。
async function archivedRange(symbol, interval, start, end) {
  permitted(start, end)
  const stamps = []
  for (let t=startDay(start); t<end;) {
    const day = dayText(t)
    const nextMonth = Date.UTC(new Date(t).getUTCFullYear(),new Date(t).getUTCMonth()+1,1)
    if (interval !== 'metrics' && interval !== '1m' && day.endsWith('-01') && nextMonth<=end) {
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
    early ? fapiBars(symbol,'1d',Date.parse('2019-08-01'),warm).catch(()=>[]) : []
  ])
  const daily = unique([...preArchive,...older,...aggregate(hours,DAY)])
  return {bars:{'1m':minutes,'1h':hours,'4h':aggregate(hours,4*H),'1d':daily},metrics}
}

const OK = 'https://www.okx.com/api/v5/'
const GATE = 'https://api.gateio.ws/api/v4/futures/usdt/'
async function ok(path) {
  const out = await json(OK+path)
  if (out.code !== '0' || !Array.isArray(out.data)) throw Error('OKX 无数据')
  return out.data
}

const limitHour = now => Math.floor(now/H)*H
function gateStats(symbol, limit) {
  return json(GATE + 'contract_stats?contract='+symbol+'_USDT&interval=1h&limit='+limit)
}

// 原始多空比仅在内存排序，带出最近 720 个整点的百分位及来源。
function percentile(rows, now, source) {
  const points = unique(rows.filter(x=>x.t<=now && x.t%H===0 && x.value>0 && Number.isFinite(x.value))).slice(-720)
  if (points.length !== 720 || points[719].t - points[0].t !== 719*H || now - points[719].t >= 8*H)
    throw Error('多空人数样本不足')
  return {r:ratioRank(points.map(p=>p.value)),
    ratioTime:points[719].t, ratioSource:source}
}

export async function ratioAt(symbol, now = Date.now()) {
  permitted(limitHour(now)-820*H, now+1)
  try {
    const points = []
    let end = limitHour(now)+1
    for (let page=0; page<8; page++) {
      if (page) await pause(415) // 每合约最多 5 次/2 秒
      const data=await ok('rubik/stat/contracts/long-short-account-ratio-contract?instId='+symbol+'-USDT-SWAP&period=1H&limit=100&end='+end)
      if (!data.length) break
      for (const [t,v] of data) points.push({t:+t,value:+v})
      const prev = Math.min(...data.map(r=>+r[0]))
      if (!(prev<end)) break
      end=prev-1
    }
    return percentile(points,now,'OKX')
  } catch {
    try {
      return percentile((await gateStats(symbol,720)).map(row=>({t:row.time*1000,value:+row.lsr_account})),now,'Gate')
    } catch {
      return {r:null, ratioTime:null, ratioSource:null}
    }
  }
}

function streamPrice(symbol) {
  return new Promise((resolve,reject) => {
    const socket = new WebSocket('wss://fstream.binance.com/market/ws/'+symbol.toLowerCase()+'usdt@aggTrade')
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

async function checkedPrice(symbol, now) {
  const [bin,okx] = await Promise.all([
    streamPrice(symbol).catch(async () => {
      const row = await json(FAPI+'/v2/ticker/price?symbol='+symbol+'USDT')
      if (row.symbol===symbol+'USDT' && +row.price>0 && +row.time>0)
        return {price:+row.price,time:+row.time,source:REST}
    }).catch(()=>null),
    ok('market/ticker?instId='+symbol+'-USDT-SWAP').then(([r])=> {
      if (+r.last>0 && +r.ts>0) return {price:+r.last,time:+r.ts}
    }).catch(()=>null)
  ])
  const recent = row => row?.time > now-MIN && row.time<=Date.now()+MIN
  const spread = recent(bin)&&recent(okx) ? Math.abs(bin.price-okx.price)/bin.price : null
  // 后台仅将 OKX 最新成交用于价差核对。发布的备选价只能取已换算的分钟收盘。
  return {tick:recent(bin)?bin:null,spread}
}

async function peg(now) {
  try {
    const ticker = await json('https://api.exchange.coinbase.com/products/USDT-USD/ticker')
    const time = Date.parse(ticker.time)
    if (time>now-5*MIN && +ticker.price>0)
      return {price:+ticker.price,time,source:'Coinbase'}
  } catch {}
  try {
    const ticker = await json('https://api.kraken.com/0/public/Ticker?pair=USDTUSD')
    const price = +Object.values(ticker.result)[0].c[0]
    if (price>0) return {price,time:Date.now(),source:'Kraken 查询'}
  } catch {}
  return null
}

async function okxBars(symbol, interval, start, end) {
  permitted(start,end)
  const size = duration[interval], out = []
  let after = end
  const name = {'1h':'1H','1m':'1m'}[interval]
  while (after > start) {
    const n = Math.min(300,Math.ceil((after-start)/size))
    const rows=await ok('market/history-candles?instId='+symbol+'-USDT-SWAP&bar='+name+'&limit='+n+'&after='+after)
    if (!rows.length) break
    for (const row of rows) {
      if (+row[8] !== 1) continue
      const b=bar(row,OKX)
      if (b && b.t>=start && b.t+size<=end) out.push(b)
    }
    const cursor = Math.min(...rows.map(r=>+r[0]))
    if (!(cursor<after)) break
    after=cursor
    if (after>start) await pause(220)
  }
  return unique(out)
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
  const missing = sequence(start,end,step).filter(t=>!have.has(t))
  if (missing.length===0) return bars
  const extra = await fapiBars(symbol,interval,missing[0],missing.at(-1)+step).catch(()=>[])
  return unique([...extra,...bars])
}

function makeOi(hours, metrics) {
  // 使用每小时结束时（下一小时 00 分）的固定快照。缺失时只扫价，不跨小时补差。
  const samples = new Map(metrics.filter(x=>x.oi>0 && x.t%H===0).map(x=>[x.t-H,x.oi]))
  const rows = hours.map(({t,h,l,c})=>({t,h,l,c,oi:samples.get(t)??null}))
  const last = rows.findLast(x=>x.oi>0)
  const prev = last && samples.get(last.t-DAY)
  return {oi:rows,oiTime:last?last.t+H:null,oiChange:prev?last.oi/prev-1:null}
}

const factors=new WeakMap()
async function history(symbol, now, from, prior) {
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
      const okHours = await okxBars(symbol,'1h',overlap,hourEnd)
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
  const oi=makeOi(hours,metrics)
  if (minutes.length<(end-start)/MIN) warnings.push('分钟线有缺口')
  if (anchor) warnings.push('缺少的币安 K 线按 OKX 换算')
  if (!oi.oiTime) warnings.push('持仓没取到')
  if (oi.oiTime && oi.oiTime<hourEnd) warnings.push('持仓归档之后仅清除已扫过的估算')
  return {bars,warnings,anchor,...oi}
}

async function hyperFunding() {
  const [meta,stats] = await json('https://api.hyperliquid.xyz/info',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'metaAndAssetCtxs'})
  })
  return {time:Date.now(),rates:Object.fromEntries(meta.universe.map((p,i)=>[p.name,+stats[i]?.funding]))}
}

async function fundingFor(symbol, hl) {
  const [r]=await ok('public/funding-rate?instId='+symbol+'-USDT-SWAP').catch(()=>[])
  const hourRate=hl?.rates?.[symbol]
  const hours=(+r?.nextFundingTime- +r?.fundingTime)/H
  const okRate=hours>0 ? +r.fundingRate*8/hours : null
  if (!Number.isFinite(okRate) && !Number.isFinite(hourRate)) return null
  const hlTime=Number.isFinite(hourRate)?hl.time:null
  const okxTime=Number.isFinite(okRate)?+r.ts:null
  // 只输出统一按八小时计的派生值和时间。OKX 单源可用时只给出方向。
  const rate=hlTime?(okxTime ? (okRate+8*hourRate)/2 : 8*hourRate):null
  return {time:Math.max(hlTime,okxTime),okxTime,hlTime,rate,sign:Math.sign(rate??okRate),
    source:[okxTime?'OKX':'',hlTime?'Hyperliquid':''].filter(Boolean).join('、')}
}

async function gateLiquidations(symbol, end) {
  const contract = symbol+'_USDT'
  const multiplier=+(await json(GATE+'contracts/'+contract)).quanto_multiplier
  if (!(multiplier>0)) throw Error('缺少合约面值')
  const hours=await mapLimit(sequence(end-DAY,end,H),2,async t=>{
    const out=[]
    for (let offset=0; ; offset+=1000) {
      const orders=await json(GATE+'liq_orders?contract='+contract+'&from='+t/1000+'&to='+((t+H)/1000-1)+'&limit=1000&offset='+offset)
      if (!Array.isArray(orders) || offset>=50_000) throw Error('缺少逐笔强平')
      for (const row of orders) {
        const price=+row.fill_price
        const size=Math.abs(+row.order_size)
        if (!(price>0 && size>0) || row.time*1000<t || row.time*1000>=t+H) continue
        out.push({price,usd:price*size*multiplier,side:+row.order_size>0?1:-1})
      }
      if (orders.length<1000) return out
    }
  })
  return hours.flat()
}

async function okLiquidations(symbol, end) {
  const instId=symbol+'-USDT-SWAP'
  const [spec] = await ok('public/instruments?instType=SWAP&instId='+instId)
  if (!(+spec?.ctVal>0) || spec.ctValCcy!==symbol) throw Error('未知面值')
  const out=[]
  let after=end
  for (let i=0; i<160; i++) {
    if (i) await pause(415)
    const page=await ok('public/liquidation-orders?instType=SWAP&instFamily='+symbol+'-USDT&state=filled&limit=100&after='+after)
    const rows=page.filter(x=>x.instId===instId).flatMap(x=>x.details)
    if (!rows.length) return out
    for (const x of rows) {
      const t=+x.ts
      if (t<end-DAY || t>=end || !(+x.bkPx>0 && +x.sz>0)) continue
      out.push({price:+x.bkPx,usd:+x.sz * +spec.ctVal * +x.bkPx,side:x.posSide==='long'?-1:1})
    }
    const oldest=Math.min(...rows.map(x=>+x.ts))
    if (oldest<=end-DAY || rows.length<100) return out
    if (!(oldest<after)) break
    after=oldest
  }
  throw Error('未取满完整一天的强平记录')
}

// 已成交强平仅用于回顾，绝不并入 estimateLiquidations 的候选价位。
async function liquidations(symbol, now) {
  const end = Math.floor(now/1000)*1000
  const [gate,okx]=await Promise.all([gateLiquidations(symbol,end).catch(()=>null),okLiquidations(symbol,end).catch(()=>null)])
  if (!gate&&!okx) return null
  const bins=new Map()
  let long=0,short=0
  for (const p of [...(gate??[]),...(okx??[])]) {
    if (p.side===-1) long+=p.usd
    else short+=p.usd
    const level=Math.floor(Math.log(p.price)*1000)
    const key=p.side+'/'+level
    const bin=bins.get(key)??{side:p.side,price:Math.exp((level+.5)/1000),usd:0}
    bin.usd+=p.usd
    bins.set(key,bin)
  }
  const source=[gate?'Gate 成交价':'Gate 没取到',okx?'OKX 破产价':'OKX 没取到','不含币安'].join('、')
  return {time:end,source,value:{long,short,points:[...bins.values()].sort((a,b)=>a.price-b.price)}}
}

async function mvrv(symbol, now) {
  const start=Math.max(firstLive,startDay(now)-10*DAY)
  permitted(start, now+1)
  const rows=await json('https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets='+symbol.toLowerCase()+
    '&metrics=CapMVRVCur&start_time='+dayText(start)+'&page_size=1&paging_from=end')
  const [row]=rows.data
  const time=Date.parse(row?.time)
  return time && +row.CapMVRVCur>0 ? {time,source:'Coin Metrics',value:+row.CapMVRVCur}:null
}

async function cme(symbol,now) {
  const code=({BTC:'133741',ETH:'146021'})[symbol]
  if (!code) return null
  const begin=Math.max(firstLive,startDay(now)-35*DAY)
  permitted(begin,now+1)
  const query=new URLSearchParams({
    $where:"report_date_as_yyyy_mm_dd >= '"+dayText(begin)+"' and cftc_contract_market_code = '"+code+"'",
    $select:'report_date_as_yyyy_mm_dd,open_interest_all,lev_money_positions_long,lev_money_positions_short',
    $order:'report_date_as_yyyy_mm_dd DESC',$limit:'1'
  })
  const [row]=await json('https://publicreporting.cftc.gov/resource/gpe5-46if.json?'+query)
  if (!row || !(+row.open_interest_all>0)) return null
  const net=+row.lev_money_positions_long - +row.lev_money_positions_short
  const value='总持仓 '+(+row.open_interest_all).toLocaleString('en-US')+' 张'+
    (Number.isFinite(net)?'，杠杆基金净'+(net<0?'空':'多')+' '+Math.abs(net).toLocaleString('en-US')+' 张':'')
  return {time:Date.parse(row.report_date_as_yyyy_mm_dd+'Z'),source:'CFTC · CME 标准合约',value}
}

async function fear() {
  const [item]=(await json('https://api.alternative.me/fng/?limit=1')).data
  if (item.timestamp>0 && +item.value>=0 && +item.value<=100)
    return {time:item.timestamp*1000,source:'Alternative.me',value:+item.value}
  return null
}

const months='jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')
function eastern(y,m,d,h,min) {
  const utc=Date.UTC(y,m,d,h,min)
  const local=Number(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'2-digit',hourCycle:'h23'}).format(utc))
  return utc+(h-local)*H
}

async function fedDates(now) {
  const html=await (await request('https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm')).text()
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
    const ics=await (await request('https://www.bls.gov/schedule/news_release/bls.ics')).text()
    const events=[]
    for (const block of ics.split('BEGIN:VEVENT').slice(1)) {
      const name=/SUMMARY:.*Employment Situation/i.test(block)?'美国非农':/SUMMARY:.*Consumer Price Index/i.test(block)?'美国 CPI':''
      const d=block.match(/DTSTART[^:]*:(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)\d\d(Z?)/)
      if (name&&d) events.push({time:(d[6]?Date.UTC:eastern)(+d[1],d[2]-1,+d[3],+d[4],+d[5]),name})
    }
    if (events.some(x=>x.time>=now)) return {events,source:'BLS'}
  } catch {}
  const calendar = [...new Set([dayText(now).slice(0,7),dayText(now+7*DAY).slice(0,7)])]
  const events=[], sources=new Set()
  for (const stamp of calendar) {
    const date=new Date(stamp), m=date.getUTCMonth(), year=date.getUTCFullYear()
    const path='https://www.newyorkfed.org/research/calendars/i-'+months[m]+String(year).slice(2)+'.html'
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
      const url='https://www.census.gov/economic-indicators/econcards/assets/pdf/censusreleaseglance_'+year+'.pdf'
      const annual=federalReleaseDates(await (await request(url)).arrayBuffer(),year)
      events.push(...annual.filter(e=>new Date(e.time).getUTCMonth()===m))
      sources.add('美国人口普查局联邦发布日历')
    }
  }
  return {events,source:[...sources].join('、')}
}

async function expiries(symbol) {
  const data=await json('https://www.deribit.com/api/v2/public/get_instruments?currency='+symbol+'&kind=option&expired=false')
  const dates=[...new Set(data.result.filter(x=>x.is_active).map(x=>+x.expiration_timestamp))]
  return dates.map(time=>({time,name:symbol+' 期权到期'}))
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
  const results=await Promise.all(symbols.map(async symbol=>{
    const prior=previous?.[symbol]
    const [data,rank,funding,multiple,weekly,forced,options]=await Promise.all([
      history(symbol, now, from, prior),ratioAt(symbol,now),hl.then(x=>safe(fundingFor(symbol,x))),
      safe(mvrv(symbol,now)),safe(cme(symbol,now)),safe(liquidations(symbol,now)),safe(expiries(symbol))
    ])
    if (rank.r===null && prior?.ratioTime>now-8*H && Number.isFinite(prior.r)) {
      Object.assign(rank,{r:prior.r,ratioTime:prior.ratioTime,ratioSource:prior.ratioSource})
      data.warnings.push('多空人数暂用上次快照')
    }
    if (rank.r===null) data.warnings.push('缺多空人数，中层用乙')
    const extras={mvrv:multiple,cme:weekly,fear:await fearIndex,liquidations:forced,events:eventsFor(now,await fed,await bls,options)}
    return {symbol,...data,...rank,funding,extras}
  }))
  const markets={state:{}}
  for (const m of results) {
    const prior=previous?.[m.symbol]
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
  const dollar=peg(live)
  await Promise.all(Object.keys(coins).map(async symbol=>{
    const m=markets[symbol]
    const {tick,spread}=await checkedPrice(symbol,live)
    await closeGap(m,Math.floor((tick?.time??live)/MIN)*MIN)
    const bar=m.bars['1m'].at(-1)
    if (tick) Object.assign(m,tick)
    else if (bar && bar.t+MIN>(m.time??0))
      Object.assign(m,{time:bar.t+MIN,price:bar.c,source:bar.source+' 1 分钟收盘'})
    m.spread=spread
    m.usdt=await dollar
    const warnings=new Set(m.warnings.filter(x=>!quoteWarnings.includes(x)))
    if (!m.usdt) warnings.add(quoteWarnings[0])
    if (m.usdt && Math.abs(m.usdt.price-1)>.01) warnings.add(quoteWarnings[1])
    if (m.spread>.005) warnings.add(quoteWarnings[2])
    if (m.spread===null) warnings.add(quoteWarnings[3])
    if (!m.time || live-m.time>=5*MIN) warnings.add(quoteWarnings[4])
    m.warnings=[...warnings]
  }))
  return markets
}
