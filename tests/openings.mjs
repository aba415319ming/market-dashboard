// 用真页面替换外部传输，开页补线与跳价均不得改变云端判断。
import {browser,serve} from './chrome.mjs'
import {advance} from '../site/engine.js'
import {timetable} from '../site/refresh.js'
import {buildMap} from '../site/cascade.js'
import {ALGORITHM_VERSION,H,M,span,layers} from '../site/config.js'
import assert from 'node:assert/strict'
const now=Date.UTC(2027,0,2,3,7),snapshot={algorithmVersion:ALGORITHM_VERSION,revision:'phone-test',generated:now,coins:{}}
for(const symbol of ['BTC','ETH']){
  const price=symbol==='BTC'?47194.8:1542.87
  const m=snapshot.coins[symbol]={symbol,time:now,snapshotAt:now,price,bars:{},book:{},points:[],source:'币安永续',ratioTime:now,r:.38,
    oiTime:now-9*H,oiReady:false,cursor:now,issue:{id:symbol+'-010212',time:now}}
  for(const k of Object.keys(layers)){
    const end=Math.floor(now/span[k])*span[k]
    m.bars[k]=Array.from({length:210},(_,i)=>{
      const c=price*(1+(i%2)*.008)
      return {t:end+(i-210)*span[k],o:c,c,l:c,h:c,source:'币安归档'}
    })
  }
  advance(m,snapshot.coins.BTC)
  // 上方一堆 120 万，沿途累计 3,764 万。
  const a=price*1.002,b=price*1.003,c=price*1.012
  m.interests={binance:{time:now,ready:true}}
  m.depth={source:'币安永续',time:now,mid:price,tick:.01,low:price*.99,high:c,asks:[[a,100],[b,200],[c,300]],bids:[]}
  m.points=[[a,1200000],[b,36440000],[c,2000000]].map(([price,usd])=>({price,usd,side:1,kind:'estimate'}))
  m.cascade=buildMap(m,now)
}
const mock=`
export function stream(onQuote){window.tick=onQuote}
export const usdt=async()=>({time:Date.now(),price:1}),leverage=async()=>({}),candles=async()=>[]
export async function minuteHistory(s,from){
 const p=s==='BTC'?47194.8:1542.87
 return Array.from({length:Math.floor((Date.now()-from)/60000)+1},(_,i)=>({t:from+i*60000,o:p,h:p*1.05,l:p,c:p,source:'币安合约'}))
}`
const files={'/latest.json':JSON.stringify(snapshot),'/sources.json':JSON.stringify(timetable(snapshot)),'/feed.js':mock,
  '/risk.js':'export const riskHeadline=()=>"",breakHeadline=()=>"",riskLines=()=>[],mobileBreakouts=async()=>({})'}
const server=await serve('site',files)
try{
  await browser(async({call,evaluate,until,errors})=>{
    await call('Page.addScriptToEvaluateOnNewDocument',{source:'Date.now=()=>'+(now+2*M+1000)+';const startTimer=window.setInterval;window.setInterval=(fn,ms)=>ms===60000?(window.minute=fn):startTimer(fn,ms);window.fetchBase=window.fetch;window.fetch=(a,b)=>String(a).startsWith("http")?Promise.reject(Error("offline")):fetchBase(a,b)'})
    await call('Page.navigate',{url:server.url})
    await until('document.querySelector("#more")?.market?.book && typeof window.tick==="function"')
    for(const [s,m] of Object.entries(snapshot.coins)){
      await evaluate('document.querySelector("[data-coin='+s+']").click()')
      await until('document.querySelector("#more")?.market?.symbol==="'+s+'"')
      const expected=JSON.stringify(m.book)
      const check=async()=>{
        const same=await evaluate('JSON.stringify(document.querySelector("#more").market.book)==='+JSON.stringify(expected))
        assert.equal(same,true,s+' 手机补行情不得改变云端三层任何判断')
      }
      await check()
      await evaluate('tick("'+s+'",'+m.price*1.06+',Date.now(),"币安永续")')
      await until('document.querySelector("#quote").innerText.includes("'+(m.price*1.06).toLocaleString('en-US',{maximumFractionDigits:s==='BTC'?1:2})+'")')
      await check()
      await until('document.querySelector("#forecast").textContent.includes("已到")')
      const lines=await evaluate('Array.from(document.querySelectorAll("#quote,nav,.line"),el=>[el.textContent,el.scrollWidth-el.clientWidth])')
      assert.equal(lines.length,8)
      assert.match(lines[4][0],/120万.*估算，实际成交通常小得多/)
      assert.doesNotMatch(lines[4][0],/3,764/)
      assert.ok(lines[4][1]<=1,JSON.stringify(lines[4]))
      assert.match(await evaluate('document.querySelector("#more-cascade").textContent'),/沿途累计 3,764 万/)
    }
    await evaluate('Date.now=()=>'+(now+3*M)+';document.querySelector("[data-coin=BTC]").click()')
    await until('document.querySelector(".pile").textContent.includes("旧了")')
    assert.doesNotMatch(await evaluate('document.querySelector(".pile").textContent'),/120万/)
    await evaluate('Date.now=()=>'+(now+4*M)+';window.minute()')
    await until('document.querySelector("#more-source").textContent.includes("最近检查")')
    const meter=await evaluate('document.querySelector("#more-source").textContent.match(/快照请求传输约 [0-9,]+ 字节/)?.[0]')
    assert.ok(meter)
    console.log('390 像素首屏，每分钟核对，'+meter)
    assert.equal(await evaluate('performance.getEntriesByType("resource").filter(r=>r.name.endsWith("/latest.json")).length'),1)
    const fresh=structuredClone(snapshot),btc=fresh.coins.BTC
    btc.loans={at:now+4*M,source:'借贷'}
    btc.whales={at:now+4*M,source:'大户'}
    btc.depths={estimate:{time:now+4*M}}
    btc.cascade.up.first.depthAt=now+4*M
    files['/sources.json']=JSON.stringify(timetable(fresh))
    files['/latest.json']=JSON.stringify(fresh)
    await evaluate('Date.now=()=>'+(now+5*M)+';window.minute()')
    await until('document.querySelector(".pile").textContent.includes("120万")')
    const clocks=await evaluate('(()=>{const m=document.getElementById("more").market;return [m.loans.at,m.whales.at]})()')
    assert.deepEqual(clocks,[now+4*M,now+4*M])
    assert.deepEqual(errors,[])
    console.log('补线、实时跳价、已到标记后，两币三层云端原始判断均未改变。')
  })
}finally{server.stop()}
