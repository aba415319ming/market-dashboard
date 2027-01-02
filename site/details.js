import {articleURL} from './venues.js'
import {time,shortDate,jst,M,H,D,span,layers,number,pct} from './config.js'
import {backtestText} from './outlook.js'
import {regime} from './rules.js'
import {selected,sourceTimes} from './engine.js'
import {esc,asOf,old as expired,backgroundRows,depthRows,interestRows,cascadeHTML} from './cascade.js'
import {recordLines,recordSummary} from './records.js'
import {chevron,screenRows,six} from './view.js'
import {riskLines} from './risk.js'
const at=x=>x?' · '+shortDate(x):' · 没取到'
const none='没取到'
const text=(...items)=>items.filter(Boolean).map(x=>'<p>'+esc(x)+'</p>').join('')
const summary=(label,value,t)=>'<summary class="lower"><span>'+label+'</span><span class="value">'+esc(value)+(t?'<small>'+time(t)+'</small>':'')+'</span>'+chevron+'</summary>'
const dated=(r,ttl,now)=>r?(r.source??'')+' · '+asOf(r.time??r.at,ttl,now):none
export function sourceText(snapshot,m,now,refresh){
  const stamp=(item,ttl)=>dated(item,ttl,now)
  const observed=refresh?.at?'最近检查 '+time(refresh.at)+'，'+(refresh.failed?'请求失败，沿用上次有效数据':refresh.bytes==null?'未测得传输量':'快照请求传输约 '+number(refresh.bytes)+' 字节')+'。':''
  return text('发布编号 '+m.issue.id,'全部时间为日本时间。日线在每天 09:00 收盘。任务快照 '+jst(snapshot.generated)+'。',
    '页面可见时每分钟核对两币的强平档、借贷和大户。云端每小时发布，借贷、大户通常每 4 小时重查。过期后首屏移除，检查不会延长来源有效期。',
    '每轮先查来源时刻，有变化再读整版。2027-01-02 使用线上样本在本机 Chrome 测得，无变化时传输约 848 字节，其中正文 548 字节。线上整版 gzip 正文 219,613 字节。仅计快照请求。'+observed,
    '现价 '+stamp(m,5*M)+'。USDT 对美元 '+number(m.usdt?.price,5)+'，'+stamp(m.usdt,5*M)+'。',
    ...Object.keys(layers).map(k=>{
      const last=m.bars[k]?.at(-1)
      return layers[k]+'层收盘 '+(last?last.source+at(last.t+span[k]):none)
    }),
    ...interestRows(m,now),...depthRows(m,now),'多空人数　'+(m.ratioSource??none)+' · '+asOf(m.ratioTime,8*H,now)+'。',
    '资金费率　'+stamp(m.funding,8*H)+'。真实强平　'+stamp(m.extras?.liquidations,2*H)+'。',
    '大户　'+stamp(m.whales,4*H)+'。借贷　'+stamp(m.loans,4*H)+'。转进转出　'+stamp(m.flows,4*H)+'。',
    'MVRV　'+stamp(m.extras?.mvrv,3*D)+'。恐惧贪婪　'+stamp(m.extras?.fear,2*D)+'。持仓　'+stamp(m.extras?.cme,12*D)+'。',
    '大事　'+stamp(m.extras?.events,D)+'。',m.warnings?.join('。'),
    '有效期按各自数据时间计。现价 5 分钟，各家持仓 2 小时，发布时盘口 3 分钟，大户、借贷和转账 4 小时，人数及费率 8 小时，强平记录 2 小时，日程 1 天，恐惧贪婪 2 天，MVRV 3 天，芝商所 12 天。',
    '仓库体积 '+(snapshot.size?number(snapshot.size/1024,2)+' MB':none)+'。算法版本 '+snapshot.algorithmVersion+' · 规则 '+(snapshot.fingerprint?.slice(0,12)||'网页本地版'))+
    '<p><a href="./latest.md">三层文字快照</a>　<a href="./latest.json">计算输入</a>　<a href="./coverage.md">连续记录</a></p>'
}
export function newsHTML(risk,now){
  return riskLines(risk,now).map(line=>{
    const news=risk?.news?.find(n=>line.startsWith(n.title+'　'+n.source+' · '))
    const link=news&&articleURL(news.link,news.source)
    return '<p>'+esc(line)+(link?'　<a href="'+esc(link)+'" rel="noopener noreferrer">原文</a>':'')+'</p>'
  }).join('')
}
function rows(snapshot,m,layer,risk,now,refresh){
  const last=m.bars[layer]?.at(-1)
  const x=m.extras??{},events=x.events
  const trend=regime(m.bars['1d']??[])
  const f=m.flows,map=m.cascade
  const stamp=(item,ttl)=>dated(item,ttl,now)
  const rank=m.ratioTime?expired(m.ratioTime,8*H,now)?'旧了':pct(m.r,1):none
  return [
    ['record','对错记录',recordSummary(m),null,text(...recordLines(m))+'<details><summary>旧版历史样本与费用</summary>'+backtestText()+'</details>'],
    ['news','风险提醒','新闻 · 赔率 · 油价 · 开盘',risk?.at,newsHTML(risk,now)],
    ['cascade','连环强平','估算与实仓分列',m.snapshotAt,cascadeHTML(m,map,now)],
    ['cycle','牛熊',trend.label+'　'+pct(trend.change,1,true)+' · MVRV '+(expired(x.mvrv?.time,3*D,now)?'旧了':number(x.mvrv?.value,2)),m.bars['1d']?.at(-1)?.t+span['1d'],
      text('用日线收盘与 200 日均线比较，再看均线过去 30 天的方向。2020 年以来只有两三轮，无法验证，只当背景。','MVRV 是市值与持币人成本总额的比值。'+stamp(x.mvrv,3*D))],
    ['k','K 线图',layers[layer]+'层 · '+({'1d':'日线','4h':'4 小时','1h':'1 小时'})[layer],last?.t+span[layer],
      '<div id="chart"></div><div class="detail">价格线为发布价和上下各三档。空心是币安估算强平，实心从上到下分别是 Gate 和 OKX 的 24 小时记录，三组各自定标。<p><a href="https://www.tradingview.com/" rel="noopener">TradingView Lightweight Charts™</a> 5.4.0 · <a href="./vendor/LICENSE.txt">许可与署名</a></p></div>'],
    ['leverage','杠杆','人数比排在 '+rank,m.ratioTime,
      text('过去 720 个整点的多空人数比分位 '+rank+'，取自 '+(m.ratioSource||none)+'。越高表示做多越拥挤。',
      ...interestRows(m,now),'折算每 8 小时费率 '+pct(m.funding?.rate,4,true)+'，'+stamp(m.funding,8*H)+'。')],
    ['flows','转进转出','只算 OKX · '+(expired(f?.at,4*H,now)?'旧了':Number.isFinite(f?.net24h)?'净流入 '+number(f.net24h,2)+' '+m.symbol:f?'还没满 24 小时':none),f?.at,
      text(f?stamp(f,4*H)+'，共 '+f.count+' 个，储备名单日期 '+f.report+'。':'只算 OKX 自行公开的地址。','按同一组地址的余额变化计算，不参与方向和价位判断。')],
    ['events','未来七天大事',expired(events?.time,D,now)?'日程旧了':events?'日本央行 · 期权到期':none,events?.time,
      text(...backgroundRows(m,'events',now),...(events?.value??[]).filter(e=>e.time>now).map(e=>shortDate(e.time)+'　'+e.name),stamp(events,D))],
    ['misc','别的数据',expired(x.fear?.time,2*D,now)?'恐惧贪婪旧了':x.fear?'恐惧贪婪 '+x.fear.value+' / 100':none,x.fear?.time,
      text(...backgroundRows(m,'misc',now),'恐惧贪婪指数 '+(x.fear?.value??none)+'，'+stamp(x.fear,2*D),'芝商所持仓 · 报告日期 '+(x.cme?.reportDate??none)+'　'+(x.cme?.value??none)+'。'+stamp(x.cme,12*D))],
    ['source','来源和时间',m.source??none,snapshot.generated,sourceText(snapshot,m,now,refresh)]
  ]
}
let release,seq=0
async function openChart(m,d){
  const element=document.getElementById('chart')
  if(!element?.closest('details').open||!d?.ok)return
  const n=++seq
  release?.()
  try{
    const {drawChart}=await import('./chart.js')
    if(n===seq&&element.isConnected)release=await drawChart(element,m,d)
  }catch{element.textContent='图表没取到'}
}
function conclusion(m,layer,risk){
  return ['发布编号 '+m.issue.id,...screenRows({},m,layer,Date.now(),{},risk),
    '只看远近，不是方向',...six(m,layer).map(r=>[r.label,r.price,r.change,r.chance,r.hit?'已到':'',r.note].join(' '))]
    .map(s=>jst(m.snapshotAt)+'　'+s).join('\n')
}
export function more(root,snapshot,m,layer,risk,now,refresh){
  const d=selected(m.book[layer])
  const id=m.symbol+layer
  if(root.dataset.key!==id){
    seq++
    release?.()
    release=null
    root.replaceChildren()
    root.dataset.key=id
    root.dataset.last=0
  }
  if(!id||now-Number(root.dataset.last)<1000)return
  root.dataset.last=now
  const list=rows(snapshot,m,layer,risk,now,refresh)
  for(const [key,label,value,t,html] of list){
    let el=root.querySelector('#more-'+key)
    if(!el){
      el=document.createElement('details')
      el.id='more-'+key
      el.innerHTML=summary(label,value,t)+'<div class="'+(key==='k'?'plot':'detail')+'">'+html+'</div>'
      root.append(el)
      if(key==='k')el.addEventListener('toggle',()=>{
        if(el.open)openChart(root.market,root.decision)
        else {seq++;release?.();release=null}
      })
    }else{
      const line=el.firstElementChild,content=el.lastElementChild
      if(line.__value!==value+' '+t){
        line.querySelector('.value').innerHTML=esc(value)+(t?'<small>'+time(t)+'</small>':'')
        line.__value=value+' '+t
      }
      if(key!=='k'&&content.__value!==html){
        const opened=Array.from(content.querySelectorAll('details'),el=>el.open)
        content.innerHTML=html
        content.querySelectorAll('details').forEach((el,i)=>{el.open=!!opened[i]})
        content.__value=html
      }
    }
  }
  const real=m.extras?.liquidations?.time
  const chartTime=[sourceTimes(m,now).estimate,expired(real,2*H,now)?null:real].join('/')
  if((root.market!==m||root.decision?.at!==d?.at||root.chartTime!==chartTime)&&root.querySelector('#more-k').open)openChart(m,d)
  root.chartTime=chartTime
  root.risk=snapshot.risk
  root.market=m
  root.decision=d
  if(!root.querySelector('#copy')){
    const button=document.createElement('button')
    button.id='copy'
    const caption='复制 '+m.symbol+' '+layers[layer]+'层结论'
    button.textContent=caption
    button.onclick=async()=>{
      const result=conclusion(root.market,layer,root.risk)
      try{
        await navigator.clipboard.writeText(result)
        button.textContent='已复制'
        setTimeout(()=>{button.textContent=caption},1700)
      }catch{
        const box=document.createElement('textarea')
        box.readOnly=true
        box.value=result
        button.after(box)
        box.select()
      }
    }
    root.append(button)
  }
}
