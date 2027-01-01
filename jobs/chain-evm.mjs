import { FIRST, pools } from './chain-index.mjs'
import { mapLimit, request } from './markets.mjs'
import { publicNode, dRPC, flashbots } from '../site/venues.js'

const multicall = '0xca11bde05977b3631167028862be2a173976ca11'
const word = x => x.toString(16).replace(/^0x/,'').padStart(64,'0')
const splitWords = x => x?.slice(2).match(/[0-9a-f]{64}/gi)?.map(w => BigInt('0x'+w)) ?? []
const addr = w => '0x' + word(w).slice(-40)
const required = condition => { if (!condition) throw Error('Multicall3 返回不全') }

// https://docs.mevblocker.io/how-to/transactions/configure-wallet
const historyNode=()=> 'https://rpc.mevblocker.io'

// https://ethereum.org/en/developers/docs/apis/json-rpc/
export async function rpc(method, params = [], budget) {
  const [filter] = params
  const logs = method==='eth_getLogs'
  const first = logs ? Number(filter.fromBlock) : Number(filter)
  const blocks = logs ? Number(filter.toBlock)-first+1 : 0
  if (logs && (!Number.isSafeInteger(first) || first<FIRST || !Number.isSafeInteger(blocks) || blocks<1)) {
    throw Error('超出允许读取的区块范围')
  }
  if (method==='eth_getBlockByNumber' && !['latest','finalized'].includes(filter) &&
      !(Number.isSafeInteger(first) && first>=FIRST)) throw Error('超出允许读取的区块范围')
  const body = JSON.stringify({jsonrpc:'2.0',id:1,method,params})
  const endpoints = !logs ? [publicNode,dRPC,flashbots,historyNode] :
    blocks<=100 ? [dRPC,publicNode,historyNode,flashbots] :
    blocks<=2000 ? [flashbots,historyNode,publicNode] : [historyNode]
  for (const endpoint of endpoints) {
    budget?.throwIfAborted()
    try {
      const timeout = AbortSignal.timeout(budget && blocks<=2000 ? 3500 : 15000)
      const response = await request(endpoint(), {
        method:'POST',headers:{'Content-Type':'application/json'},body,
        signal:budget ? AbortSignal.any([budget,timeout]) : timeout
      })
      const {result} = await response.json()
      if (result!=null && (!logs||Array.isArray(result))) return result
    } catch { /* try the next free node */ }
  }
  throw Error('免费节点未返回 ' + method)
}

// Multicall3.tryAggregate(false, (address,bytes)[]). All calls in a snapshot
// read the same block. A reverted subcall cannot silently become a zero balance.
function encode(calls) {
  let offset = calls.length * 32
  const bodies = [], heads = []
  for (const [to,data] of calls) {
    const value = data.slice(2)
    const body = word(to) + word(64) + word(value.length / 2) + value.padEnd(Math.ceil(value.length/64)*64,'0')
    heads.push(word(offset))
    bodies.push(body)
    offset += body.length / 2
  }
  return '0xbce38bd7' + word(0) + word(64) + word(calls.length) + heads.join('') + bodies.join('')
}

function decode(data, count) {
  const raw = data.slice(2)
  const at = pos => parseInt(raw.slice(pos,pos+64),16)
  const base = at(0)*2+64
  required(at(base-64) === count)
  return Array.from({length:count},(_,i) => {
    const start = base+at(base+i*64)*2
    if (at(start)!==1) return null
    const ptr = start+at(start+64)*2
    const end = ptr+64+at(ptr)*2
    required(end <= raw.length)
    return splitWords('0x'+raw.slice(ptr+64,end))
  })
}

// https://github.com/mds1/multicall3#usage
async function batch(block, calls, size = 180, query = rpc) {
  const groups = Array.from({length:Math.ceil(calls.length/size)}, (_,i) => calls.slice(i*size,(i+1)*size))
  const chunks = await mapLimit(groups,3,async group => {
    const data = await query('eth_call',[{to:multicall,data:encode(group)},block])
    return decode(data, group.length)
  })
  return chunks.flat()
}

export async function ethTotal(addresses) {
  const balances = await batch('latest', addresses.map(a=>[multicall,'0x4d2301cc'+word(a)]))
  required(balances.every(b=>b?.length === 1))
  return Number(balances.reduce((s,b)=>s+b[0],0n))/1e18
}

function tokenSymbol(words) {
  if (!words?.length) return
  const bytes = words.length > 1 ? words.slice(2) : words
  return Buffer.from(bytes.map(word).join(''),'hex').toString('utf8').replace(/\0/g,'')
}

function family(words) {
  const symbol = tokenSymbol(words)
  if (/BTC/i.test(symbol)) return 'BTC'
  if (/ETH/i.test(symbol)) return 'ETH'
}

// https://docs.base.org/get-started/connect-to-base
async function baseMetadata(method,params) {
  const body=JSON.stringify({jsonrpc:'2.0',id:1,method,params})
  const response=await request('https://mainnet.base.org',{method:'POST',headers:{'Content-Type':'application/json'},body})
  const {result}=await response.json()
  required(result)
  return result
}

