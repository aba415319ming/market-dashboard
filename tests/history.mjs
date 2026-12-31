// UTC 左闭右开。每段独立预热，禁区所在月份不请求整包。
import assert from 'node:assert/strict'
import { H } from '../site/config.js'
import { binance, json, permitted } from '../site/venues.js'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archivedRange } from '../jobs/markets.mjs'

export const periods = [
  ['2020-01-01','2022-08-25'],
  ['2023-01-06','2025-06-28'],
  ['2026-03-01','2026-12-31']
].map(pair=>pair.map(Date.parse))

export async function hourlyHistory(start,end) {
  permitted(start,end)
  const market={}
  for(const symbol of ['BTC','ETH']) {
    const rows=await archivedRange(symbol,'1h',start,end)
    assert.equal(rows.length,(end-start)/H,symbol+' 小时线未收齐')
    assert.ok(rows.every((b,i)=>b.t===start+i*H && b.source==='币安归档'),symbol+' 小时线断档')
    market[symbol]=rows
  }
  return market
}

// https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data
export async function fundingHistory(symbol,start,end) {
  permitted(start,end)
  assert.ok(['BTC','ETH'].includes(symbol))
  // BTC、ETH 在这三段实测均每 8 小时结算。若币安改变频率，先停止，不能把缺失当零。
  const step=8*H
  const folder=join(tmpdir(),'market-dashboard-archives')
  const path=join(folder,symbol+'USDT-funding-'+start+'-'+end+'.json')
  const valid=rows=>Array.isArray(rows)&&rows.length===(end-start)/step&&rows.every((r,i)=>
    r.t===start+i*step&&Number.isFinite(r.rate)&&r.mark>0&&Number.isFinite(r.mark)&&typeof r.bar==='boolean')
  try {
    const rows=JSON.parse(await readFile(path,'utf8'))
    if(valid(rows))return rows
  } catch { /* 尚未缓存或之前中断 */ }

  const rows=[]
  for(let from=start;from<end;from+=900*step){
    const to=Math.min(from+900*step,end)
    const source=binance(symbol)
    const page=await json(source.fundingRange(from,to))
    assert.equal(page.length,(to-from)/step,'资金费记录有缺漏或结算频率改变')
    const marks=new Map()
    if(page.some(r=>!Number(r.markPrice))){
      // 早期回执未附标记价。用同一合约结算时点的标记 K 线开盘价估算，仅用于资金费。
      for(const [t,open] of await json(source.fundingRange(from,to,true)))marks.set(t,Number(open))
    }
    for(const r of page){
      const t=Math.round(r.fundingTime/step)*step
      assert.ok(r.symbol===symbol+'USDT'&&r.fundingTime>=from&&r.fundingTime<to&&
        Math.abs(r.fundingTime-t)<60000&&r.fundingRate!=null&&r.fundingRate!=='')
      const bar=!Number(r.markPrice)
      rows.push({t,rate:Number(r.fundingRate),mark:bar?marks.get(t):Number(r.markPrice),bar})
    }
  }
  assert.ok(valid(rows),'资金费或结算标记价不完整')
  await mkdir(folder,{recursive:true,mode:0o700})
  await writeFile(path,JSON.stringify(rows),{mode:0o600})
  return rows
}
