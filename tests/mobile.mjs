import {browser,serve} from './chrome.mjs'
import {execFileSync} from 'node:child_process'
import {writeFile,mkdir,readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
const live=process.argv[2]
const local=live?null:await serve('site',process.env.SNAPSHOT?{'/latest.json':await readFile(process.env.SNAPSHOT)}:{})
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
    await until('document.querySelectorAll(".level").length===6 || document.querySelector(".empty")?.innerText.includes("数据不够")',20000)
    await wait(800)
    console.log(await evaluate('document.querySelector("main").innerText.slice(0,470)'))
    await shot('first')
    if(live&&process.env.GITHUB_SHA){
      const revision=await evaluate('document.documentElement.dataset.revision')
      assert.equal(revision,process.env.GITHUB_SHA,'线上快照必须来自当前提交')
      console.log('线上版本',revision)
    }
    if(live&&process.env.GITHUB_SHA&&await evaluate('document.querySelector(".empty")?.innerText.includes("分钟线未补齐")')){
      // 云端的合约 REST 可能受地域限制。必须确认真实故障且页面已暂停，再用线上同刻快照核对六张表。
      const {binance}=await import('../site/venues.js')
      const status=(await fetch(binance('BTC').ticker)).status
      assert.equal(status,451)
      assert.deepEqual(errors,[])
      console.log('合约分钟线受限，页面已停用，核对在线快照')
      execFileSync(process.execPath,['tests/consistency.mjs',live],{stdio:'inherit'})
      return
    }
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
          bottom:document.querySelector('#overview').getBoundingClientRect().bottom,
          min:Math.min(...Array.from(document.querySelectorAll('button')).map(e=>Math.min(e.offsetHeight,e.offsetWidth))),
          layer:document.querySelector('#layers [aria-pressed=true]')?.dataset.layer,
          signal:document.querySelector('#direction')?.textContent,
          invalid:document.querySelector('[data-open=invalid]')?.textContent
        })`)
        console.log(coin,key,stats)
        await shot(coin+'-'+key)
        assert.equal(stats.rows,6)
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
