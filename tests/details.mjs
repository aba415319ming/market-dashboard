import {browser,serve} from './chrome.mjs'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
const dir=process.env.PROOF
if(dir)await mkdir(dir,{recursive:true})
const live=process.argv[2],raw=process.env.SNAPSHOT
const local=live?null:await serve('site',raw?{'/latest.json':await readFile(raw)}:{})
const url=live||local.url
try{
  await browser(async({call,evaluate,until,errors})=>{
    async function shot(name){
      if(dir)await writeFile(dir+'/'+name+'.png',Buffer.from((await call('Page.captureScreenshot')).data,'base64'))
    }
    // Keep the user's system clipboard intact. Capture only what the UI would send to it.
    await call('Page.addScriptToEvaluateOnNewDocument',{source:'Object.defineProperty(navigator,"clipboard",{value:{async writeText(t){window.copyOutput=t}}})'})
    await call('Page.navigate',{url})
    await until('document.querySelectorAll("#more details").length===13',20000)
    await wait(1600)
    console.log(await evaluate('document.querySelector("#more").innerText'))
    const scroll=async name=>evaluate('document.querySelector("#more-'+name+'").scrollIntoView()')
    await scroll('cycle')
    await shot('数据')
    for(const name of ['k','loan','source','cost']){
      await evaluate('document.querySelector("#more-'+name+' summary").click()')
      await scroll(name)
      if(name==='k')await until('document.querySelectorAll("#chart canvas").length>0')
      await wait(400)
      await shot(name)
      if(name==='cost'){
        await evaluate('const input=document.querySelector("#more-cost input");input.value=1234.567;input.dispatchEvent(new Event("input"));document.querySelector("#copy").click()')
        await until('document.querySelector("#copy").textContent==="已复制"')
        const result=await evaluate('window.copyOutput')
        assert.ok(result.includes('作废')&&!result.includes('1234.567')&&!result.includes('我的买入价'))
        assert.equal(await evaluate('localStorage.getItem("cost-BTC")'),'1234.567')
      }
      await evaluate('document.querySelector("#more-'+name+' summary").click()')
    }
    await until('navigator.serviceWorker.controller!=null',20000)
    await call('Network.enable')
    await call('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:-1,uploadThroughput:-1})
    await call('Page.reload')
    await until('document.querySelector("#quote small")?.textContent.includes("离线") && document.querySelectorAll(".level").length===9')
    await evaluate('scrollTo(0,0)')
    await shot('离线')
    assert.deepEqual(errors,[])
    console.log('13 个区块，图表、本机买入价、复制脱敏、断网重开通过')
  })
}finally{local?.stop()}
