// 只传同源快照各项实际来源时刻，不含地址、持仓明细或盘口原始数据。
export function timetable(snapshot){
  const books=rows=>Object.fromEntries(Object.entries(rows??{}).map(([k,v])=>[k,v?.time??null]))
  return {generated:snapshot.generated,revision:snapshot.revision,algorithmVersion:snapshot.algorithmVersion,
    coins:Object.fromEntries(Object.entries(snapshot.coins).map(([symbol,m])=>[symbol,{
      interest:books(m.interests),depth:books(m.depths),liquidations:m.extras?.liquidations?.time,
      loans:m.loans?.at,valued:m.loans?.valuedAt,whales:m.whales?.at,funding:m.funding?.time
    }]))}
}
export async function pollSnapshot(current){
  let bytes=0
  async function read(file){
    const start=performance.now()
    const r=await fetch(file,{cache:'no-cache',signal:AbortSignal.timeout(12000)})
    if(!r.ok)throw Error('快照暂缺')
    const data=await r.json()
    const row=performance.getEntriesByName(r.url,'resource').findLast(e=>e.startTime>=start)
    bytes=bytes!=null&&Number.isFinite(row?.transferSize)?bytes+row.transferSize:null
    return data
  }
  if(current){
    // 上一版没有来源清单，或先收到发布中的清单时仍可用整版核对。
    const next=await read('sources.json').catch(()=>null)
    if(next&&JSON.stringify(next)===JSON.stringify(timetable(current)))return {snapshot:current,bytes}
  }
  return {snapshot:await read('latest.json'),bytes}
}
