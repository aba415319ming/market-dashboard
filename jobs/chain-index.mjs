// Ethereum mainnet. Only request blocks on or after 2026-03-01 UTC.
const FIRST = 24558868
export const pools = {
  Aave: '0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2',
  Spark: '0xc13e21b648a5ee794902342038ff3adab66be987'
}
const BORROW = '0xb3d084820fb1a9decffb176436bd02558d15fac9b0ddfed8c465bc7359d7dce0'
const portal = 'https://portal.sqd.dev/datasets/ethereum-mainnet'

export async function read(url, payload, timeout = 12000) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeout),
    ...(payload && {
      method: 'POST', body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' }
    })
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(new URL(url).hostname + ' HTTP ' + response.status)
  }
  return response
}

// The second indexed argument of Borrow is onBehalfOf, not the submitting wallet.
export function recordBorrow(lists, log) {
  const name = Object.keys(pools).find(n => pools[n] === log.address?.toLowerCase())
  if (name && log.topics?.[0] === BORROW && /^0x0{24}[a-f0-9]{40}$/i.test(log.topics[2])) {
    lists[name].add('0x' + log.topics[2].slice(-40).toLowerCase())
  }
}

async function range(fromBlock, toBlock, lists, rpc) {
  if (!Number.isSafeInteger(fromBlock) || !Number.isSafeInteger(toBlock) || fromBlock<FIRST || toBlock<fromBlock) {
    throw Error('超出允许读取的区块范围')
  }
  const start = fromBlock
  let firstTime
  const address = Object.values(pools)
  while (fromBlock <= toBlock) {
    try {
      const response = await read(portal + '/finalized-stream', {
        type: 'evm', fromBlock, toBlock,
        fields: { block: {number:true,timestamp:true}, log: {address:true,topics:true} },
        logs: [{address,topic0:[BORROW]}]
      })
      const lines = (await response.text()).trim().split('\n').map(line => JSON.parse(line))
      const last = lines.at(-1).header.number
      if (!(last >= fromBlock && last <= toBlock) || lines[0].header.number !== fromBlock) throw new Error('索引不连续')
      firstTime ??= lines[0].header.timestamp * 1000
      for (const row of lines) for (const log of row.logs ?? []) recordBorrow(lists,log)
      fromBlock = last + 1
    } catch (error) {
      if (!rpc) throw error
      // PublicNode or Flashbots. Limit archival queries to 2,000 blocks.
      const hex = n => '0x' + n.toString(16)
      if (!firstTime) firstTime = Number((await rpc('eth_getBlockByNumber',[hex(start),false])).timestamp) * 1000
      while (fromBlock <= toBlock) {
        const end = Math.min(fromBlock+1999,toBlock)
        const logs = await rpc('eth_getLogs',[{fromBlock:hex(fromBlock),toBlock:hex(end),address,topics:[BORROW]}])
        for (const log of logs) recordBorrow(lists,log)
        fromBlock = end + 1
      }
    }
  }
  return firstTime
}

// Preserve the last contiguous range. Failed increments can be retried without losing addresses.
export async function borrowers(previous, last, rpc, extend = 0) {
  const old = previous?.first >= FIRST && previous.last >= previous.first ? previous : null
  const lists = { Aave: new Set(old?.Aave), Spark: new Set(old?.Spark) }
  let first = old?.first ?? Math.max(FIRST,last-1199), since = old?.since
  if (last < first) throw new Error('无允许读取的区块')
  if (!old || last > old.last) {
    const at = await range(old ? old.last + 1 : first,last,lists,rpc)
    since ??= at
  }
  if (extend && first > FIRST) {
    const before = Math.max(FIRST, first - extend)
    since = await range(before,first-1,lists,rpc)
    first = before
  }
  return { first,last:Math.max(last,old?.last??0),since,Aave:[...lists.Aave],Spark:[...lists.Spark] }
}
