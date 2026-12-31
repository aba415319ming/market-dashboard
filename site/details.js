import {time,shortDate,jst,H,span,layers,number,pct,priceText,sideLabel,rowNames} from './config.js'
import {regime} from './rules.js'
import {selected,status,firstTouchNote} from './engine.js'
import {chevron,esc,money,historyText,arrow,movementText,phaseText,rangeText,switchText,closeToChance} from './view.js'
const at=x=>x?' · '+shortDate(x):' · 没取到'
const none='没取到'
const usd=v=>Number.isFinite(v)?money(v)+' 美元':none
const text=(...items)=>items.filter(Boolean).map(x=>'<p>'+esc(x)+'</p>').join('')
const summary=(label,value,t)=>'<summary class="lower"><span>'+label+'</span><span class="value">'+esc(value)+(t?'<small>'+time(t)+'</small>':'')+'</span>'+chevron+'</summary>'
function near(m,side){
  const all=m.points.filter(p=>p.kind==='estimate'&&p.side===side)
  const first=all.sort((a,b)=>side*(a.price-b.price))[0]
  return first?number(first.price):'—'
}
const liveLine=(name,v,t,format)=>Number.isFinite(v)&&t?'币安'+name+' '+format(v)+at(t):''
function realLine(name,v){
  return name+'　'+(v?'多单 '+usd(v.long)+'，空单 '+usd(v.short):none)
}
function both(r){
  return r?'上方 '+usd(r.up)+'，下方 '+usd(r.down):none
}
const dated=item=>item?item.source+at(item.time||item.at):none
function changeSince(m,d,old){
  if(!old?.price)return ['第一次看','下次打开会比较价格和方向。']
  const then=old.book?.[d?.layer]
  return [pct(m.price/old.price-1,2,true),'上次在 '+shortDate(old.time)+'，价格 '+priceText(old.price,m.symbol)+'。'+(then&&d?.ok?(then===d.direction?'方向没变。':'从'+sideLabel(then)+'变为'+sideLabel(d.direction)+'。'):'')]
}
function cost(symbol,price){
  let value
  try{value=+localStorage.getItem('cost-'+symbol)}catch{}
  return {value,show:value>0&&price?pct(price/value-1,2,true):'仅存本机'}
}
function sourceText(snapshot,m){
  return text('全部时间为日本时间。日线在每天 09:00 收盘。任务快照 '+jst(snapshot.generated)+'。',
    '现价 '+dated(m)+'。USDT 对美元 '+number(m.usdt?.price,5)+'，'+dated(m.usdt)+'。',
    ...Object.keys(layers).map(k=>{
      const last=m.bars[k]?.at(-1)
      return layers[k]+'层收盘 '+(last?last.source+at(last.t+span[k]):none)
    }),
    '估算强平　币安持仓归档'+at(m.oiTime)+'。多空人数　'+(m.ratioSource??none)+at(m.ratioTime)+'。',
    '资金费率　'+dated(m.funding)+'。真实强平　'+dated(m.extras?.liquidations)+'。',
    '大户　'+dated(m.whales)+'。借贷　'+dated(m.loans)+'。转进转出　'+dated(m.flows)+'。',
    'MVRV　'+dated(m.extras?.mvrv)+'。恐惧贪婪　'+dated(m.extras?.fear)+'。持仓　'+dated(m.extras?.cme)+'。',
    '大事　'+dated(m.extras?.events)+'。',m.warnings?.join('。'),
    '仓库体积 '+(snapshot.size?number(snapshot.size/1024,2)+' MB':none)+'。算法版本 '+snapshot.algorithmVersion+' · 规则 '+(snapshot.fingerprint?.slice(0,12)||'网页本地版'))+
    '<p><a href="./latest.md">三层文字快照</a>　<a href="./latest.json">计算输入</a>　<a href="./coverage.md">连续记录</a></p>'
}
function rows(snapshot,m,layer,old,live){
  const rec=m.book[layer],d=selected(rec),last=m.bars[layer]?.at(-1)
  const x=m.extras??{},real=x.liquidations,events=x.events
  const trend=regime(m.bars['1d'])
  const w=m.whales,l=m.loans,f=m.flows
  const buy=cost(m.symbol,m.price),changes=changeSince(m,d,old)
  const rank=m.ratioTime&&m.time-m.ratioTime<8*H?pct(m.r,1):none
  const up=near(m,1),down=near(m,-1)
  const count=rec.score?.selected?.count??0
  return [
    ['cycle','牛熊',trend.label+'　'+pct(trend.change,1,true)+' · MVRV '+number(x.mvrv?.value,2),m.bars['1d']?.at(-1)?.t+span['1d'],
      text('用日线收盘与 200 日均线比较，再看均线过去 30 天的方向。2020 年以来只有两三轮，无法验证，只当背景。','MVRV 是市值与持币人成本总额的比值。'+dated(x.mvrv))],
    ['change','从上次看到现在',changes[0],m.time,text(changes[1])],
    ['k','K 线图',layers[layer]+'层 · '+({'1d':'日线','4h':'4 小时','1h':'1 小时'})[layer],last?.t+span[layer],
      '<div id="chart"></div><div class="detail">虚线为作废价。空心是估算强平，实心从上到下分别是 Gate 和 OKX 的 24 小时记录，三组各自定标。<p><a href="https://www.tradingview.com/" rel="noopener">TradingView Lightweight Charts™</a> 5.4.0 · <a href="./vendor/LICENSE.txt">许可与署名</a></p></div>'],
    ['liquidation','强平在哪','↑ '+up+'　↓ '+down,m.oiTime,
      text('上方最近一档 '+up+'，下方最近一档 '+down+'。强平金额按假设杠杆估的，只用来选价位。假设 10、25、50、100 倍杠杆各占 35%、30%、25%、10%，维持保证金率 0.4%。',
      '24 小时真实强平，不含币安。'+at(real?.time),
      realLine('Gate 成交价',real?.value.gate),realLine('OKX 公开抽样，按破产价折算',real?.value.okx))],
    ['leverage','杠杆','人数比排在 '+rank,m.ratioTime,
      text('过去 720 个整点的多空人数比分位 '+rank+'，取自 '+(m.ratioSource||none)+'。越高表示做多越拥挤。',
      liveLine('持仓 24 小时变化',m.oiChange,m.oiTime,v=>pct(v,2,true)),
      '折算每 8 小时费率 '+pct(m.funding?.rate,4,true)+'，'+dated(m.funding)+'。',
      liveLine('持仓',live.oi,live.oiAt,v=>number(v,2)),liveLine('多空人数比',live.ratio,live.ratioAt,v=>number(v,3)),
      liveLine('资金费率',live.fee,live.feeAt,v=>pct(v,4,true)))],
    ['whale','链上大户',w?w.count+' 笔在 30% 内':none,w?.at,
      text(w?'Hyperliquid 已查 '+w.checked+' / '+w.total+' 户。只统计强平价明确、离现价不超过 30% 的仓位。':'本次没取到，按零计算。',
      both(w),'风险估计，保证金变化会改变强平价。名单'+at(w?.listAt))],
    ['loan','链上借贷',l?'已发现 '+number(l.indexTotal??l.total)+' · 循环借贷 '+number(l.loopCount):none,l?.at,
      text(l?.indexSince?'名单从 '+jst(l.indexSince)+' 起。两个池分别计户。':'',
        l?.backfillFailed?'向前补名单暂时中断，下次接着补。':'',l?.forwardFailed?'最新借款人尚未补全。':'',
        l?'已复查 '+number(l.checked)+' 户，债务超过 10 万美元 '+number(l.count)+' 户。清算估计'+l.coverage+'。':'本次没取到，按零计算。',
        ...(l?.pools||[]).map(p=>p.name+'　'+(p.error?none:'已查 '+p.checked+'/'+p.total+' 户，'+both(p))),
        '正在被清　'+usd(l?.activeUSD),'ETH 类循环借贷　'+number(l?.loopCount)+' 户，'+usd(l?.loopUSD),
        '按 BTC 和 ETH 同比例涨跌估计，其余资产价格固定。清算奖励按抵押资产分别计算。')],
    ['flows','转进转出','只算 OKX · '+(Number.isFinite(f?.net24h)?'净流入 '+number(f.net24h,2)+' '+m.symbol:f?'还没满 24 小时':none),f?.at,
      text(f?f.source+'，共 '+f.count+' 个，储备名单日期 '+f.report+'。':'只算 OKX 自行公开的地址。','按同一组地址的余额变化计算，不参与方向和价位判断。')],
    ['events','未来七天大事',events?(events.value.length?events.value.length+' 场':'已知日程为空'):none,events?.time,
      text(...(events?.value??[]).map(e=>shortDate(e.time)+'　'+e.name),dated(events))],
    ['misc','别的数据',x.fear?'恐惧贪婪 '+x.fear.value+' / 100':none,x.fear?.time,
      text('恐惧贪婪指数 '+(x.fear?.value??none)+'，'+dated(x.fear),'芝商所持仓 · 报告日期 '+(x.cme?.reportDate??none)+'　'+(x.cme?.value??none)+'。'+dated(x.cme))],
    ['record','战绩',count?'已判 '+count+' 次 · 对 '+pct(rec.score.selected.winRate):'还没有判完的',rec.score?.selected?.t||snapshot.generated,historyText(rec)],
    ['cost','我的买入价',buy.show,m.time,'<label>'+m.symbol+' 买入价（USDT）<input inputmode="decimal" autocomplete="off" aria-label="买入价" value="'+(buy.value>0?buy.value:'')+'"></label><p>只存这台设备，清空即删除。复制结论时不带买入价。</p>'],
    ['source','来源和时间',m.source??none,snapshot.generated,sourceText(snapshot,m)]
  ]
}
let release,seq=0
async function openChart(m,d){
  const element=document.getElementById('chart')
  if(!element?.closest('details').open)return
  const n=++seq
  release?.()
  try{
    const {drawChart}=await import('./chart.js')
    if(n===seq&&element.isConnected)release=await drawChart(element,m,d)
  }catch{element.textContent='图表没取到'}
}
function conclusion(m,layer,list){
  const d=selected(m.book[layer])
  const who=m.symbol+' 永续 · '+layers[layer]+'层'
  const line=(text,t=m.time)=>jst(t)+'　'+text
  if(!d?.ok||status(m,layer,Date.now()).reason)return line(who+'　数据不够，不下结论')
  return [line(who+'　日本时间'),line('现价 '+priceText(m.price,m.symbol)+'　'+m.source),
    line(sideLabel(d.direction)+' '+pct(d.probability),d.at),
    ...(firstTouchNote(d)?[line(firstTouchNote(d))]:[]),
    line(phaseText(d)),...(d.movement?[line(movementText(d),d.movement.time)]:[]),
    ...d.rows.flatMap((r,i)=>r.side?[line(arrow(r.side)+rowNames[i]+' '+number(r.price)+' '+rangeText(r)+' '+(r.touched?'已碰到，等确认':pct(r.probability)+'，只看远近 '+pct(r.neutral)+(closeToChance(r)?'，和瞎猜一样':''))+(r.switched?'，'+switchText(r):''))]:[]),
    line((d.direction>0?'跌破 ':'涨破 ')+number(d.invalid)+'，这次判断作废。',d.at),
    ...list.filter(([k])=>!['cost','k','source'].includes(k)).map(([,label,value,t])=>line(label+'　'+value,t||m.time)),
    line(location.href)].join('\n')
}
export function more(root,snapshot,m,layer,old,live,now){
  const d=selected(m.book[layer])
  const id=d?.ok&&!status(m,layer,now).reason?m.symbol+layer:''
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
  const list=rows(snapshot,m,layer,old,live||{})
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
      if(key==='cost')el.querySelector('input').oninput=e=>{
        const v=Number(e.target.value)
        try{
          const k='cost-'+m.symbol
          if(v>0&&Number.isFinite(v))localStorage.setItem(k,String(v))
          else localStorage.removeItem(k)
          el.querySelector('.value').textContent=cost(m.symbol,root.market.price).show
        }catch{el.querySelector('.value').textContent='本机存储不可用'}
      }
    }else{
      const line=el.firstElementChild,content=el.lastElementChild
      if(line.__value!==value+' '+t){
        line.querySelector('.value').innerHTML=esc(value)+(t?'<small>'+time(t)+'</small>':'')
        line.__value=value+' '+t
      }
      if(!['k','cost'].includes(key)&&content.__value!==html){content.innerHTML=html;content.__value=html}
    }
  }
  if((root.market!==m||root.decision?.at!==d.at)&&root.querySelector('#more-k').open)openChart(m,d)
  root.list=list
  root.market=m
  root.decision=d
  if(!root.querySelector('#copy')){
    const button=document.createElement('button')
    button.id='copy'
    const caption='复制 '+m.symbol+' '+layers[layer]+'层结论'
    button.textContent=caption
    button.onclick=async()=>{
      const result=conclusion(root.market,layer,root.list)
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
