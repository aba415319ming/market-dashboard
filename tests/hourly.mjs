// node tests/hourly.mjs 归档目录 输出目录。输入只接受当时的 latest.json，以 UTC 发布分钟命名。
import assert from 'node:assert/strict'
import {mkdir,readdir,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {historicalInterest,venueRanges} from '../jobs/markets.mjs'
import {H,M,jst,layers,shortDate} from '../site/config.js'
import {readBreakouts} from '../site/risk.js'
import {buildMap,esc} from '../site/cascade.js'
import {contracts,pileMinimum,sweep} from '../site/rules.js'
import {selected} from '../site/engine.js'
import {screenRows} from '../site/view.js'

const [dir,out]=process.argv.slice(2)
if(!dir||!out)throw Error('请指定归档目录和输出目录')
const start=Date.parse('2027-01-01T15:00+09:00'),end=start+21*H
const symbols=['BTC','ETH'],hour=t=>Math.floor(t/H)*H,minute=t=>Math.floor(t/M)*M
const files=(await readdir(dir)).filter(x=>/^2027-01-0[12]T\d{4}\.json$/.test(x))
const snapshots=(await Promise.all(files.map(async name=>JSON.parse(await readFile(join(dir,name),'utf8')))))
  .filter(s=>s.generated>=start-H&&s.generated<end+H).sort((a,b)=>a.generated-b.generated)
assert.ok(snapshots[0]?.generated<=start&&snapshots.at(-1)?.generated>=end+7*M,'需要 15:00 前最近一版和次日 12:07 版')
const from=snapshots[0].generated,through=snapshots.at(-1).generated
const inputs={},firstCheck=minute(from)-6*H
const [control,...sources]=await Promise.all([readBreakouts(firstCheck,minute(through),'binance',inputs),
  ...symbols.map(s=>historicalInterest(s,from,through))])
const scan=await readBreakouts(firstCheck,minute(through),'gate',
  Object.fromEntries(symbols.map(s=>[s,{spot:inputs[s].spot}])))
assert.equal(control.breakAt,minute(through))
assert.ok(control.alerts.some(a=>a.time===Date.parse('2027-01-02T05:54+09:00')&&a.side===-1))
assert.equal(scan.breakAt,minute(through))
assert.ok(scan.alerts.some(a=>a.time===Date.parse('2027-01-02T05:54+09:00')&&a.side===-1),'两币未在 05:54 同时创 6 小时新低')
const prices={},asOf={}
for(const [i,s] of symbols.entries()){
  asOf[s]=sources[i]
  prices[s]=inputs[s].futures
  for(const rows of [prices[s],inputs[s].spot]){
    const initial=rows===prices[s]?firstCheck-361*M:firstCheck-M
    assert.equal(rows.length,(minute(through)-initial)/M)
    assert.ok(rows.every((r,i)=>r.t===initial+i*M&&r.flow!=null&&r.c>0),'分钟线有缺口')
  }
}

// 发布时封存档位。旧快照的起点、极值、转向价、盘口和链上数据只取发布时已有的。
async function atRelease(s,symbol){
  const m={...s.coins[symbol]},t=s.generated
  assert.ok(m.time<=t)
  const extras=asOf[symbol](t),ranges=await venueRanges(symbol,minute(t))
  m.points=m.points.filter(p=>!contracts[p.kind])
  m.interests={binance:{time:m.oiTime,ready:false}}
  assert.ok(!m.oiTime||t-m.oiTime>2*H,'区间内出现新鲜的币安持仓，须按实际快照保留')
  for(const [key,{points,...item}] of Object.entries(extras)){
    assert.ok(item.ready&&item.time<=hour(t)&&item.time>=t-2*H,symbol+' '+key+' '+jst(t)+' 历史持仓缺失')
    m.interests[key]=item
    const bars=ranges[key].filter(x=>x.t>=item.time&&x.t+M<=t)
    const h=Math.max(...bars.map(b=>b.h)),l=Math.min(...bars.map(b=>b.l))
    m.points.push(...sweep(points,h,l,key))
  }
  m.cascade=buildMap(m,t)
  for(const p of [m.cascade.up.first,m.cascade.down.first]){
    if(p)assert.ok(p.qualified&&p.reachable>=pileMinimum&&p.cost!=null&&p.reachable>=p.cost&&p.next)
  }
  return m
}
const archives=[]
for(const s of snapshots)archives.push({...s,coins:Object.fromEntries(await Promise.all(symbols.map(async k=>[k,await atRelease(s,k)])))})

// 手机只能使用发布后的区间。跨越发布时刻的第一分钟只取收盘，不引入发布前高低。
function livePrice(m,issue,now){
  if(issue===now)return {}
  const bars=prices[m.symbol].filter(x=>x.t+M>issue&&x.t+M<=now)
  assert.equal(bars.at(-1)?.t+M,now)
  return {price:bars.at(-1).c,time:now,h:Math.max(m.price,...bars.map(b=>b.t<issue?b.c:b.h)),
    l:Math.min(m.price,...bars.map(b=>b.t<issue?b.c:b.l))}
}
let cards=0,broken=0,shown=0
function render(s,now){
  assert.ok(s.generated<=now)
  const risk={breakSource:scan.breakSource,breakAt:minute(now),alerts:scan.alerts.filter(a=>a.time<=now&&a.time>now-6*H)}
  const groups=[]
  for(const symbol of symbols){
    const m=s.coins[symbol],live=livePrice(m,s.generated,now)
    for(const k of Object.keys(layers)){
      const rows=screenRows(s,m,k,now,live,risk)
      assert.equal(rows.length,8)
      assert.match(rows[2],/没有可靠优势/)
      assert.doesNotMatch(rows.slice(0,6).join(' '),/先到上面|先到下面|偏上|偏下|没走完|估计停在|估停|反弹/)
      const p=selected(m.book[k]).phase
      if(p.side>0?(live.l??m.price)<p.origin:(live.h??m.price)>p.origin){
        assert.match(rows[3],/已破起点/)
        broken++
      }
      if(symbol==='BTC'&&k==='1d'&&jst(now)==='2027-01-02 12:07')assert.match(rows[3],/已破起点 48,209/)
      for(const [i,dir] of ['up','down'].entries()){
        const pile=m.cascade[dir].first
        if(!pile)assert.match(rows[i+4],/没有/)
        else shown++
      }
      cards++
      groups.push('<article>'+rows.map(x=>'<div>'+esc(x)+'</div>').join('')+'</article>')
    }
  }
  const t=now===s.generated?'实际发布':'整点回看 · 采用 '+shortDate(s.generated)+' 版'
  return '<section><h3>'+shortDate(now)+'　'+t+'</h3><main>'+groups.join('')+'</main></section>'
}
const hourly=Array.from({length:22},(_,i)=>start+i*H).map(now=>render(archives.findLast(s=>s.generated<=now),now))
const issued=archives.filter(s=>s.generated>=start).map(s=>render(s,s.generated))
const signals=scan.alerts.filter(a=>a.time>=start&&a.time<=end)
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>1 月 1 日至 2 日 · 首屏回放</title>
<style>
body{max-width:1230px;margin:auto;padding:18px 10px 60px;background:#f2f5f8;color:#102137;font:15px/1.6 system-ui,sans-serif}
h1{font-size:24px}h2{font-size:21px;margin-top:42px}h3{margin:22px 0 8px;font-size:16px}
p{max-width:56em}a,article div:nth-child(2){color:#1757a5}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,356px),1fr));gap:10px}
article{border-radius:12px;background:white;border:1px solid #dae2ea;padding:10px 12px;font:clamp(11px,3.45vw,14px)/1.9 system-ui,sans-serif;font-variant-numeric:tabular-nums}
article div:first-child,article div:nth-child(3){font-weight:650}article div:nth-child(7){color:#905115}article div:nth-child(8){color:#576576}
</style><h1>2027 年 1 月 1 日至 2 日 · 首屏回放</h1>
<a href="#hours">22 个整点</a> · <a href="#issues">${issued.length} 次实际发布时间</a> · 日本时间 · 价格与金额按美元
<p>每个整点取不晚于当时的最后一版，保留已发布的段落、起点和转向价，手机只更新现价、距离和触及状态。现价取整点前最后一根币安永续分钟收盘。发布所在分钟只取收盘，此后逐分钟计入最高和最低。</p>
<p>按新版规则重算首屏，并非旧页面截图。使用当时留存的盘口和链上估值。币安持仓过期停算。按 OKX、Gate 的历史小时数据分别估算，只取发布前已收盘的小时，按已过分钟移除触发位。假设收盘后至快照发布时已可查询，无法核实当时接口延迟。没有留存的盘口、新闻、油价和赔率不补造。</p>
<p>云端和手机均由币安现货、Gate 永续四路主动成交同步确认。另用币安永续核对，05:54 同样触发。整点区间内共有 ${signals.length} 个破位分钟。各屏显示此前 6 小时内最近一次。<br>${signals.map(a=>shortDate(a.time)+(a.side>0?' 破高':' 破低')).join(' · ')}</p>
<h2 id="hours">整点回看</h2>${hourly.join('')}<h2 id="issues">实际发布时间回看</h2>${issued.join('')}</html>`
await mkdir(out,{recursive:true})
await writeFile(join(out,'hourly.html'),html)
console.log({hours:hourly.length,issued:issued.length,cards,broken,shown,signals:signals.length})