// https://eips.ethereum.org/EIPS/eip-20
export async function marketAssets(chainId,tokens) {
  required([1,8453].includes(chainId)&&tokens.every(t=>/^0x[0-9a-f]{40}$/i.test(t)))
  const data=await batch('latest',tokens.flatMap(t=>[[t,'0x95d89b41'],[t,'0x313ce567']]),120,chainId===1?rpc:baseMetadata)
  return new Map(tokens.map((t,i)=>[t,{symbol:tokenSymbol(data[i*2]),decimals:Number(data[2*i+1]?.[0])}]))
}

// https://docs.morpho.org/developers/contracts/oracles/
// price() on the market's own oracle always reads its current collateral/loan ratio.
export async function marketOracles(chainId,contracts) {
  required([1,8453].includes(chainId)&&contracts.every(t=>/^0x[0-9a-f]{40}$/i.test(t)))
  const data=await batch('latest',contracts.map(t=>[t,'0xa035b1fe']),24,chainId===1?rpc:baseMetadata)
  const at=Date.now()
  return new Map(contracts.map((t,i)=>[t,{price:Number(data[i]?.[0]),at}]))
}

// Each reserve has a stable numeric id even when another reserve was removed.
async function reserves(block,pool) {
  const [list,provider] = await batch(block,[[pool,'0xd1946dbc'],[pool,'0x0542975c']])
  required(list?.length > 2 && provider?.length)
  const [[oracle]] = await batch(block,[[addr(provider[0]),'0xfca513a8']])
  const assets = list.slice(2).map(addr)
  const data = await batch(block,assets.flatMap(asset=>[
    [pool,'0x35ea6a75'+word(asset)], [addr(oracle),'0xb3596f07'+word(asset)], [asset,'0x95d89b41']
  ]))
  return assets.map((asset,i)=>{
    const [info,price,symbol] = data.slice(i*3,i*3+3)
    required(info?.length>=11 && symbol?.length)
    const bits = (offset,mask=65535n)=>Number((info[0]>>offset)&mask)
    return {
      id:info[7], coin:family(symbol), lt:bits(16n)/1e4, reward:bits(32n)/1e4,
      category:bits(168n,255n), unit:Number(price?.[0])/1e8/10**bits(48n,255n),
      supply:addr(info[8]), stable:addr(info[9]), variable:addr(info[10])
    }
  })
}

// Aave v3 uses a collateral bitmap for each category. Spark's original v3
// uses one eMode category per reserve. Nonmembers retain their own threshold.
export function thresholds(reserve, mode, categories) {
  const config = categories.get(mode)
  const member = config && (config.bitmap != null
    ? Boolean(config.bitmap & (1n << reserve.id))
    : reserve.category === mode)
  return member ? config : reserve
}

// https://github.com/aave-dao/aave-v3-origin/blob/main/src/contracts/interfaces/IPool.sol
async function aaveModes(block,ids) {
  // getEModeCategoryCollateralConfig and getEModeCategoryCollateralBitmap.
  const rows=await batch(block,ids.flatMap(id=>[
    [pools.Aave,'0xb286f467'+word(id)],[pools.Aave,'0xb0771dba'+word(id)]
  ]))
  return new Map(ids.map((id,i)=>{
    const data=rows[i*2], mask=rows[i*2+1]
    required(data?.length===3 && mask?.length)
    return [id,{lt:Number(data[1])/1e4,reward:Number(data[2])/1e4,bitmap:mask[0]}]
  }))
}

// https://github.com/sparkdotfi/sparklend-v1-core/blob/master/contracts/interfaces/IPool.sol
async function sparkModes(block,ids) {
  const rows=await batch(block,ids.map(id=>[pools.Spark,'0x6c6f6ae1'+word(id)]))
  return new Map(ids.map((id,i)=>{
    const data=rows[i]
    required(data?.length>3)
    return [id,{lt:Number(data[2])/1e4,reward:Number(data[3])/1e4}]
  }))
}

async function accountsAt(block,pool,users) {
  const config = await batch(block,users.map(user=>[pool,'0x4417a583'+word(user)]),350)
  const debtMask = BigInt('0x'+'55'.repeat(32))
  const active = []
  config.forEach((row,i)=>{
    required(row?.length)
    if (row[0]&debtMask) active.push({user:users[i],flags:row[0]})
  })
  const data = await batch(block, active.map(({user})=>[pool,'0xbf92857c'+word(user)]),65)
  const accounts = []
  data.forEach((row,i)=>{
    required(row?.length>=6)
    if (row[1]>100000n*100000000n) accounts.push({
      ...active[i], debt:Number(row[1])/1e8, collateral:Number(row[0])/1e8, health:Number(row[5])/1e18
    })
  })
  const ids = await batch(block, accounts.map(({user})=>[pool,'0xeddf1b79'+word(user)]))
  accounts.forEach((a,i)=>{ required(ids[i]?.length); a.mode=Number(ids[i][0]) })
  return accounts
}

