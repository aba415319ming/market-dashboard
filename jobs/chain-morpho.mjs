// https://docs.morpho.org/api/blue/get-blue-market-borrow-positions/
import {setTimeout as wait} from 'node:timers/promises'
import {mapLimit,request} from './markets.mjs'
import {marketAssets,marketOracles} from './chain-evm.mjs'
import {H} from '../site/config.js'

const coins=symbol=>!symbol?null:/btc/i.test(symbol)?'BTC':/eth/i.test(symbol)?'ETH':null
const valid=x=>Number.isFinite(x)&&x>0
const address=x=>/^0x[0-9a-f]{40}$/i.test(x)
const listed=x=>/^0x[0-9a-f]{64}$/i.test(x)
const requireData=x=>{if(!x)throw Error('Morpho 数据不全')}

// https://docs.morpho.org/developers/contracts/oracles/
// The protocol converts collateral base units directly into loan base units.
// The USD quote only multiplies the resulting loan units, never the oracle ratio.
export function bluePoint({row,oracle,lltv,unit,coin,side,spot}) {
  const debtUSD=Number(row.borrow_assets)*unit
  const collateralUSD=Number(row.collateral_assets)*oracle/1e36*unit
  if(!(valid(debtUSD)&&valid(collateralUSD)&&valid(spot)&&lltv>0&&lltv<1))return
  const ratio=debtUSD/(collateralUSD*lltv)
  if(ratio>=1)return {activeUSD:debtUSD}
  const k=side<0?ratio:1/ratio
  // https://docs.morpho.org/learn/concepts/blue/liquidation/
  const incentive=Math.min(1.15,1/(1-.3*(1-lltv)))
  const usd=side<0 ? debtUSD*incentive : debtUSD*k
  if(!valid(usd)||!valid(spot*k))return
  return {coin,kind:'loan',side,price:spot*k,usd,collateralUSD,debtUSD,fullPrice:spot*k}
}

// https://docs.morpho.org/api/
// Keep below 834 public requests per 10 minutes, including retries, across both chains.
function reader() {
  const root='https://api.morpho.org/v0/'
  let left=520,slot=0
  return async path=>{
    for(let attempt=0;attempt<2;attempt++) {
      if(--left<0)break
      const start=Math.max(Date.now(),slot)
      slot=start+160
      if(start>Date.now())await wait(start-Date.now())
      try {
        const res=await request(root+path,{signal:AbortSignal.timeout(8000)})
        return await res.json()
      } catch(e) {
        if(/HTTP (403|429)/.test(e.message)){left=0;break}
        if(/HTTP 4/.test(e.message))break
      }
    }
    throw Error('Morpho 接口未返回')
  }
}

async function directory(id,get) {
  const all=new Map()
  let cursor
  do {
    const page=await get('blue/markets?listed=true&limit=1000&chain_id='+id+(cursor?'&cursor='+encodeURIComponent(cursor):''))
    requireData(Array.isArray(page.data)&&page.data.length&&page.cursor!==cursor)
    for(const m of page.data) {
      requireData(Number(m.chain_id)===id&&listed(m.market_id)&&address(m.loan_token)&&address(m.collateral_token)&&address(m.oracle_address))
      all.set(m.market_id,m)
    }
    cursor=page.cursor
  }while(cursor)
  return [...all.values()]
}

// https://docs.morpho.org/developers/blue/tutorials/get-data/
async function snapshot(id,prices,get) {
  const markets=await directory(id,get)
  const tokens=[...new Set(markets.flatMap(m=>[m.loan_token,m.collateral_token]))]
  const assets=await marketAssets(id,tokens)
  const selected=markets.flatMap(m=>{
    const a=assets.get(m.collateral_token),b=assets.get(m.loan_token)
    const supply=coins(a.symbol),debt=coins(b.symbol)
    if(!a.symbol||!b.symbol||!!supply===!!debt)return []
    return [{m,coin:supply??debt,side:supply?-1:1,decimals:b.decimals}]
  })
  const contracts=[...new Set(selected.map(({m})=>m.oracle_address))]
  const rates=await marketOracles(id,contracts).catch(()=>new Map())
  const memo=new Map()
  function unique(path) {
    if(!memo.has(path))memo.set(path,get(path).then(r=>r.data))
    return memo.get(path)
  }
  const chunks=await mapLimit(selected,3,async({m,coin,side,decimals})=>{
    try {
      const lltv=Number(m.lltv_wad)/1e18,spot=prices[coin]
      requireData(valid(spot)&&Number.isInteger(decimals)&&decimals>=0&&decimals<=36&&lltv>0&&lltv<1)
      const quote=await unique('tokens/'+id+':'+m.loan_token+'/price')
      const unit=Number(quote.price)/10**decimals
      requireData(valid(unit))
      const selector='blue/markets/'+id+':'+m.market_id+'/borrow-positions?limit=1000'
      let cursor,rate,at=Number(quote.timestamp)*1000
      const users=new Set(),points=[]
      let activeUSD=0,count=0,block
      do {
        const page=await get(selector+(cursor?'&cursor='+encodeURIComponent(cursor):''))
        requireData(Array.isArray(page.data)&&page.cursor!==cursor&&Number(page.last_indexed_block)>0)
        block=Math.min(block??Infinity,Number(page.last_indexed_block))
        if(!page.data.length||Number(page.data[0].borrow_assets)*unit<=100000)break
        const live=rates.get(m.oracle_address)
        const oracle=valid(live?.price)?live:await unique('oracles/'+id+':'+m.oracle_address+'/state')
        rate=Number(oracle.price)
        at=Math.min(at,oracle.at??Number(oracle.last_updated_at)*1000)
        requireData(valid(rate))
        for(const row of page.data) {
          requireData(address(row.borrower_address)&&row.market_id===m.market_id&&Number(row.chain_id)===id)
          if(Number(row.borrow_assets)*unit<=100000)break
          if(users.has(row.borrower_address))continue
          users.add(row.borrower_address)
          const p=bluePoint({row,oracle:rate,lltv,unit,coin,side,spot})
          requireData(p)
          count++
          if(p.activeUSD)activeUSD+=p.activeUSD
          else points.push({...p,at})
        }
        if(Number(page.data.at(-1).borrow_assets)*unit<=100000)break
        cursor=page.cursor
      }while(cursor)
      requireData(valid(at)&&at<=Date.now()+60000&&Date.now()-at<H)
      return {points,activeUSD,count,at,block}
    }catch{return null}
  })
  const good=chunks.filter(Boolean)
  requireData(good.length)
  const summary={name:id===1?'Morpho Ethereum':'Morpho Base',chain:id===1?'Ethereum':'Base',protocol:'Morpho',
    total:selected.length,checked:good.length,at:Math.min(...good.map(r=>r.at)),block:Math.min(...good.map(r=>r.block)),
    points:good.flatMap(r=>r.points),count:good.reduce((s,r)=>s+r.count,0),activeUSD:good.reduce((s,r)=>s+r.activeUSD,0)}
  return summary
}

export async function morpho(prices) {
  const get=reader()
  return Promise.all([1,8453].map(id=>snapshot(id,prices,get).catch(()=>({
    name:id===1?'Morpho Ethereum':'Morpho Base',error:'没取到',points:[]
  }))))
}
