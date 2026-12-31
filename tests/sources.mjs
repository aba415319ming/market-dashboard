// Read-only public endpoints. Never echo bodies or publish venue records.
export async function probe(){
  const ago=n=>new Date(Date.now()-n*86400000).toISOString().slice(0,10)
  const d=ago(3), root='https://data.binance.vision/data/futures/um/daily/'
  const f='https://fapi.binance.com/',o='https://www.okx.com/api/v5/',id='BTC-USDT-SWAP'
  const gate='https://api.gateio.ws/api/v4/futures/usdt/'
  const year=+ago(-7).slice(0,4)
  const info='https://api.hyperliquid.xyz/info'
  const rpc={jsonrpc:'2.0',id:1,method:'eth_blockNumber',params:[]}
  const endpoint=[
    ['币安成交','wss://fstream.binance.com/market/ws/btcusdt@aggTrade'],
    ['币安最新价',f+'fapi/v2/ticker/price?symbol=BTCUSDT'],
    ['币安K线',f+'fapi/v1/klines?symbol=BTCUSDT&interval=1m&limit=2'],
    ['币安持仓',f+'fapi/v1/openInterest?symbol=BTCUSDT'],
    ['币安多空',f+'futures/data/globalLongShortAccountRatio?symbol=BTCUSDT&period=1h&limit=1'],
    ['币安费率',f+'fapi/v1/fundingRate?symbol=BTCUSDT&limit=1'],
    ['币安分钟归档',root+'klines/BTCUSDT/1m/BTCUSDT-1m-'+d+'.zip'],
    ['币安持仓归档',root+'metrics/BTCUSDT/BTCUSDT-metrics-'+d+'.zip'],
    ['OKX永续',o+'market/ticker?instId='+id],
    ['OKX历史',o+'market/history-candles?instId='+id+'&bar=1H&limit=100'],
    ['OKX人数',o+'rubik/stat/contracts/long-short-account-ratio-contract?instId='+id+'&period=1H&limit=100'],
    ['OKX费率',o+'public/funding-rate?instId='+id],
    ['OKX强平',o+'public/liquidation-orders?instType=SWAP&instFamily=BTC-USDT&state=filled&limit=100'],
    ['OKX合约面值',o+'public/instruments?instType=SWAP&instId='+id],
    ['Gate人数和强平',gate+'contract_stats?contract=BTC_USDT&interval=1h&limit=720'],
    ['Gate实际强平',gate+'liq_orders?contract=BTC_USDT&limit=100'],
    ['Gate合约面值',gate+'contracts/BTC_USDT'],
    ['Hyperliquid费率',info,{type:'metaAndAssetCtxs'}],
    ['Hyperliquid榜单','https://stats-data.hyperliquid.xyz/Mainnet/leaderboard'],
    ['Hyperliquid风险',info,{type:'clearinghouseState',user:'0x85ecf584f25db6f146718b86d493e33c5af72052'}],
    ['借贷索引','https://portal.sqd.dev/datasets/ethereum-mainnet/head'],
    ['PublicNode','https://ethereum-rpc.publicnode.com',rpc],['dRPC','https://eth.drpc.org',rpc],
    ['Flashbots','https://rpc.flashbots.net',rpc],
    ['储备公告','https://www.okx.com/proof-of-reserves/download'],
    ['储备名单','https://static.okx.com/cdn/okx/por/chain/por_csv_2026110100_V1.zip'],
    ...['blockstream.info','mempool.space'].map(s=>[s,'https://'+s+'/api/address/1CY7fykRLWXeSbKB885Kr4KjQxmDdvW923']),
    ['恐惧贪婪','https://api.alternative.me/fng/?limit=1'],
    ['CFTC','https://publicreporting.cftc.gov/resource/gpe5-46if.json?$limit=1&$order=report_date_as_yyyy_mm_dd%20DESC&$where=report_date_as_yyyy_mm_dd%3E%272026-03-01%27'],
    ['联储','https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm'],
    ['CPI','https://www.bls.gov/schedule/news_release/cpi.htm'],['非农','https://www.bls.gov/schedule/news_release/empsit.htm'],
    ['BLS日程','https://www.bls.gov/schedule/news_release/bls.ics'],
    ['纽约联储日程','https://www.newyorkfed.org/research/calendars/nationalecon_cal.html'],
    ['联邦发布日历','https://www.census.gov/economic-indicators/econcards/assets/pdf/censusreleaseglance_'+year+'.pdf'],
    ['期权','https://www.deribit.com/api/v2/public/get_instruments?currency=BTC&kind=option&expired=false'],
    ['MVRV','https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc&metrics=CapMVRVCur&start_time='+ago(7)+'&page_size=1&paging_from=end'],
    ['Coinbase','https://api.exchange.coinbase.com/products/USDT-USD/ticker'],
    ['Kraken','https://api.kraken.com/0/public/Ticker?pair=USDTUSD']
  ]
  const rows=[]
  async function run([name,url,body]){
    try{
      if(url.startsWith('wss:'))return await new Promise(resolve=>{
        const ws=new WebSocket(url)
        const end=msg=>{clearTimeout(timer);ws.close();resolve([name,msg])}
        const timer=setTimeout(()=>end('没取到 超时'),11000)
        ws.onmessage=e=>end(JSON.parse(e.data).p?'通 aggTrade 成交价及时间':'没取到 无成交')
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
      if(name==='储备公告')return [name,/por_csv_\d{10}_V\d+\.zip/.test(s)?'通 含地址文件链接':'没取到 地址列表']
      if(s.trim().startsWith('<'))return [name,/Calendar|Release Schedule|Schedule of Releases|FOMC Meeting/i.test(s)?'通 日程 HTML':'没取到 非预期 HTML']
      const j=JSON.parse(s)
      if(j.error?.length||j.error?.message||j.code && +j.code!==0)return [name,'没取到 API 错误']
      const value=j.data??j.result??j.leaderboardRows??j
      if(name==='OKX强平')return [name,value[0]?.details?.length?'通 '+value[0].details.length+' 条':'没取到 空记录']
      const fields={
        'Gate人数和强平':()=>value.length===720&&value.every(x=>x.lsr_account>0),
        'Gate合约面值':()=>value.quanto_multiplier>0,
        'OKX合约面值':()=>value[0]?.ctVal>0,
        'OKX人数':()=>value[0]?.[1]>0,
        '币安最新价':()=>value.price>0&&value.time>0,
        'MVRV':()=>value[0]?.CapMVRVCur>0,
        'Coinbase':()=>value.price>0,'Kraken':()=>Object.values(value)[0]?.c?.[0]>0,
        'CFTC':()=>value[0]?.open_interest_all>0,
        '期权':()=>value.some(x=>x.expiration_timestamp>Date.now()),
        '借贷索引':()=>value.number>0,
        'Hyperliquid榜单':()=>value.length>=500
      }
      const ok=fields[name]?fields[name]():Array.isArray(value)?value.length>0:!!value
      return [name,ok?'通 HTTP '+r.status+' '+(Array.isArray(value)?value.length+' 条':typeof value==='object'?Object.keys(value).slice(0,4).join(','):'结果值'):'没取到 数据不足或字段缺失']
    }catch(e){return [name,'没取到 '+e.name+' '+(e.cause?.code??'')]}
  }
  for(let i=0;i<endpoint.length;i+=6) rows.push(...await Promise.all(endpoint.slice(i,i+6).map(run)))
  return rows
}
