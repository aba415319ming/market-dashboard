// 真机宽度打开线上页面或候选目录。冻结模式只替换网络和时钟。
import {browser,serve} from './chrome.mjs'
import {writeFile,mkdir,readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {six,screenRows} from '../site/view.js'
import {jst} from '../site/config.js'
const dir=process.env.PROOF
const compact=s=>s.replace(/\s+/g,'')
export async function mobile(live,snapshot,md,frozen=false){
  const files=snapshot?{'/latest.json':JSON.stringify(snapshot)}:{}
  if(frozen)files['/feed.js']='export function stream(){};export const minuteHistory=async()=>[]'
  const local=live?null:await serve('site',files)
  if(dir)await mkdir(dir,{recursive:true})
  try{
    await browser(async({call,evaluate,until,errors})=>{
      if(frozen)await call('Page.addScriptToEvaluateOnNewDocument',{source:'Date.now=()=>'+snapshot.generated+';const original=window.fetch;window.fetch=(u,o)=>String(u).startsWith("https:")?Promise.reject(Error("offline")):original(u,o)'})
      await call('Page.navigate',{url:live||local.url})
      if(!snapshot&&process.env.ALLOW_OFFLINE){
        await until('document.querySelector(".empty")?.textContent.includes("数据不够")')
        assert.deepEqual(errors,[])
        return
      }
      await until('!!document.querySelector("#more")?.market?.issue',25000)
      if(!frozen)await wait(1500)
      const info=await evaluate('({...document.documentElement.dataset})')
      assert.equal(info.generated,String(snapshot.generated))
      assert.equal(info.revision,snapshot.revision)
      if(live&&process.env.GITHUB_SHA)assert.equal(info.revision,process.env.GITHUB_SHA)
      console.log(jst(snapshot.generated),info.revision)
      for(const coin of ['BTC','ETH']){
        const m=snapshot.coins[coin]
        assert.ok(md.includes(m.issue.id))
        await evaluate('document.querySelector("[data-coin='+coin+']").click()')
        for(const k of ['4h','1h','1d']){
          await evaluate('document.querySelector(\'[data-layer="'+k+'"]\').click()')
          await wait(100)
          const stats=await evaluate(`(()=>{
            const q=x=>document.querySelector(x),all=x=>Array.from(document.querySelectorAll(x))
            return {
              rows:all('.step').map(e=>Array.from(e.cells,c=>c.textContent)),
              issue:q('#more').market.issue.id,
              at:Date.now(),width:document.documentElement.scrollWidth,
              bottom:q('.board').getBoundingClientRect().bottom,
              lines:all('#quote,nav,.line').map(e=>[e.textContent,e.scrollWidth-e.clientWidth]),
              layer:q('[data-layer][aria-pressed=true]').dataset.layer,
              details:q('#steps').open,
              board:q('.board').innerText
            }
          })()`)
          assert.equal(stats.issue,m.issue.id)
          assert.equal(stats.layer,k)
          assert.ok(stats.bottom<=664&&stats.width===390,JSON.stringify(stats.lines))
          assert.equal(stats.lines.length,8)
          assert.equal(stats.details,false)
          for(const [s,over] of stats.lines)assert.ok(over<=1,s+' 超宽 '+over)
          assert.match(stats.board,/没有可靠优势/)
          assert.doesNotMatch(stats.board,/偏上|偏下|先到上面|先到下面|估停|估计停在/)
          const expected=screenRows(snapshot,m,k,snapshot.generated)
          for(const s of expected)assert.ok(md.includes(s),s)
          const visible=screenRows(snapshot,m,k,stats.at)
          for(const i of frozen?[0,2,3,4,5,6,7]:[2,4,5]){
            const actual=compact(stats.lines[i][0]).replace('已到','')
            assert.ok(actual.includes(compact(visible[i]).replace('已到','')),actual+' 和 '+visible[i])
          }
          const list=six(m,k)
          assert.equal(stats.rows.length,list.length)
          assert.equal(list.length,6)
          for(const [i,r] of list.entries()){
            const [name,price,change,chance,hit]=stats.rows[i]
            assert.deepEqual([name,price,chance],[r.label,r.price,r.chance])
            if(frozen)assert.deepEqual([change,hit],[r.change,r.hit?'已到':'—'])
            assert.ok(md.includes([name,price,r.change,chance].join(' | ')))
          }
          if(dir&&k==='4h')await writeFile(dir+'/'+coin+'.png',Buffer.from((await call('Page.captureScreenshot')).data,'base64'))
        }
        console.log(coin,m.issue.id,'首屏 8 行，三层 18 个价位和远近概率与 latest.md 一致')
      }
      await evaluate('document.querySelector("#steps").open=true;document.querySelector("[data-news]").click();document.querySelectorAll("#more>details").forEach(e=>e.open=true)')
      await until('document.querySelector("#more-news").open && !!document.querySelector("#chart canvas")')
      assert.equal(await evaluate('document.documentElement.scrollWidth'),390)
      assert.deepEqual(errors,[])
    })
  }finally{local?.stop()}
}
if(fileURLToPath(import.meta.url)===process.argv[1]){
  const live=process.argv[2],file=process.env.SNAPSHOT
  const get=async name=>{
    if(!live)return file?readFile(file.replace(/latest\.json$/,name),'utf8'):null
    const r=await fetch(new URL(name,live.endsWith('/')?live:live+'/'),{cache:'no-store',signal:AbortSignal.timeout(30000)})
    if(!r.ok)throw Error(name+' HTTP '+r.status)
    return r.text()
  }
  const [raw,md]=await Promise.all([get('latest.json'),get('latest.md')])
  await mobile(live,raw&&JSON.parse(raw),md)
}
