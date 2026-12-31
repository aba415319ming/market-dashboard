import {browser,serve} from './chrome.mjs'
import {probe} from './sources.mjs'
import {readFile} from 'node:fs/promises'
const mode=process.argv[2]||'MacBook'
const server=await serve('tests',{'/':'<!doctype html><html><body></body></html>',
  '/site/venues.js':await readFile('site/venues.js'),'/site/config.js':await readFile('site/config.js')})
try{
  const rows=mode==='网页'?await browser(async ({call,evaluate,until})=>{
    await call('Page.navigate',{url:server.url})
    await until('location.origin===\''+server.url.slice(0,-1)+'\' && document.readyState==="complete"')
    return evaluate("import('./sources.mjs').then(m=>m.probe())")
  }):await probe()
  for(const row of rows)console.log([mode,...row].join(' | '))
}finally{server.stop()}
