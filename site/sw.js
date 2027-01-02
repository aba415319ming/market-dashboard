const cacheName='market-shell-6-cloud'
const shell=['./','index.html','style.css','config.js','engine.js','records.js','history.js','outlook.js','cascade.js','risk.js','rules.js','view.js','app.js','refresh.js','feed.js','venues.js','details.js','market.svg','app.webmanifest','chart.js','vendor/lightweight-charts-5.4.0.mjs']
self.addEventListener('install',event=>event.waitUntil(
  caches.open(cacheName).then(c=>c.addAll(shell.map(path=>new Request(path,{cache:'reload'})))).then(()=>self.skipWaiting())))
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  const keys=await caches.keys()
  await Promise.all(keys.filter(k=>k.startsWith('market-shell-')&&k!==cacheName).map(k=>caches.delete(k)))
  await self.clients.claim()
})()))
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url)
  if(url.origin!==location.origin||!shell.some(path=>new URL(path,location.href).pathname===url.pathname))return
  event.respondWith((async()=>{
    const cache=await caches.open(cacheName)
    try{
      const r=await fetch(event.request,{cache:'no-cache'})
      if(r.ok)await cache.put(event.request,r.clone())
      if(r.ok)return r
    }catch{}
    return await cache.match(event.request,{ignoreSearch:true})||new Response('暂无离线副本',{status:503})
  })())
})
