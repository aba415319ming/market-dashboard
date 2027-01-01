import {firstLive} from '../site/venues.js'
import {H} from '../site/config.js'

// Ethereum mainnet, first allowed block at 2026-03-01 00:00:11 UTC.
export const FIRST = 24558868
const BATCH = 2000
const hex = n=>'0x'+n.toString(16)
export const pools = {
  Aave: '0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2',
  Spark: '0xc13e21b648a5ee794902342038ff3adab66be987'
}
const BORROW = '0xb3d084820fb1a9decffb176436bd02558d15fac9b0ddfed8c465bc7359d7dce0'

// https://aave.com/docs/aave-v3/smart-contracts/pool
export function recordBorrow(lists, log) {
  // Borrow's second indexed argument is onBehalfOf, not the submitting wallet.
  const name = Object.keys(pools).find(n => pools[n] === log.address?.toLowerCase())
  if (log.removed || !name || log.topics?.[0] !== BORROW || !/^0x0{24}[a-f0-9]{40}$/i.test(log.topics[2])) {
    throw Error('借贷事件不完整')
  }
  lists[name].add('0x' + log.topics[2].slice(-40).toLowerCase())
}

function assertRange(start,end) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<FIRST || end<start) {
    throw Error('超出允许读取的区块范围')
  }
}

// https://ethereum.org/en/developers/docs/apis/json-rpc/#eth_getlogs
async function eventLogs(start,end,rpc,signal) {
  const logs=await rpc('eth_getLogs',[{
    fromBlock:hex(start),toBlock:hex(end),address:Object.values(pools),topics:[BORROW]
  }],signal)
  if(!Array.isArray(logs)||logs.some(l=>!(Number(l.blockNumber)>=start&&Number(l.blockNumber)<=end))) {
    throw Error('节点返回的借贷区块不完整')
  }
  return logs
}

// https://docs.flashbots.net/flashbots-protect/ratelimiting
// Only public block cursors and counts survive the run. Rebuild the roster in
// memory on valuation runs. Read backwards so a failure leaves a contiguous tail.
export async function rebuild(now, rpc, spacing = 560) {
  const {setTimeout:wait} = await import('node:timers/promises')
  const head=Number((await rpc('eth_getBlockByNumber',['finalized',false])).number)
  assertRange(FIRST,head)
  const lists={Aave:new Set(),Spark:new Set()}
  const target=FIRST, width=10000
  let first=head+1,slot=0
  const signal=AbortSignal.timeout(24*60000)
  async function read(start,end,chunk,retry=true) {
    assertRange(start,end)
    const when=Math.max(Date.now(),slot)
    slot=when+spacing
    if(when>Date.now())await wait(when-Date.now(),undefined,{signal})
    signal.throwIfAborted()
    try {
      const logs=await eventLogs(start,end,rpc,signal)
      const staged={Aave:new Set(),Spark:new Set()}
      for(const log of logs)recordBorrow(staged,log)
      for(const name of Object.keys(staged))for(const user of staged[name])chunk[name].add(user)
    } catch(e) {
      signal.throwIfAborted()
      if(retry)return read(start,end,chunk,false)
      if(end-start<100)throw e
      // Split only the failed range. dRPC accepts at most 100 inclusive blocks.
      const step=end-start>=BATCH ? BATCH : 100
      for(let a=start;a<=end;a+=step)await read(a,Math.min(end,a+step-1),chunk,false)
    }
  }
  async function page(start,end) {
    const chunk={Aave:new Set(),Spark:new Set()}
    try {
      await read(start,end,chunk)
      return {start,chunk}
    }catch{return null}
  }
  while(first>target&&!signal.aborted) {
    const jobs=[]
    for(let end=first-1;end>=target&&jobs.length<6;end-=width){
      jobs.push(page(Math.max(target,end-width+1),end))
    }
    const pages=await Promise.all(jobs)
    for(const part of pages) {
      if(!part)break
      for(const name of Object.keys(lists))for(const user of part.chunk[name])lists[name].add(user)
      first=part.start
    }
    if(pages.some(p=>!p))break
  }
  if(first>head)throw Error('没有连续的借贷名单')
  const block=await rpc('eth_getBlockByNumber',[hex(first),false])
  const since=Number(block.timestamp)*1000
  if(Number(block.number)!==first||!Number.isSafeInteger(since)||since<firstLive)throw Error('起点时间无效')
  return {first,last:head,since,scanHour:Math.floor(now/H),backfillFailed:first>target,forwardFailed:false,
    Aave:[...lists.Aave],Spark:[...lists.Spark]}
}
