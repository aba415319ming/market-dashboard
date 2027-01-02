// 仅读取公开接口并验证实际使用的字段，不打印原始交易所记录或账户数据。
import { binance, okx, gate, hyperliquid, publicNode, dRPC, flashbots,
  alternative, cftc, fed, bls, nyFed, census, deribit, coinMetrics, coinbase, kraken } from '../site/venues.js'
import { D,H,M } from '../site/config.js'

export async function probe(){
  const now=Date.now(),hour=Math.floor(now/H)*H,minute=Math.floor(now/M)*M,end=Math.floor(now/1000)*1000
  const day=t=>new Date(t).toISOString().slice(0,10)
  const archiveDate=day(now-3*D),year=+day(now+7*D).slice(0,4)
  const b=binance('BTC'),o=okx('BTC'),g=gate('BTC'),hl=hyperliquid()
  const rpc={jsonrpc:'2.0',id:1,method:'eth_blockNumber',params:[]}
  const endpoint=[
    ['币安成交',b.trade],['币安最新价',b.ticker],['币安K线',b.klines('1m',minute-2*M,minute)],
    ['币安持仓',b.oi],['整点持仓',b.interest(hour-H,hour+H)],['Gate盘口',g.depth(50)],['币安多空',b.accounts],['币安费率',b.funding],
    ['币安分钟归档',b.archive(archiveDate,'1m')],['币安持仓归档',b.archive(archiveDate,'metrics')],
    ['OKX永续',o.ticker],['OKX历史',o.candles('1H',100,hour)],['OKX人数',o.accounts(hour+1)],['OKX整点持仓',o.interest(hour)],
    ['OKX费率',o.funding],['OKX强平',o.liquidations(end)],['OKX合约面值',o.contract],
    ['Gate人数和持仓',g.stats(hour-722*H,hour)],['Gate小时线',g.candles+'&from='+(hour-2*H)/1000+'&to='+(hour/1000-1)],
    ['Gate实际强平',g.liquidations(end-H,0)],['Gate合约面值',g.contract],
    ['Hyperliquid费率',hl.info,{type:'metaAndAssetCtxs'}],['Hyperliquid榜单',hl.leaderboard],
    ['PublicNode',publicNode(),rpc],['dRPC',dRPC(),rpc],['Flashbots',flashbots(),rpc],
    ['储备公告',o.reserves],
    ['恐惧贪婪',alternative()],['CFTC',cftc(now).url],['联储',fed()],['BLS日程',bls()],
    ['纽约联储日程',nyFed(day(now).slice(0,7))],['联邦发布日历',census(year)],
    ['期权',deribit('BTC')],['MVRV',coinMetrics(now)],['Coinbase',coinbase()],['Kraken',kraken()]
  ]
  let reserveLinks=[],sample
  const rows=[]
  async function run([name,url,body]){
    try{
      if(url.startsWith('wss:'))return await new Promise(resolve=>{
        const ws=new WebSocket(url)
        const end=msg=>{clearTimeout(timer);ws.close();resolve([name,msg])}
        const timer=setTimeout(()=>end('没取到 超时'),11000)
        ws.onmessage=e=>{
          const trade=JSON.parse(e.data)
          end(trade.e==='aggTrade'&&trade.p>0&&Math.abs(trade.T-Date.now())<M?'通 aggTrade 成交价及时间':'没取到 新成交')
        }
        ws.onerror=()=>end('没取到 WebSocket 连接失败')
      })
      const r=await fetch(url,{signal:AbortSignal.timeout(30000),...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})})
      if(!r.ok)return [name,'没取到 HTTP '+r.status]
      if(url.endsWith('.zip')){
        const b=new Uint8Array(await r.arrayBuffer())
        return [name,b[0]===80&&b[1]===75?'通 ZIP '+b.length+' 字节':'没取到 非 ZIP']
      }
      if (name==='联邦发布日历') {
        const b=await r.arrayBuffer()
        if(typeof window==='undefined'){
          const {federalReleaseDates}=await import('../jobs/markets.mjs')
          const events=federalReleaseDates(b,year)
          return [name,'通 '+year+' 年非农与 CPI '+events.length+' 条']
        }
        return [name,new TextDecoder().decode(b.slice(0,5))==='%PDF-'?'通 PDF，未解析日期':'没取到 非 PDF']
      }
      const s=await r.text()
      if(name==='BLS日程'||name==='纽约联储日程')
        return [name,/Consumer Price Index/i.test(s)&&/Employment Situation/i.test(s)?'通 含非农和 CPI':'没取到 日程不全']
      if(name==='储备公告')return [name,(reserveLinks=o.reserveLinks(s)).length?'通 含地址文件链接':'没取到 地址列表']
      if(s.trim().startsWith('<'))return [name,/Calendar|Release Schedule|Schedule of Releases|FOMC Meeting/i.test(s)?'通 日程 HTML':'没取到 非预期 HTML']
      const j=JSON.parse(s)
      if(j.error?.length||j.error?.message||j.code && +j.code!==0)return [name,'没取到 API 错误']
      const value=j.data??j.result??j.leaderboardRows??j
      if(name==='OKX强平')return [name,value[0]?.details?.length&&value[0].details.every(x=>['sell','buy'].includes(x.side))?'通 '+value[0].details.length+' 条':'没取到 空记录']
      const fields={
        '整点持仓':()=>value.some(r=>r.timestamp===hour&&r.sumOpenInterest>0),
        'Gate盘口':()=>value.bids.length&&value.asks.length&&value.update>0,
        'OKX整点持仓':()=>value.some(x=>+x[0]+H<=hour&&now-(+x[0]+H)<=2*H&&+x[2]>0),
        'Gate人数和持仓':()=>value.some(x=>x.time*1000+H<=hour&&now-(x.time*1000+H)<=2*H&&x.open_interest>0&&x.lsr_account>0),
        'Gate小时线':()=>value.some(x=>x.t*1000+H===hour&&x.c>0&&x.h>0&&x.l>0),
        'Gate合约面值':()=>value.quanto_multiplier>0,
        'OKX合约面值':()=>value[0]?.ctVal>0,
        'OKX人数':()=>value[0]?.[1]>0,
        '币安最新价':()=>value.price>0&&Math.abs(value.time-Date.now())<M,
        'MVRV':()=>['btc','eth'].every(asset=>value.some(x=>x.asset===asset&&x.CapMVRVCur>0)),
        '币安K线':()=>value.length===2&&value.every((x,i)=>x[0]===minute-(2-i)*M&&x[4]>0),
        '币安多空':()=>value[0]?.longShortRatio>0,
        '币安持仓':()=>value.openInterest>0,
        '币安费率':()=>Number.isFinite(parseFloat(value[0]?.fundingRate)),
        'Gate实际强平':()=>value.length>0&&value.every(r=>r.fill_price>0&&Math.abs(r.order_size)>0),
        'OKX永续':()=>value[0]?.last>0&&Math.abs(value[0]?.ts-Date.now())<M,
        'OKX历史':()=>value.length===100&&value.every(x=>x[4]>0),
        'OKX费率':()=>Number.isFinite(parseFloat(value[0]?.fundingRate)),
        'Coinbase':()=>value.price>0,'Kraken':()=>Object.values(value)[0]?.c?.[0]>0,
        'CFTC':()=>Object.values(cftc(now).codes).every(code=>value.some(x=>x.cftc_contract_market_code===code&&x.open_interest_all>0&&Date.parse(x.report_date_as_yyyy_mm_dd)>0)),
        '期权':()=>value.btc?.option?.length>0,
        'Hyperliquid费率':()=>value[0]?.universe?.length>0&&value[1]?.length>0,
        'Hyperliquid风险':()=>Array.isArray(value.assetPositions),
        'Hyperliquid榜单':()=>{
          sample=value.find(x=>/^0x[0-9a-f]{40}$/i.test(x.ethAddress))?.ethAddress
          return sample&&value.length>=500
        }
      }
      const ok=fields[name]?fields[name]():Array.isArray(value)?value.length>0:!!value
      return [name,ok?'通 HTTP '+r.status+' '+(Array.isArray(value)?value.length+' 条':typeof value==='object'?Object.keys(value).slice(0,4).join(','):'结果值'):'没取到 数据不足或字段缺失']
    }catch(e){return [name,'没取到 '+e.name+' '+(e.cause?.code??'')]}
  }
  for(let i=0;i<endpoint.length;i+=6) rows.push(...await Promise.all(endpoint.slice(i,i+6).map(run)))
  rows.push(sample?await run(['Hyperliquid风险',hl.info,{type:'clearinghouseState',user:sample}]):['Hyperliquid风险','没取到 榜单不可用'])
  let zip=['储备名单','没取到 公告不可用']
  for(const link of reserveLinks.slice(0,2)){
    zip=await run(['储备名单',link])
    if(zip[1].startsWith('通'))break
  }
  rows.push(zip)
  return rows
}
