import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { browser, serve } from './chrome.mjs'
import { candles } from '../site/feed.js'
import { advance } from '../site/engine.js'
import { M, jst, layers, ALGORITHM_VERSION } from '../site/config.js'
import { binance, binancePrice } from '../site/venues.js'

const target=process.argv[2]
const dir=process.env.PROOF
if (dir) await mkdir(dir,{recursive:true})
async function shot(call,name) {
  if (dir) await writeFile(dir+'/'+name+'.png',Buffer.from((await call('Page.captureScreenshot')).data,'base64'))
}

// 仅在测试服务器替换传输模块。行情取真实币安已收盘 K 线，故障时间、价差为模拟注入。
async function localConditions() {
  const now=Date.now()
  const bars=Object.fromEntries(await Promise.all(Object.keys(layers).map(async k=>[k,await candles('BTC',k,now)])))
  const base={symbol:'BTC',...await binancePrice('BTC'),bars,book:{},points:[],warnings:[],extras:{}}
  advance(base,base)
  const cases=[
    ['正常',{},/判断作废|没有方向判断/,6],
    ['加载中',{},/正在读取行情|正在连接/,0],
    ['过期',{time:now-70_000,stale:true},/上次/,6],
    ['数据不够',{time:now-5*M,stale:true},/数据不够，不下结论/,0],
    ['价差异常',{spread:.006},/几家对不上/,0],
    ['脱锚',{usdt:{price:.98}},/USDT 偏离美元/,0],
    ['关键全断',{},/数据不够，不下结论/,0]
  ]
  await browser(async({call,evaluate,until,errors})=>{
    for (const [name,changes,expected,count] of cases) {
      const frozen=name==='加载中',empty=frozen||name==='关键全断'
      const candidate={...base,...changes}
      const snapshot={algorithmVersion:ALGORITHM_VERSION,revision:'test',generated:now,
        coins:{BTC:candidate,ETH:{symbol:'ETH',bars:{},book:{},points:[],time:0,price:null}}}
      const fallback=frozen?'new Promise(()=>{})':'Promise.reject(new Error("模拟断源"))'
      const flat=JSON.stringify({t:Math.floor(base.time/M)*M,o:base.price,c:base.price,h:base.price,l:base.price,v:0,source:'测试分钟'})
      const minuteHistory=name==='正常'?'async()=>['+flat+']':'candles'
      const server=await serve('site',{
        '/interest.js':'export const loadInterest=async()=>null,loadDepth=async()=>null;',
        '/feed.js':'export function stream(){};export const candles=()=>'+fallback+',usdt=candles,leverage=async()=>({}),minuteHistory='+minuteHistory,
        '/latest.json':JSON.stringify(empty?{}:snapshot)
      })
      try {
        await call('Page.navigate',{url:server.url})
        await until('location.origin==='+JSON.stringify(server.url.slice(0,-1))+'&& document.readyState==="complete"')
        await until(expected.toString()+'.test(document.body.innerText)')
        await wait(100)
        const screen=await evaluate('({text:document.body.innerText,rows:document.querySelectorAll(".level").length,width:document.documentElement.scrollWidth,bottom:(document.querySelector("#overview")??document.querySelector("#forecast")).getBoundingClientRect().bottom})')
        assert.equal(screen.rows,count,name)
        assert.ok(screen.width<=390,name)
        if (name==='关键全断') assert.doesNotMatch(screen.text,/偏上|偏下/)
        console.log('故障模拟',name,screen.rows+' 行',screen.width+'×'+screen.bottom,screen.text.split('\n').slice(3,7).join(' '))
        await shot(call,'状态-'+name)
      } finally {server.stop()}
    }
    assert.deepEqual(errors,[])
  })
}

async function coldOpen(url) {
  await browser(async({call,evaluate,until,errors})=>{
    await call('Network.enable')
    await call('Network.setCacheDisabled',{cacheDisabled:true})
    await call('Network.emulateNetworkConditions',{offline:false,latency:80,downloadThroughput:10e6/8,uploadThroughput:3e6/8,connectionType:'cellular4g'})
    await call('Page.addScriptToEvaluateOnNewDocument',{source:`
      window.trades={}
      // 只旁听页面订阅的公开合约流，按成交的交易所时钟对齐，避免本机时钟偏差。
      window.WebSocket=class extends WebSocket {
        constructor(...args) {
          super(...args)
          if (!this.url.startsWith('${binance().streams([])}')) return
          this.addEventListener('message',e=>{
            const tick=JSON.parse(e.data).data
            if (tick?.e==='aggTrade') window.trades[tick.s]=tick
          })
        }
      }
      function measure() {
        const price=document.querySelector('#quote strong')?.innerText
        if (!window.quoteMs && price && /[0-9]/.test(price)) window.quoteMs=performance.now()
        if (window.quoteMs && document.querySelectorAll('.level').length===6)
          window.tableMs=performance.now()
        else if(performance.now()<20000) requestAnimationFrame(measure)
      }
      requestAnimationFrame(measure)
    `})
    await call('Page.navigate',{url})
    await until('window.tableMs>0',21000)
    const ms=await evaluate('({price:Math.ceil(window.quoteMs),table:Math.ceil(window.tableMs)})')
    console.log('新 Chrome 配置，禁用缓存，390×664，模拟 4G，80ms，10Mbps 下行、3Mbps 上行。现价',ms.price,'ms，首屏',ms.table,'ms。',ms.table<=3000?'模拟达标':'模拟未达标')
    await shot(call,'冷开')
    await call('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1})
    // 与页面并行订阅另一条官方逐笔推送。记录每一条同秒样本，避免挑出恰好一致的一条。
    for (const symbol of ['BTC','ETH']) {
      await evaluate('document.querySelector("[data-coin='+symbol+']").click()')
      await until('document.querySelectorAll(".level").length===6 && document.querySelector("#quote small").innerText.includes("币安")')
      const samples=await evaluate(`new Promise(resolve=>{
        const rows=[]
        const socket=new WebSocket('${binance(symbol).trade}')
        const timer=setTimeout(finish,10000)
        function finish(){clearTimeout(timer);socket.onmessage=null;socket.close();resolve(rows)}
        socket.onmessage=event=>{
          const tick=JSON.parse(event.data)
          const shown=+document.querySelector('#quote strong').innerText.replaceAll(',','')
          const t=window.trades[tick.s]?.T
          if (Math.floor(tick.T/1000)!==Math.floor(t/1000)||!(shown>0)) return
          rows.push({t,exchangeTime:tick.T,trade:+tick.p,shown,difference:Math.abs(shown/tick.p-1)})
          if(rows.length===12)finish()
        }
      })`)
      if (!samples.length) {
        console.log(symbol,'同秒独立推送没取到')
        continue
      }
      const max=Math.max(...samples.map(s=>s.difference))
      console.log(symbol,'网页与独立币安 USDT 永续成交推送同秒对照',samples.length,'个，最大差',(max*100).toFixed(5)+'%，不含 App 实机核验')
      for (const x of samples) console.log(jst(x.exchangeTime),x.exchangeTime,x.trade,x.t,x.shown,(x.difference*100).toFixed(5)+'%')
    }
    assert.deepEqual(errors,[])
  })
}

if (!process.env.LIVE_ONLY) await localConditions()
if (target) await coldOpen(target)
