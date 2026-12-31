// Exercise the actual static build in an isolated, disposable Chrome profile.
import {spawn} from 'node:child_process'
import {mkdtemp,rm,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve,extname} from 'node:path'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'

export async function serve(folder='site',override={}) {
  const root=resolve(folder)
  const server=createServer(async (req,res)=>{
    const p=decodeURIComponent(new URL(req.url,'http://localhost').pathname)
    const file=resolve(root,'.'+(p==='/'?'/index.html':p))
    const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.webmanifest':'application/manifest+json','.json':'application/json'}
    try{
      if(!file.startsWith(root+'/'))throw Error()
      const body=override[p]??await readFile(file)
      res.writeHead(200,{'Content-Type':mime[extname(file)]||'text/plain; charset=utf-8','Cache-Control':'no-cache'})
      res.end(body)
    }catch{res.writeHead(404).end()}
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  return {url:'http://127.0.0.1:'+server.address().port+'/',stop(){server.close();server.closeAllConnections()}}
}
export async function browser(run) {
  const dir=await mkdtemp(join(tmpdir(),'market-chrome-'))
  const app=spawn(process.env.CHROME || (process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':'google-chrome'),
    ['--headless=new','--disable-background-networking','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+dir,'about:blank'],{stdio:'ignore'})
  let socket
  try{
    let port
    for(let i=0;!port && i<350 && app.exitCode===null;i++){
      await wait(100)
      port=(await readFile(join(dir,'DevToolsActivePort'),'utf8').catch(()=>'' )).split('\n')[0]
    }
    if(!port)throw Error('Chrome 启动失败，'+(app.exitCode===null?'等待 35 秒超时':'退出码 '+app.exitCode))
    const target=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(v=>v.type==='page')
    socket=new WebSocket(target.webSocketDebuggerUrl)
    await once(socket,'open')
    let n=0
    const pending=new Map(),errors=[]
    socket.onmessage=e=>{
      const {id,result,error,method,params}=JSON.parse(e.data)
      if(method==='Runtime.exceptionThrown')errors.push(params.exceptionDetails.exception?.description||params.exceptionDetails.text)
      if(!pending.has(id))return
      const {ok,fail}=pending.get(id)
      pending.delete(id)
      if(error)fail(Error(error.message))
      else ok(result)
    }
    const call=(method,params={})=>new Promise((ok,fail)=>{
      const id=++n
      pending.set(id,{ok,fail})
      socket.send(JSON.stringify({id,method,params}))
    })
    const evaluate=async expression=>{
      const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,timeout:60000})
      if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text)
      return r.result.value
    }
    const until=async (check,limit=12000)=>{
      const end=Date.now()+limit
      do{if(await evaluate(check))return; await wait(80)}while(Date.now()<end)
      throw Error(check+' 超时 '+errors.join(' '))
    }
    await call('Runtime.enable')
    await call('Page.enable')
    await call('Emulation.setDeviceMetricsOverride',{width:390,height:664,deviceScaleFactor:1,mobile:true})
    return await run({call,evaluate,until,errors})
  }finally{
    socket?.close()
    app.kill()
    await Promise.race([once(app,'exit'),wait(1500)])
    await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200})
  }
}
