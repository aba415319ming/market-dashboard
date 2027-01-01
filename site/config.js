export const ALGORITHM_VERSION = 4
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
export const rowNames = ['阶段顶','第三步','第二步','第一步','现价','第一步','第二步','第三步','阶段底']
export const routeNames = ['先到上面再往上','先到上面又回头','先到下面又回头','先到下面再往下']
export function duration(units,layer) {
  if(!Number.isFinite(units))return '—'
  const hours=units*span[layer]*6/H
  if(hours<1)return Math.max(1,Math.round(hours*60))+'分钟'
  if(hours<24)return Math.round(hours)+'小时'
  return number(hours/24,hours<240?1:0)+'天'
}