async function positions(block,pool,accounts,assets) {
  const ids=[...new Set(accounts.map(a=>a.mode).filter(Boolean))]
  const categories = await (pool===pools.Aave?aaveModes:sparkModes)(block,ids)
  const requests = []
  for (const a of accounts) {
    a.parts = []
    for (const asset of assets) {
      const flags = Number((a.flags>>(asset.id*2n))&3n)
      if (!flags) continue
      const {lt,reward} = thresholds(asset,a.mode,categories)
      const readToken = (token,collateral)=>{
        requests.push({a,token,collateral,asset,lt,reward})
      }
      if ((flags&2) && lt>0) readToken(asset.supply,true)
      if (flags&1) {
        readToken(asset.variable,false)
        if (pool===pools.Spark && BigInt(asset.stable)) readToken(asset.stable,false)
      }
    }
  }
  const balances = await batch(block,requests.map(({token,a})=>[token,'0x70a08231'+word(a.user)]))
  balances.forEach((row,i)=>{
    const {a,asset,lt,reward,collateral} = requests[i]
    if (!row?.length || !(asset.unit>0)) { a.incomplete = true; return }
    const value = Number(row[0])*asset.unit
    if (value>0) a.parts.push({value,coin:asset.coin,collateral,lt,reward})
  })
}

// https://aave.com/help/borrowing/liquidations
export function liquidation(a, prices) {
  if (a.incomplete || !(a.debt>100000 && a.collateral>=2000)) return null
  let fixed = 0, moving = 0, debt = 0, collateral = 0, suppliedETH = 0, borrowedETH = 0
  const adjusted = {BTC:0,ETH:0}, borrowed = {BTC:0,ETH:0}
  for (const p of a.parts) {
    const delta = p.collateral ? p.value * p.lt : -p.value
    if (p.coin) moving += delta
    else fixed -= delta
    if (p.collateral) {
      collateral += p.value
      if (p.coin) adjusted[p.coin] += p.value * p.reward
      if (p.coin==='ETH') suppliedETH += p.value
    } else {
      debt += p.value
      if (p.coin) borrowed[p.coin] += p.value
      if (p.coin==='ETH') borrowedETH += p.value
    }
  }
  // Reject data inconsistent with the pool's own aggregate for this exact block.
  if (Math.abs(debt-a.debt)>a.debt*0.002 || Math.abs(collateral-a.collateral)>a.collateral*0.002) return null
  const result = {activeUSD:a.health<1?a.debt:0,loopUSD:Math.min(suppliedETH,borrowedETH),points:[]}
  if (result.activeUSD || !collateral || !moving) return result
  const k = fixed / moving
  const side = moving>0 && k>0 && k<1 ? -1 : moving<0 && k>1 ? 1 : 0
  if (!side) return result
  // HF(h) = (fixedCollateral + k × movingCollateral) / (fixedDebt + k × movingDebt).
  // At 0.95 the associated root may not be reachable on this side, e.g. a mixed basket.
  const variableDebt=borrowed.BTC+borrowed.ETH
  const full=(fixed-.05*(debt-variableDebt))/(moving+.05*variableDebt)
  for (const coin of ['BTC','ETH']) {
    // 跌时按被扣的抵押品分配。涨时清算人要买回债务币，以触发价计算待还的一半。
    const usd = side>0 ? borrowed[coin] * k * .5 : a.debt * .5 * adjusted[coin] / collateral
    if (prices[coin]>0 && usd>0) result.points.push({
      coin,kind:'loan',side,price:prices[coin]*k,usd,
      fullPrice:Number.isFinite(full)&&full>0&&side*(full-k)>0?prices[coin]*full:null,
      collateralUSD:a.collateral,debtUSD:a.debt
    })
  }
  return result
}

async function poolSnapshot(name,users,block,prices) {
  const pool = pools[name]
  const accounts = await accountsAt(block,pool,users)
  if (accounts.length) await positions(block,pool,accounts,await reserves(block,pool))
  const results = accounts.map(a=>liquidation(a,prices)).filter(Boolean)
  const points = results.flatMap(r=>r.points)
  return {
    name,protocol:name==='Aave'?'Aave v3':name,chain:'Ethereum',total:users.length,checked:users.length-(accounts.length-results.length),count:results.length,
    loopCount:results.filter(r=>r.loopUSD>0).length,
    activeUSD:results.reduce((s,r)=>s+r.activeUSD,0),loopUSD:results.reduce((s,r)=>s+r.loopUSD,0),points
  }
}

export async function lending(index,prices) {
  if(!index)return null
  const {number:block,timestamp}=await rpc('eth_getBlockByNumber',['latest',false])
  const at=Number(timestamp)*1000
  if (!(Number(block)>=index.last && Number.isSafeInteger(at) && at>=index.since)) throw Error('节点落后')
  const reports = []
  for (const name of Object.keys(pools)) {
    try { reports.push(await poolSnapshot(name,index[name],block,prices)) }
    catch { reports.push({name,checked:0,total:index[name].length,error:'没取到',points:[]}) }
  }
  return { index,at,reports,block:Number(block) }
}
