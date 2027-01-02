// 用真页面替换外部传输，开页补线与跳价均不得改变云端判断。
import {browser,serve} from './chrome.mjs'
import {advance} from '../site/engine.js'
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
}
const mock=`
export function stream(onQuote){window.tick=onQuote}
export const usdt=async()=>({time:Date.now(),price:1}),leverage=async()=>({}),candles=async()=>[]
export async function minuteHistory(s,from){
 const p=s==='BTC'?47194.8:1542.87
 return Array.from({length:Math.floor((Date.now()-from)/60000)+1},(_,i)=>({t:from+i*60000,o:p,h:p*1.05,l:p,c:p,source:'币安合约'}))
}`
const server=await serve('site',{'/latest.json':JSON.stringify(snapshot),'/feed.js':mock,
  '/risk.js':'export const riskHeadline=()=>"",breakHeadline=()=>"",riskLines=()=>[],mobileBreakouts=async()=>({})'})
try{
  await browser(async({call,evaluate,until,errors})=>{
    await call('Page.addScriptToEvaluateOnNewDocument',{source:'Date.now=()=>'+(now+2*M+1000)+';window.fetchBase=window.fetch;window.fetch=(a,b)=>String(a).startsWith("http")?Promise.reject(Error("offline")):fetchBase(a,b)'})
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
    }
    assert.deepEqual(errors,[])
    console.log('补线、实时跳价、已到标记后，两币三层云端原始判断均未改变。')
  })
}finally{server.stop()}
