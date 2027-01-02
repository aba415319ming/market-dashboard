export const ALGORITHM_VERSION = 6
export const coins = {BTC:50, ETH:1}
export const layers = {'1d':'大','4h':'中','1h':'小'}
export const H=3600000, M=60000, D=24*H
export const span = {'1d':D,'4h':4*H,'1h':H,'15m':15*M,'1m':M}
export const jst = t => t ? new Date(t+9*H).toISOString().slice(0,16).replace('T',' ') : '没取到'
export const time = t => jst(t).slice(-5)
export const shortDate = t => t ? jst(t).slice(5) : '没取到'
export const number = (v,d=0) => Number.isFinite(v) ? v.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}) : '—'
export const pct = (v,d=0,signed=false) => Number.isFinite(v) ? (signed&&v>0?'+':'')+number(100*v,d)+'%' : '—'
export const priceText = (v,symbol) => number(v, symbol==='BTC'?1:2)
export const sideLabel = d => d>0?'偏上':d<0?'偏下':'看不出方向'
