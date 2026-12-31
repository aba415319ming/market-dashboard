import {request} from './markets.mjs'
import {sqd,firstLive} from '../site/venues.js'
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

// https://docs.sqd.dev/en/portal/evm/api
async function indexedPage(fromBlock,toBlock,signal) {
  const response = await request(sqd().stream, {
    method:'POST',headers:{'Content-Type':'application/json'},
    signal:AbortSignal.any([signal,AbortSignal.timeout(3500)]),
    body: JSON.stringify({
      type:'evm', fromBlock, toBlock,
      fields:{block:{number:true,timestamp:true},log:{address:true,topics:true}},
      logs:[{address:Object.values(pools),topic0:[BORROW]}]
    })
  })
  const rows=(await response.text()).trim().split('\n').map(line=>JSON.parse(line))
  let last=fromBlock-1
  for(const {header,logs} of rows) {
    if (!Number.isSafeInteger(header.number) || header.number<=last || header.number>toBlock ||
        (logs!=null && !Array.isArray(logs))) throw Error('索引页不完整')
    last=header.number
  }
  // With log filters, intermediate empty blocks may be omitted. SQD still returns
  // the boundary headers, including the actual last block in a partial response.
  if(rows[0].header.number!==fromBlock)throw Error('索引页起点不一致')
  return {logs:rows.flatMap(r=>r.logs??[]),since:rows[0].header.timestamp*1000,last}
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

// Stage a contiguous page. Discard partial results if its far end was not read.
// A 100-block fallback always touches the saved cursor, including on reverse scans.
async function adjacent(start,end,reverse,rpc,signal) {
  assertRange(start,end)
  let cursor=start, since
  const logs=[]
  try {
    while(cursor<=end) {
      const page=await indexedPage(cursor,end,signal)
      since??=page.since
      logs.push(...page.logs)
      cursor=page.last+1
    }
  } catch {
    try {
      logs.push(...await eventLogs(cursor,end,rpc,signal))
    } catch(error) {
      if(end-cursor<100)throw error
      if(reverse) {
        start=end-99
        logs.length=0
        since=undefined
      } else {
        start=cursor
        end=cursor+99
      }
      logs.push(...await eventLogs(start,end,rpc,signal))
    }
  }
  if(reverse&&!since) {
    const block=await rpc('eth_getBlockByNumber',[hex(start),false],signal)
    if(Number(block.number)!==start)throw Error('起始区块不匹配')
    since=Number(block.timestamp)*1000
  }
  if(reverse&&!(Number.isSafeInteger(since)&&since>=firstLive))throw Error('起始区块时间无效')
  const lists={Aave:new Set(),Spark:new Set()}
  for(const log of logs)recordBorrow(lists,log)
  return {start,end,since,lists}
}

// first and last are inclusive. A failed read in either direction cannot undo
// the other cursor, discard completed pages or block an existing pool snapshot.
export async function borrowers(previous, now, rpc) {
  const hour=Math.floor(now/H)
  if(previous) {
    assertRange(previous.first,previous.last)
    if(previous.scanHour>=hour)return previous
  }
  const index={...previous,scanHour:hour,backfillFailed:false,forwardFailed:false}
  const lists={Aave:new Set(previous?.Aave),Spark:new Set(previous?.Spark)}
  const merge=page=>{
    for(const name of Object.keys(pools))for(const user of page.lists[name])lists[name].add(user)
  }
  async function backfill() {
    if(!previous||previous.first===FIRST)return
    const start=Math.max(FIRST,previous.first-BATCH)
    const page=await adjacent(start,previous.first-1,true,rpc,AbortSignal.timeout(15000))
    merge(page)
    index.first=page.start
    index.since=page.since
  }
  async function forward() {
    const signal=AbortSignal.timeout(18000)
    const head=Number((await rpc('eth_getBlockByNumber',['finalized',false],signal)).number)
    assertRange(FIRST,head)
    if(!previous) {
      const page=await adjacent(Math.max(FIRST,head-1199),head,true,rpc,signal)
      merge(page)
      index.first=page.start
      index.since=page.since
      index.last=head
    }
    while(index.last<head) {
      signal.throwIfAborted()
      const page=await adjacent(index.last+1,Math.min(head,index.last+BATCH),false,rpc,signal)
      merge(page)
      index.last=page.end
    }
    if(index.last>head)throw Error('节点落后')
  }
  await Promise.all([
    backfill().catch(()=>{index.backfillFailed=true}),
    forward().catch(()=>{index.forwardFailed=true})
  ])
  if(!index.first)return null
  return {...index,Aave:[...lists.Aave],Spark:[...lists.Spark]}
}
