import {browser,serve} from './chrome.mjs'
import {writeFile,mkdir} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
const live=process.argv[2]
const local=live?null:await serve()
const dir=process.env.PROOF
if(dir)await mkdir(dir,{recursive:true})
try{
  await browser(async({call,evaluate,until,errors})=>{
    const shot=async name=>{
      if(dir)await writeFile(dir+'/'+name+'.png',Buffer.from((await call('Page.captureScreenshot')).data,'base64'))
    }
    await call('Page.navigate',{url:live||local.url})
    await until('document.title==="行情仪表盘" && !!document.querySelector("[data-coin]")')
    await shot('loading')
    await until('document.querySelectorAll(".level").length===9 || document.querySelector(".empty")?.innerText.includes("数据不够")',20000)
    await wait(800)
    console.log(await evaluate('document.querySelector("main").innerText.slice(0,470)'))
    await shot('first')
    if(process.env.ALLOW_OFFLINE && !await evaluate('document.querySelector(".level")!==null')){
      assert.match(await evaluate('document.body.innerText'),/数据不够，不下结论/)
      assert.deepEqual(errors,[])
      return
    }
    for(const coin of ['BTC','ETH']){
      await evaluate('document.querySelector("[data-coin='+coin+']").click()')
      for(const key of ['4h','1h','1d']){
        await until('!!document.querySelector("#layers")')
        await evaluate('document.querySelector(\'[data-layer="'+key+'"]\').click()')
        await wait(160)
        const stats=await evaluate(`({
          rows:document.querySelectorAll('.level').length,
          width:document.documentElement.scrollWidth,
          bottom:document.querySelector('#forecast').getBoundingClientRect().bottom,
          min:Math.min(...Array.from(document.querySelectorAll('button')).map(e=>Math.min(e.offsetHeight,e.offsetWidth))),
          layer:document.querySelector('#layers [aria-pressed=true]')?.dataset.layer,
          signal:document.querySelector('#direction')?.textContent,
          invalid:document.querySelector('[data-open=invalid]')?.textContent
        })`)
        console.log(coin,key,stats)
        await shot(coin+'-'+key)
        assert.equal(stats.rows,9)
        assert.equal(stats.layer,key)
        assert.ok(stats.bottom<=664&&stats.width===390&&stats.min>=44)
      }
    }
    for(const key of ['row3','direction','history','invalid']){
      await evaluate('document.querySelector("[data-open='+key+']").click()')
      await until('!!document.querySelector(".detail")')
      await shot(key)
    }
    await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'}]})
    await evaluate('document.querySelector("[data-coin=BTC]").click()')
    await wait(100)
    await shot('dark')
    assert.deepEqual(errors,[])
  })
}finally{local?.stop()}
